// Chat: editing, unsending, reactions, pins, search, shared files, settings, saving, and who may do what.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { PNG, fileForm, skip, startTestApp, uniquePdf, useTestSettings, type TestApp, type TestUser } from './helpers/test-app.js';

useTestSettings();
let app: TestApp, alice: TestUser, bob: TestUser, carol: TestUser;

before(async () => {
  if (skip) return;
  app = await startTestApp();
  alice = await app.signUp('chat_alice');
  bob = await app.signUp('chat_bob');
  carol = await app.signUp('chat_carol'); // never part of the chat between Alice and Bob
  await app.connect(alice, bob);
});
after(async () => { await app?.close(); });

const send = (from: TestUser, to: TestUser, body: Record<string, unknown>) =>
  app.ok(201, 'POST', `/messages/${to.id}`, { token: from.token, body });
const sendFile = (from: TestUser, to: TestUser, name: string, bytes: Buffer, extra: Record<string, string> = {}) =>
  app.ok(201, 'POST', `/messages/${to.id}`, { token: from.token, form: fileForm(name, bytes, extra) });
const chat = (me: TestUser, other: TestUser): Promise<any[]> => app.ok(200, 'GET', `/messages/${other.id}`, { token: me.token });
const seenBy = async (me: TestUser, other: TestUser, id: number) => (await chat(me, other)).find(m => m.id === id);

test('chat: only the sender can edit a message, and the other person sees the change', { skip }, async () => {
  const m = await send(alice, bob, { body: 'Meet at 5' });
  await app.ok(404, 'PATCH', `/messages/${m.id}`, { token: bob.token, body: { body: 'changed by Bob' } });
  await app.ok(404, 'PATCH', `/messages/${m.id}`, { token: carol.token, body: { body: 'changed by Carol' } });
  await app.ok(400, 'PATCH', `/messages/${m.id}`, { token: alice.token, body: { body: '   ' } });
  await app.ok(400, 'PATCH', `/messages/${m.id}`, { token: alice.token, body: { body: '::gif::https://media.giphy.com/media/a/a.gif' } });
  assert.equal((await seenBy(bob, alice, m.id)).body, 'Meet at 5');

  await app.ok(200, 'PATCH', `/messages/${m.id}`, { token: alice.token, body: { body: 'Meet at 6' } });
  const edited = await seenBy(bob, alice, m.id);
  assert.equal(edited.body, 'Meet at 6');
  assert.ok(edited.edited_at);
});

test('chat: only the sender can unsend, and the text and file are then hidden', { skip }, async () => {
  const m = await sendFile(alice, bob, 'secret.pdf', uniquePdf(), { body: 'a secret' });
  const reply = await send(bob, alice, { body: 'noted', reply_to_id: m.id });
  await app.ok(403, 'DELETE', `/messages/${m.id}`, { token: bob.token });
  await app.ok(404, 'DELETE', `/messages/${m.id}`, { token: carol.token });
  await app.ok(200, 'DELETE', `/messages/${m.id}`, { token: alice.token });

  const removed = await seenBy(bob, alice, m.id);
  assert.equal(removed.is_removed, true);
  assert.equal(removed.body, null);
  assert.equal(removed.attachment_name, null);
  assert.equal(removed.attachment_file_id, null);
  const shown = await seenBy(bob, alice, reply.id);
  assert.equal(shown.reply_to.is_removed, true);
  assert.equal(shown.reply_to.body, null, 'a reply must not reveal the unsent text');
  await app.ok(404, 'PATCH', `/messages/${m.id}`, { token: alice.token, body: { body: 'back again' } });
  await app.ok(409, 'POST', `/messages/${alice.id}`, { token: bob.token, body: { body: 'late reply', reply_to_id: m.id } });
});

test('chat: reactions can be added, changed and removed, one per person', { skip }, async () => {
  const m = await send(alice, bob, { body: 'We passed!' });
  const react = (who: TestUser, emoji: string | null) => app.call('PUT', `/messages/${m.id}/reaction`, { token: who.token, body: { emoji } });
  assert.deepEqual((await react(bob, '👍')).data.reactions, [{ user_id: bob.id, emoji: '👍' }]);
  assert.deepEqual((await react(bob, '🎉')).data.reactions, [{ user_id: bob.id, emoji: '🎉' }], 'a new emoji replaces the old one');
  assert.equal((await react(alice, '❤️')).data.reactions.length, 2);
  assert.equal((await react(bob, '🎉')).data.reactions.length, 1, 'the same emoji again removes it');
  assert.deepEqual((await react(alice, null)).data.reactions, []);
  assert.equal((await react(carol, '👀')).status, 404);
  assert.deepEqual((await seenBy(bob, alice, m.id)).reactions, []);
});

test('chat: pinned messages are listed newest first and leave the list when unpinned or unsent', { skip }, async () => {
  const first = await send(alice, bob, { body: 'Exam is on Monday' });
  const second = await send(bob, alice, { body: 'Room 204' });
  const pins = (me: TestUser, other: TestUser): Promise<any[]> => app.ok(200, 'GET', `/conversations/${other.id}/pinned`, { token: me.token });
  await app.ok(404, 'PATCH', `/messages/${first.id}/pin`, { token: carol.token, body: { pinned: true } });
  await app.ok(200, 'PATCH', `/messages/${first.id}/pin`, { token: bob.token, body: { pinned: true } });
  await app.ok(200, 'PATCH', `/messages/${second.id}/pin`, { token: alice.token, body: { pinned: true } });

  const list = await pins(alice, bob);
  assert.deepEqual(list.map(p => p.body), ['Room 204', 'Exam is on Monday']);
  assert.equal(list[1].pinned_by_name, bob.username);
  const state = await app.ok(200, 'GET', `/conversations/${alice.id}`, { token: bob.token });
  assert.equal(state.pinned_count, 2);
  assert.equal(state.latest_pinned.id, second.id);

  await app.ok(200, 'PATCH', `/messages/${first.id}/pin`, { token: alice.token, body: { pinned: false } });
  await app.ok(200, 'DELETE', `/messages/${second.id}`, { token: bob.token });
  assert.deepEqual(await pins(bob, alice), []);
  assert.deepEqual(await pins(carol, alice), []);
});

test('chat: search finds text and file names, only inside my own chat', { skip }, async () => {
  const text = await send(alice, bob, { body: 'The Fourier transform is on page 42' });
  const file = await sendFile(bob, alice, 'fourier-notes.pdf', uniquePdf());
  const find = (me: TestUser, other: TestUser, q: string): Promise<any[]> =>
    app.ok(200, 'GET', `/conversations/${other.id}/search?q=${encodeURIComponent(q)}`, { token: me.token });
  assert.deepEqual((await find(bob, alice, 'FOURIER')).map(m => m.id).sort(), [text.id, file.id].sort());
  assert.deepEqual(await find(bob, alice, '%'), [], '% is ordinary text, not "match everything"');
  assert.deepEqual(await find(bob, alice, ''), []);
  assert.deepEqual(await find(carol, alice, 'fourier'), []);
  assert.deepEqual(await find(carol, bob, 'fourier'), []);
  await app.ok(200, 'DELETE', `/messages/${text.id}`, { token: alice.token });
  assert.deepEqual((await find(bob, alice, 'fourier')).map(m => m.id), [file.id]);
});

test('chat: shared media separates pictures from files and is private to the two people', { skip }, async () => {
  const picture = await sendFile(alice, bob, 'board.png', PNG);
  const file = await sendFile(alice, bob, 'handout.pdf', uniquePdf());
  const media = await app.ok(200, 'GET', `/conversations/${alice.id}/media`, { token: bob.token });
  assert.ok(media.photos.some((x: any) => x.message_id === picture.id && x.name === 'board.png' && x.url));
  assert.ok(media.files.some((x: any) => x.message_id === file.id && x.name === 'handout.pdf' && x.url));
  assert.ok(!media.files.some((x: any) => x.message_id === picture.id));
  assert.deepEqual(await app.ok(200, 'GET', `/conversations/${alice.id}/media`, { token: carol.token }), { photos: [], videos: [], files: [] });
});

test('chat: an attachment shows the name its sender gave it, even if the same file is already in the app', { skip }, async () => {
  const bytes = uniquePdf();
  await app.ok(201, 'POST', '/notes/upload', { token: carol.token, form: fileForm('carols-private-name.pdf', bytes, { collection: 'Mine' }) });
  const m = await sendFile(alice, bob, 'chapter-3.pdf', bytes);
  assert.equal(m.attachment_name, 'chapter-3.pdf');
  assert.equal((await seenBy(alice, bob, m.id)).attachment_name, 'chapter-3.pdf', 'for the sender');
  assert.equal((await seenBy(bob, alice, m.id)).attachment_name, 'chapter-3.pdf', 'for the receiver');
  const reply = await send(bob, alice, { body: 'thanks', reply_to_id: m.id });
  assert.equal((await seenBy(alice, bob, reply.id)).reply_to.attachment_name, 'chapter-3.pdf', 'in a reply');
});

test('chat: settings are saved for the right person', { skip }, async () => {
  const change = (who: TestUser, other: TestUser, body: unknown) => app.call('PATCH', `/conversations/${other.id}/settings`, { token: who.token, body });
  const settings = async (who: TestUser, other: TestUser) => (await app.ok(200, 'GET', `/conversations/${other.id}`, { token: who.token })).settings;
  assert.equal((await change(alice, bob, { nickname_other: 'Bobby', muted_until: new Date(Date.now() + 3_600_000).toISOString() })).status, 200);
  const mine = await settings(alice, bob), his = await settings(bob, alice);
  assert.equal(mine.nickname_other, 'Bobby');
  assert.equal(his.nickname_me, 'Bobby');
  assert.equal(mine.is_muted, true);
  assert.equal(his.is_muted, false, 'muting is personal');
  const found = await app.ok(200, 'GET', '/connections/search?q=bobb', { token: alice.token });
  assert.deepEqual(found.map((u: any) => u.id), [bob.id], 'connections can be found by nickname');

  for (const bad of [{ read_receipts: 'yes' }, { allow_sharing: 1 }, { is_restricted: 'no' }, { muted_until: 'soon' }, { disappearing_seconds: 60 }]) {
    assert.equal((await change(alice, bob, bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await change(carol, alice, { nickname_other: 'x' })).status, 404, 'there is no chat to change');
  assert.equal((await change(alice, bob, { nickname_other: null, muted_until: null })).status, 200);
  assert.equal((await settings(alice, bob)).is_muted, false);
});

test('chat: a message goes from sent to seen, unless the reader turned read receipts off', { skip }, async () => {
  const state = async (id: number) => (await seenBy(alice, bob, id)).delivery_state;
  const first = await send(alice, bob, { body: 'Did you read this?' });
  assert.equal(await state(first.id), 'sent');
  await chat(bob, alice);
  assert.equal(await state(first.id), 'seen');

  await app.ok(200, 'PATCH', `/conversations/${alice.id}/settings`, { token: bob.token, body: { read_receipts: false } });
  const second = await send(alice, bob, { body: 'And this?' });
  await chat(bob, alice);
  assert.equal(await state(second.id), 'delivered');
  await app.ok(200, 'PATCH', `/conversations/${alice.id}/settings`, { token: bob.token, body: { read_receipts: true } });
});

test('chat: disappearing messages are hidden everywhere after 24 hours', { skip }, async () => {
  await app.ok(200, 'PATCH', `/conversations/${bob.id}/settings`, { token: alice.token, body: { disappearing_seconds: 86400 } });
  const m = await send(alice, bob, { body: 'vanishing text' });
  const hours = (new Date(m.expires_at).getTime() - Date.now()) / 3_600_000;
  assert.ok(hours > 23.9 && hours < 24.1, `expires in ${hours} hours`);
  await app.ok(200, 'PATCH', `/messages/${m.id}/pin`, { token: bob.token, body: { pinned: true } });
  await app.pool.query(`update messages set expires_at = now() - interval '1 second' where id = $1`, [m.id]);

  assert.equal(await seenBy(bob, alice, m.id), undefined);
  assert.deepEqual(await app.ok(200, 'GET', `/conversations/${alice.id}/pinned`, { token: bob.token }), []);
  assert.deepEqual(await app.ok(200, 'GET', `/conversations/${alice.id}/search?q=vanishing`, { token: bob.token }), []);
  await app.ok(404, 'PUT', `/messages/${m.id}/reaction`, { token: bob.token, body: { emoji: '👍' } });
  await app.ok(200, 'PATCH', `/conversations/${bob.id}/settings`, { token: alice.token, body: { disappearing_seconds: null } });
  assert.equal((await send(alice, bob, { body: 'this one stays' })).expires_at, null);
});

test('chat: a shared book can be saved to My Books by the receiver only', { skip }, async () => {
  const item = await app.ok(201, 'POST', '/items', { token: alice.token, body: { kind: 'book', title: 'Signals and Systems', author: 'Oppenheim' } });
  await app.ok(404, 'POST', `/messages/${bob.id}/share-item`, { token: alice.token, body: { resource_id: item.id } }); // no file stored yet
  const bytes = uniquePdf();
  await app.ok(201, 'POST', '/notes/upload', { token: carol.token, form: fileForm('carols-copy.pdf', bytes, { collection: 'Mine' }) });
  await app.ok(200, 'POST', `/items/${item.id}/file`, { token: alice.token, form: fileForm('signals.pdf', bytes) });
  await app.ok(404, 'POST', `/messages/${alice.id}/share-item`, { token: bob.token, body: { resource_id: item.id } }); // not in Bob's library
  const m = await app.ok(201, 'POST', `/messages/${bob.id}/share-item`, { token: alice.token, body: { resource_id: item.id, body: 'For the exam' } });
  assert.equal(m.share_kind, 'book');
  const shown = await seenBy(bob, alice, m.id);
  assert.equal(shown.attachment_name, 'signals.pdf');
  assert.equal(shown.body, 'For the exam');

  await app.ok(404, 'POST', `/messages/${m.id}/save`, { token: alice.token, body: {} }); // my own message
  await app.ok(404, 'POST', `/messages/${m.id}/save`, { token: carol.token, body: {} });
  const saved = await app.ok(200, 'POST', `/messages/${m.id}/save`, { token: bob.token, body: {} });
  assert.equal(saved.kind, 'book');
  assert.equal(saved.title, 'signals');
  const file = await app.ok(200, 'GET', `/items/${saved.id}/file`, { token: bob.token });
  assert.equal(file.name, 'signals.pdf');
});

test('requested books arrive, and are saved, under the owner\'s file name', { skip }, async () => {
  await app.ok(200, 'PATCH', '/me', { token: alice.token, body: { sharing: true } });
  for (const stored of [true, false]) { // the file is already in the library, or is uploaded while sending
    const bytes = uniquePdf();
    await app.ok(201, 'POST', '/notes/upload', { token: carol.token, form: fileForm('carols-request-copy.pdf', bytes, { collection: 'Mine' }) });
    const item = await app.ok(201, 'POST', '/items', { token: alice.token, body: { kind: 'book', title: `Requested ${stored}`, author: 'Author' } });
    if (stored) await app.ok(200, 'POST', `/items/${item.id}/file`, { token: alice.token, form: fileForm('alices-book.pdf', bytes) });
    const request = await app.ok(201, 'POST', '/requests', { token: bob.token, body: { resource_id: item.id, owner_id: alice.id } });
    const accepted = await app.ok(200, 'PATCH', `/requests/${request.id}`, { token: alice.token, body: { action: 'accept' } });
    assert.equal(accepted.sent, stored);
    if (!stored) await app.ok(200, 'POST', `/requests/${request.id}/send`, { token: alice.token, form: fileForm('alices-book.pdf', bytes) });
    const received = (await chat(bob, alice)).find(m => m.request_id === request.id);
    assert.equal(received.attachment_name, 'alices-book.pdf');
    await app.ok(200, 'POST', `/requests/${request.id}/save`, { token: bob.token });
    assert.equal((await app.ok(200, 'GET', `/items/${item.id}/file`, { token: bob.token })).name, 'alices-book.pdf');
  }
});

test('chat: my notes can be shared and saved once; other people\'s notes cannot be shared', { skip }, async () => {
  const pdfNote = await app.ok(201, 'POST', '/notes/upload', { token: alice.token, form: fileForm('week-1.pdf', uniquePdf(), { collection: 'CSE 3109' }) });
  await app.ok(404, 'POST', `/messages/${alice.id}/share-note`, { token: bob.token, body: { note_id: pdfNote.id } });
  const m = await app.ok(201, 'POST', `/messages/${bob.id}/share-note`, { token: alice.token, body: { note_id: pdfNote.id } });
  const saved = await app.ok(200, 'POST', `/messages/${m.id}/save`, { token: bob.token, body: { collection: 'From Alice' } });
  assert.equal(saved.kind, 'note');
  assert.equal((await app.ok(200, 'GET', `/notes/${saved.id}`, { token: bob.token })).collection, 'From Alice');
  await app.ok(409, 'POST', `/messages/${m.id}/save`, { token: bob.token, body: {} });

  // A written note needs its PDF copy first.
  const written = await app.ok(201, 'POST', '/notes', { token: alice.token, body: { collection: 'CSE 3109', title: 'Summary', content: '<p>Short</p>' } });
  await app.ok(409, 'POST', `/messages/${bob.id}/share-note`, { token: alice.token, body: { note_id: written.id } });
  await app.ok(200, 'PUT', `/notes/${written.id}/pdf`, { token: alice.token, form: fileForm('x.pdf', uniquePdf()) });
  const shared = await app.ok(201, 'POST', `/messages/${bob.id}/share-note`, { token: alice.token, body: { note_id: written.id } });
  assert.equal((await seenBy(bob, alice, shared.id)).attachment_name, 'Summary.pdf');

  const text = await app.ok(201, 'POST', `/messages/${bob.id}`, { token: alice.token, body: { body: 'Line <one>\nLine two', share_kind: 'note' } });
  const textNote = await app.ok(200, 'POST', `/messages/${text.id}/save`, { token: bob.token, body: { title: 'Lines' } });
  assert.match((await app.ok(200, 'GET', `/notes/${textNote.id}`, { token: bob.token })).content, /Line &lt;one&gt;<br\s*\/?>Line two/);
  const plain = await send(alice, bob, { body: 'just talking' });
  await app.ok(400, 'POST', `/messages/${plain.id}/save`, { token: bob.token, body: {} });
});

test('chat: bad messages are refused', { skip }, async () => {
  const post = (body: unknown, to = bob.id) => app.call('POST', `/messages/${to}`, { token: alice.token, body });
  assert.equal((await post({ body: '' })).status, 400);
  assert.equal((await post({ body: 'x'.repeat(4001) })).status, 400);
  assert.equal((await post({ body: 'hi' }, alice.id)).status, 400, 'not to myself');
  assert.equal((await post({ body: '::gif::https://evil.example/a.gif' })).status, 400, 'only GIPHY pictures');
  assert.equal((await post({ body: 'a book', share_kind: 'book' })).status, 400, 'a book needs a PDF');
  assert.equal((await post({ body: 'hi' }, '00000000-0000-4000-8000-000000000000')).status, 404);
  assert.equal((await app.call('POST', `/messages/${bob.id}`, { token: alice.token, form: fileForm('virus.pdf', Buffer.from('MZ fake')) })).status, 400);
  assert.equal((await app.call('POST', `/messages/${bob.id}`, { body: { body: 'hi' } })).status, 401, 'signed out');
});

test('connections: after disconnecting, a new request has to be accepted first', { skip }, async () => {
  const dave = await app.signUp('chat_dave'), erin = await app.signUp('chat_erin');
  await app.connect(dave, erin);
  const found = async (me: TestUser, other: TestUser) => (await app.ok(200, 'GET', `/connections/search?q=${other.username}`, { token: me.token })).length;
  const gone = async (me: TestUser) => (await app.ok(200, 'GET', '/disconnections', { token: me.token })).map((u: any) => u.id);
  assert.equal(await found(dave, erin), 1);
  await app.ok(400, 'DELETE', `/connections/${dave.id}`, { token: dave.token });
  await app.ok(404, 'DELETE', '/connections/00000000-0000-4000-8000-000000000000', { token: dave.token });
  await app.ok(200, 'DELETE', `/connections/${erin.id}`, { token: dave.token });
  assert.equal(await found(dave, erin), 0);
  assert.equal(await found(erin, dave), 0);
  assert.ok((await gone(dave)).includes(erin.id));
  assert.deepEqual(await gone(carol), [], 'nobody else sees it');

  await send(erin, dave, { body: 'Can we connect again?' });
  await app.ok(409, 'POST', `/messages/${dave.id}`, { token: erin.token, body: { body: 'Hello?' } });
  await app.ok(200, 'PATCH', `/message-requests/${erin.id}`, { token: dave.token, body: { action: 'accept' } });
  await send(erin, dave, { body: 'Thanks!' });
  assert.equal(await found(dave, erin), 1);
  assert.deepEqual(await gone(dave), []);
});

// Last: it ends the chat between Alice and Bob.
test('chat: a blocked person can no longer write, and disappears from search and the inbox', { skip }, async () => {
  await app.ok(200, 'POST', `/blocks/${bob.id}`, { token: alice.token });
  for (const [me, other] of [[alice, bob], [bob, alice]]) {
    await app.ok(403, 'POST', `/messages/${other.id}`, { token: me.token, body: { body: 'hello?' } });
    assert.deepEqual(await app.ok(200, 'GET', `/connections/search?q=${other.username}`, { token: me.token }), []);
    assert.ok(!(await app.ok(200, 'GET', '/inbox', { token: me.token })).some((c: any) => c.partner_id === other.id));
  }
  await app.ok(200, 'DELETE', `/blocks/${bob.id}`, { token: alice.token });
  await send(bob, alice, { body: 'hello again' });
});
