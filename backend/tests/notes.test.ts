// Notes: folders, deleting, saved PDF copies, pictures, and keeping them private.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { PDF, PNG, fileForm, skip, startTestApp, uniquePdf, useTestSettings, type TestApp, type TestUser } from './helpers/test-app.js';

useTestSettings();
let app: TestApp, me: TestUser, other: TestUser;

before(async () => {
  if (skip) return;
  app = await startTestApp();
  me = await app.signUp('notes_me');
  other = await app.signUp('notes_other');
});
after(async () => { await app?.close(); });

const folder = (name: string, parent_id: number | null = null, who = me) =>
  app.call('POST', '/notes/collections', { token: who.token, body: { name, parent_id } });
const note = (body: Record<string, unknown>) => app.ok(201, 'POST', '/notes', { token: me.token, body });
const folders = (who = me): Promise<any[]> => app.ok(200, 'GET', '/notes/collections', { token: who.token });

test('note folders: create, nest, rename and move', { skip }, async () => {
  const root = await folder('  Semester   5 ');
  assert.equal(root.status, 201);
  assert.equal(root.data.name, 'Semester 5', 'extra spaces are removed');
  const child = (await folder('Week 1', root.data.id)).data;
  assert.equal(child.parent_id, root.data.id);

  assert.equal((await folder('semester 5')).status, 409, 'same name, other capitals');
  assert.equal((await folder('a/b')).status, 400);
  assert.equal((await folder('')).status, 400);
  assert.equal((await folder('Inside', root.data.id, other)).status, 404, 'not in another student\'s folder');

  const change = (id: number, body: unknown, who = me) => app.call('PATCH', `/notes/collections/id/${id}`, { token: who.token, body });
  assert.equal((await change(child.id, { name: 'Week one' })).data.name, 'Week one');
  assert.equal((await change(root.data.id, { parent_id: child.id })).status, 400, 'not into its own subfolder');
  assert.equal((await change(root.data.id, { parent_id: root.data.id })).status, 400, 'not into itself');
  assert.equal((await change(child.id, {})).status, 400);
  assert.equal((await change(child.id, { name: 'Stolen' }, other)).status, 404);
  assert.equal((await change(child.id, { parent_id: null })).data.parent_id, null);
  assert.deepEqual((await folders()).map(f => f.name).sort(), ['Semester 5', 'Week one']);
  assert.deepEqual(await folders(other), []);
});

test('note folders: at most 8 levels deep, also when moving', { skip }, async () => {
  let parent: number | null = null;
  let top = 0;
  for (let level = 1; level <= 8; level++) {
    const made = await folder(`Level ${level}`, parent);
    assert.equal(made.status, 201, `level ${level}`);
    parent = made.data.id;
    top ||= made.data.id;
  }
  assert.equal((await folder('Level 9', parent)).status, 400);
  const holder = (await folder('Holder')).data;
  assert.equal((await app.call('PATCH', `/notes/collections/id/${top}`, { token: me.token, body: { parent_id: holder.id } })).status, 400);
  await app.ok(200, 'DELETE', `/notes/collections/id/${top}`, { token: me.token });
  assert.ok(!(await folders()).some(f => f.name.startsWith('Level ')), 'subfolders go with their folder');
});

test('note folders: deleting one removes the notes inside, but only for its owner', { skip }, async () => {
  const root = (await folder('To delete')).data;
  const sub = (await folder('Sub', root.id)).data;
  const inside = await note({ collection_id: sub.id, title: 'Inside' });
  const outside = await note({ collection: 'Kept', title: 'Outside' });
  await app.call('DELETE', `/notes/collections/id/${root.id}`, { token: other.token });
  await app.ok(200, 'GET', `/notes/${inside.id}`, { token: me.token });

  await app.ok(200, 'DELETE', `/notes/collections/id/${root.id}`, { token: me.token });
  await app.ok(404, 'GET', `/notes/${inside.id}`, { token: me.token });
  await app.ok(200, 'GET', `/notes/${outside.id}`, { token: me.token });
});

test('notes: another student cannot delete my note, I can', { skip }, async () => {
  const mine = await note({ collection: 'CSE 3109', title: 'Keep me' });
  await app.call('DELETE', `/notes/${mine.id}`, { token: other.token });
  await app.ok(200, 'GET', `/notes/${mine.id}`, { token: me.token });
  await app.ok(200, 'DELETE', `/notes/${mine.id}`, { token: me.token });
  await app.ok(404, 'GET', `/notes/${mine.id}`, { token: me.token });
});

test('notes: title, favourite and folder can be changed; wrong values are refused', { skip }, async () => {
  const n = await note({ collection: 'Changes', title: 'Before' });
  const change = (body: unknown, who = me) => app.call('PATCH', `/notes/${n.id}`, { token: who.token, body });
  assert.equal((await change({ title: 'After', is_favorite: true })).status, 200);
  const row = (await app.ok(200, 'GET', '/notes?q=After', { token: me.token }))[0];
  assert.equal(row.is_favorite, true);
  assert.equal((await change({ is_favorite: 'yes' })).status, 400);
  assert.equal((await change({ title: '' })).status, 400);
  assert.equal((await change({})).status, 400);
  assert.equal((await change({ title: 'Stolen' }, other)).status, 404);
  const foreign = (await folder('Theirs', null, other)).data;
  assert.equal((await change({ collection_id: foreign.id })).status, 404, 'not into another student\'s folder');
});

test('notes: the text is stored encrypted and unsafe HTML is removed', { skip }, async () => {
  const n = await note({ collection: 'Safe', title: 'Safe', content: '<p>Bayes theorem</p><script>alert(1)</script><img src=x onerror="alert(1)">' });
  const shown = (await app.ok(200, 'GET', `/notes/${n.id}`, { token: me.token })).content;
  assert.match(shown, /Bayes theorem/);
  assert.doesNotMatch(shown, /<script|onerror/i);
  const { rows: [stored] } = await app.pool.query('select content from notes where id = $1', [n.id]);
  assert.doesNotMatch(stored.content, /Bayes/);
});

test('notes: the saved PDF copy is private, encrypted, and dropped after an edit', { skip }, async () => {
  const n = await note({ collection: 'PDF', title: 'With PDF', content: '<p>v1</p>' });
  const path = `/notes/${n.id}/pdf`;
  assert.equal((await app.ok(200, 'GET', path, { token: me.token })).data, null);
  await app.ok(400, 'PUT', path, { token: me.token, form: fileForm('x.pdf', Buffer.from('not a pdf')) });
  await app.ok(404, 'PUT', path, { token: other.token, form: fileForm('x.pdf', PDF) });
  await app.ok(200, 'PUT', path, { token: me.token, form: fileForm('x.pdf', PDF, { thumb: 'data:image/jpeg;base64,AAAA' }) });

  assert.equal((await app.ok(200, 'GET', path, { token: me.token })).data, PDF.toString('base64'));
  await app.ok(404, 'GET', path, { token: other.token });
  const { rows: [stored] } = await app.pool.query('select data, thumb from note_pdfs where note_id = $1', [n.id]);
  assert.ok(!stored.data.includes(PDF.toString('base64')));
  assert.ok(!stored.thumb.includes('image/jpeg'));
  const listed = (await app.ok(200, 'GET', '/notes?q=With%20PDF', { token: me.token }))[0];
  assert.equal(listed.thumb, 'data:image/jpeg;base64,AAAA');

  await app.ok(200, 'PATCH', `/notes/${n.id}`, { token: me.token, body: { content: '<p>v2</p>' } });
  assert.equal((await app.ok(200, 'GET', path, { token: me.token })).data, null, 'an old PDF is not shown after an edit');
});

test('notes: an uploaded PDF opens with my own file name, for me only', { skip }, async () => {
  const bytes = uniquePdf();
  await app.ok(201, 'POST', '/notes/upload', { token: other.token, form: fileForm('their-name.pdf', bytes, { collection: 'X' }) });
  const up = await app.ok(201, 'POST', '/notes/upload', { token: me.token, form: fileForm('my-name.pdf', bytes, { collection: 'Uploads' }) });
  const file = await app.ok(200, 'GET', `/notes/${up.id}/file`, { token: me.token });
  assert.match(file.name, /^my-name(\.pdf)?$/); // the note title is used as the file name
  assert.equal(file.mime, 'application/pdf');
  await app.ok(404, 'GET', `/notes/${up.id}/file`, { token: other.token });
  await app.ok(400, 'POST', '/notes/upload', { token: me.token, form: fileForm('photo.png', PNG, { collection: 'Uploads' }) });

  // Deleting my copy must not break the other student's copy of the same file.
  await app.ok(200, 'DELETE', `/notes/${up.id}`, { token: me.token });
  const theirs = (await app.ok(200, 'GET', '/notes?q=their-name', { token: other.token }))[0];
  assert.match((await app.ok(200, 'GET', `/notes/${theirs.id}/file`, { token: other.token })).url, /^https:\/\/storage\.test\//);
});

test('notes: pictures are checked and private', { skip }, async () => {
  const upload = (name: string, bytes: Buffer) => app.call('POST', '/notes/images', { token: me.token, form: fileForm(name, bytes, {}, 'image') });
  const image = await upload('graph.png', PNG);
  assert.equal(image.status, 201);
  assert.equal(image.data.state, 'available');
  assert.match((await app.ok(200, 'GET', `/notes/images/${image.data.id}/url`, { token: me.token })).url, /^https:\/\/storage\.test\//);
  await app.ok(404, 'GET', `/notes/images/${image.data.id}/url`, { token: other.token });
  assert.equal((await upload('notes.pdf', PDF)).status, 400);
  assert.equal((await upload('fake.png', Buffer.from('not a picture'))).status, 400);
  assert.equal((await upload('huge.png', Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]))).status, 413);
  await app.ok(400, 'POST', '/notes/images', { token: me.token, body: {} });
});

test('home search finds my notes but never another student\'s', { skip }, async () => {
  await note({ collection: 'Find', title: 'Zebra crossing algorithm' });
  const search = (who: TestUser, q: string) => app.ok(200, 'GET', `/search?q=${q}`, { token: who.token });
  assert.deepEqual((await search(me, 'zebra')).notes.map((n: any) => n.title), ['Zebra crossing algorithm']);
  assert.deepEqual((await search(other, 'zebra')).notes, []);
  assert.deepEqual(await search(me, 'z'), { courses: [], notes: [], questions: [] });
});
