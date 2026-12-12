import { Router } from 'express';
import { one, rows, query, tx } from '../db.js';
import { wrap, bad, notFound } from '../middleware/errors.js';
import { upload, saveUpload, discardFile, inspectUpload } from '../services/files.js';
import { notify, notifyNewMessage } from '../services/notify.js';
import { decrypt, encrypt } from '../services/crypto.js';
import { createFileDeliveryUrl } from '../services/storage-delivery.js';
import { limit, byUser } from '../middleware/limits.js';
import * as v from '../middleware/validate.js';
import type { AppDependencies } from '../types/app.js';

const isBlocked = (db, a, b) => db.one(
  'select 1 from blocks where (blocker_id = $1 and blocked_id = $2) or (blocker_id = $2 and blocked_id = $1)', [a, b]);

const REQUEST_MAX_CHARS = 500;      // the first message to a stranger is a short request
const NOTE_TEXT_MAX_CHARS = 20000;  // a shared text note
const REQUESTS_PER_DAY = 20;        // new message requests one student may start per day

/** Plain text from a note's HTML (line breaks kept, tags removed). */
const htmlToText = (html: string) => String(html || '')
  .replace(/<\s*br\s*\/?>/gi, '\n')
  .replace(/<\/(p|div|h[1-6]|li|tr|blockquote|pre)>/gi, '\n')
  .replace(/<li[^>]*>/gi, '• ')
  .replace(/<[^>]*>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
  .replace(/\n{3,}/g, '\n\n').trim();

/** Plain text -> simple note HTML (escaped, paragraphs and line breaks kept), so a saved text note keeps its layout. */
const textToHtml = (text: string) => String(text || '').split(/\n{2,}/)
  .map(par => '<p>' + par.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').trim().replace(/\n/g, '<br>') + '</p>').join('');

/**
 * Find (or create) the conversation between me and `other` and decide whether I may write in it.
 *   no conversation yet, not connected  -> a new PENDING message request (I started it)
 *   no conversation yet, connected      -> a normal conversation
 *   pending, I started it               -> I already sent my request: wait for them (409)
 *   declined, I started it              -> not allowed (403)
 *   pending / declined, THEY started it -> I am writing back, which accepts the request
 * Must run inside a transaction (the row is locked).
 */
async function openConversation(t, me: string, other: string) {
  const pair = `user_low_id = least($1::uuid,$2::uuid) and user_high_id = greatest($1::uuid,$2::uuid)`;
  const connected = !!(await t.one('select 1 from v_connections where user_id = $1 and peer_id = $2 limit 1', [me, other]));
  let conv = await t.one(`select id, user_low_id, status, initiated_by from conversations where ${pair} for update`, [me, other]);

  if (!conv) {
    if (!connected) {
      const { n } = await t.one(
        `select count(*)::int as n from conversations
          where initiated_by = $1 and created_at > now() - interval '1 day'`, [me]);
      if (n >= REQUESTS_PER_DAY) bad('You have started many message requests today. Please wait for replies before sending more.', 429);
    }
    conv = await t.one(
      `insert into conversations(user_low_id, user_high_id, status, initiated_by)
       values (least($1::uuid,$2::uuid), greatest($1::uuid,$2::uuid), $3, $1)
       on conflict (user_low_id, user_high_id) do update set user_low_id = excluded.user_low_id
       returning id, user_low_id, status, initiated_by`, [me, other, connected ? 'accepted' : 'pending']);
    return { conv, isRequest: conv.status === 'pending' && conv.initiated_by === me, accepted: false };
  }
  if (conv.status === 'accepted') return { conv, isRequest: false, accepted: false };

  if (conv.initiated_by === me) {
    if (connected) { // they became connections through a file request in the meantime
      await t.query(`update conversations set status = 'accepted' where id = $1`, [conv.id]);
      return { conv: { ...conv, status: 'accepted' }, isRequest: false, accepted: false };
    }
    if (conv.status === 'pending') bad('Your message request is waiting to be accepted. You can write again once they accept it.', 409);
    bad('This member did not accept your message request.', 403);
  }
  await t.query(`update conversations set status = 'accepted' where id = $1`, [conv.id]);
  return { conv: { ...conv, status: 'accepted' }, isRequest: false, accepted: true };
}

/** 1-to-1 messaging, message requests, user search, blocking (FR-32..36, UC-10). */
export default function messageRoutes({ storage }: Pick<AppDependencies, 'storage'>) {
  const r = Router();

  r.get('/users/search', wrap(async (req, res) => {
    const q = v.str(req.query.q ?? '', { name: 'q', max: 100 });
    if (q.length < 2) return res.json([]);
    res.json(await rows(
      `select id, username from users
        where status = 'active' and id <> $1 and (username ilike $2 or email = $3)
        order by username limit 20`, [req.user.id, v.like(q), q.toLowerCase()]));
  }));

  // Inbox: one row per ACCEPTED conversation, newest first, with unread flag (FR-33).
  // Message requests that are still waiting (or declined) live under /message-requests.
  r.get('/inbox', wrap(async (req, res) => {
    res.json(await rows(
      `select pr.partner_id, u.username, m.body, (m.file_id is not null) as attachment, m.share_kind, m.created_at,
              (m.sender_id <> $1 and m.created_at > coalesce(
                 case when c.user_low_id = $1 then c.last_read_low_at else c.last_read_high_at end, '-infinity')) as unread
         from conversations c
         cross join lateral (select case when c.user_low_id = $1 then c.user_high_id else c.user_low_id end as partner_id) pr
         join users u on u.id = pr.partner_id
         join lateral (select * from messages mm where mm.conversation_id = c.id and not mm.is_removed
                        order by mm.created_at desc, mm.id desc limit 1) m on true
        where $1 in (c.user_low_id, c.user_high_id) and c.status = 'accepted'
          and not exists (select 1 from blocks b where (b.blocker_id = $1 and b.blocked_id = pr.partner_id)
                                                    or (b.blocker_id = pr.partner_id and b.blocked_id = $1))
        order by m.created_at desc limit 100`, [req.user.id]));
  }));

  // ---- Message requests -------------------------------------------------------------------
  // dir=to   : requests other students sent ME that wait for my answer
  // dir=from : requests I sent that are still waiting, or were declined
  r.get('/message-requests', wrap(async (req, res) => {
    const dir = v.oneOf(req.query.dir ?? 'to', ['to', 'from'], 'dir');
    res.json(await rows(
      `select pr.peer_id, u.username, t.name as tier, c.status, c.created_at,
              m.body, (m.file_id is not null) as attachment, m.share_kind, m.created_at as sent_at
         from conversations c
         cross join lateral (select case when c.user_low_id = $1 then c.user_high_id else c.user_low_id end as peer_id) pr
         join users u on u.id = pr.peer_id
         join user_profiles p on p.user_id = u.id
         join membership_tiers t on t.id = p.tier_id
         join lateral (select * from messages mm where mm.conversation_id = c.id and not mm.is_removed
                        order by mm.created_at asc, mm.id asc limit 1) m on true
        where $1 in (c.user_low_id, c.user_high_id)
          and ( ($2 = 'to'   and c.initiated_by = pr.peer_id and c.status = 'pending')
             or ($2 = 'from' and c.initiated_by = $1         and c.status in ('pending','declined')) )
          and not exists (select 1 from blocks b where (b.blocker_id = $1 and b.blocked_id = pr.peer_id)
                                                    or (b.blocker_id = pr.peer_id and b.blocked_id = $1))
        order by c.created_at desc limit 100`, [req.user.id, dir]));
  }));

  // State of my conversation with one person, so the chat knows whether it is a request, accepted, or declined.
  r.get('/conversations/:uid', wrap(async (req, res) => {
    const other = v.uuid(req.params.uid, 'user id');
    const conv = await one(
      `select status, initiated_by from conversations
        where user_low_id = least($1::uuid,$2::uuid) and user_high_id = greatest($1::uuid,$2::uuid)`, [req.user.id, other]);
    const connected = !!(await one('select 1 from v_connections where user_id = $1 and peer_id = $2 limit 1', [req.user.id, other]));
    if (!conv) return res.json({ status: connected ? 'accepted' : 'none', i_started: false, connected });
    res.json({ status: conv.status, i_started: conv.initiated_by === req.user.id, connected });
  }));

  // accept / decline (the receiver) or cancel (the sender, while it is still waiting)
  r.patch('/message-requests/:uid', limit({ max: 120, key: byUser }), wrap(async (req, res) => {
    const other = v.uuid(req.params.uid, 'user id');
    const action = v.oneOf(req.body.action, ['accept', 'decline', 'cancel'], 'action');
    if (await isBlocked({ one }, req.user.id, other)) bad('Not allowed', 403);
    const conv = await one(
      `select id, status, initiated_by from conversations
        where user_low_id = least($1::uuid,$2::uuid) and user_high_id = greatest($1::uuid,$2::uuid)`, [req.user.id, other]);
    if (!conv || conv.status === 'accepted') notFound('Message request');

    if (action === 'cancel') {
      if (conv.initiated_by !== req.user.id || conv.status !== 'pending') bad('Only your own waiting request can be cancelled', 403);
      await query('delete from conversations where id = $1', [conv.id]); // its messages go with it
      return res.json({ ok: true, status: 'cancelled' });
    }
    if (conv.initiated_by !== other) bad('Only the person who received the request can answer it', 403);
    if (action === 'decline') {
      await query(`update conversations set status = 'declined' where id = $1`, [conv.id]);
      return res.json({ ok: true, status: 'declined' });
    }
    await query(`update conversations set status = 'accepted' where id = $1`, [conv.id]);
    await notify({ one, query }, { userId: other, actorId: req.user.id, type: 'new_message', message: `${req.user.username} accepted your message request` });
    res.json({ ok: true, status: 'accepted' });
  }));

  // Messages with one person; attachments become short-lived signed URLs; marks the chat as read (FR-34).
  // A message that delivered a requested file also carries request_id / request_rating / can_rate,
  // so the receiver can rate it (right / wrong) right inside the chat.
  r.get('/messages/:uid', wrap(async (req, res) => {
    const other = v.uuid(req.params.uid, 'user id');
    const conv = await one(
      `select id, user_low_id from conversations
        where user_low_id = least($1::uuid,$2::uuid) and user_high_id = greatest($1::uuid,$2::uuid)`, [req.user.id, other]);
    if (!conv) return res.json([]);
    const list = (await rows(
      `select * from (
         select m.id, m.sender_id, m.body, m.share_kind, m.created_at, f.id as file_id,
                f.storage_key, f.storage_provider, f.original_name, f.mime_type,
                r.display_name as reference_name, r.mime_type as reference_mime,
                rr.id as request_id, rr.rating as request_rating,
                (rr.requester_id = $2 and rr.status = 'sent' and rr.rating is null) as can_rate
           from messages m left join files f on f.id = m.file_id
                and f.deleted_at is null and f.status = 'ready'
           left join lateral (
             select r.display_name,r.mime_type
               from public.file_references r
              where r.file_id=m.file_id
                and r.user_id=$2
                and r.reference_kind='dm'
                and r.source_id=m.id::text
              limit 1
           ) r on true
           left join resource_requests rr on rr.delivered_message_id = m.id
          where m.conversation_id = $1 and not m.is_removed
          order by m.created_at desc, m.id desc limit 200) x
        order by created_at, id`, [conv.id, req.user.id]));
    await query(
      `update conversations set ${conv.user_low_id === req.user.id ? 'last_read_low_at' : 'last_read_high_at'} = now() where id = $1`, [conv.id]);
    res.json(await Promise.all(list.map(async ({ file_id, storage_key, storage_provider, original_name, mime_type, reference_name, reference_mime, ...m }) => ({
      ...m,
      attachment: file_id && storage_key
        ? await createFileDeliveryUrl({ id: file_id, storage_key, storage_provider, original_name: reference_name || original_name, mime_type: reference_mime || mime_type }, req.user.id, storage)
        : null,
      attachment_name: reference_name || original_name || null,
    }))));
  }));

  r.post('/messages/:uid', limit({ max: 300, key: byUser }), upload.single('file'), wrap(async (req, res) => {
    const other = v.uuid(req.params.uid, 'user id');
    if (other === req.user.id) bad('You cannot message yourself');
    const body = v.str(req.body.body ?? '', { name: 'Message', max: 4000 });
    const hasAttachment = !!req.file || !!req.body.file_id;
    if (!body && !hasAttachment) bad('Empty message');
    // Shared PDF / text note: 'book' and 'paper' must be a PDF, 'note' is a PDF or plain text. Anything else is a normal message.
    const shareKind = req.body.share_kind ? v.oneOf(req.body.share_kind, ['book', 'note', 'paper'], 'share_kind') : null;
    if (shareKind) {
      if (req.file && inspectUpload(req.file).mime !== 'application/pdf') bad('Books, notes and research papers must be shared as a PDF');
      if (shareKind !== 'note' && !hasAttachment) bad('Attach a PDF to share a book or a research paper');
      if (shareKind === 'note' && !hasAttachment && !body) bad('Write the text you want to share as a note');
    }
    if (!(await one(`select 1 from users where id = $1 and status = 'active'`, [other]))) notFound('User');
    if (await isBlocked({ one }, req.user.id, other)) bad('Not allowed', 403);

    const db = { one, query };
    let fileRow = null;
    if (req.body.file_id) {
      const fileId = v.id(req.body.file_id, 'file id');
      fileRow = await one(
        `select * from files f
         where f.id=$1 and f.status='ready' and f.deleted_at is null
           and (f.owner_id=$2 or exists (
             select 1 from public.file_references r where r.file_id=f.id and r.user_id=$2
           ))`,
        [fileId, req.user.id],
      );
      if (!fileRow) notFound('Ready file');
    } else {
      fileRow = req.file ? await saveUpload({ db, storage, userId: req.user.id, file: req.file, idempotencyKey: req.headers['idempotency-key'] }) : null;
    }
    if (shareKind && fileRow) {
      const expectedCategory = shareKind === 'book' ? 'textbook' : shareKind === 'paper' ? 'paper' : 'lecture_notes';
      if (!['legacy', expectedCategory].includes(fileRow.file_category)) {
        bad('File category does not match the selected share type', 409);
      }
      if (shareKind !== 'note' && fileRow.mime_type !== 'application/pdf') {
        bad('Books and research papers must be shared as a PDF');
      }
      if (shareKind === 'note' && !['application/pdf', 'text/plain', 'text/markdown'].includes(fileRow.mime_type)) {
        bad('Notes must be shared as a PDF or text file');
      }
    }
    try {
      const msg = await tx(async t => {
        const { conv, isRequest, accepted } = await openConversation(t, req.user.id, other);
        if (isRequest && body.length > REQUEST_MAX_CHARS) bad(`Keep your message request under ${REQUEST_MAX_CHARS} characters`);
        const m = await t.one(
          `insert into messages(conversation_id, sender_id, body, file_id, share_kind) values ($1,$2,$3,$4,$5)
           returning id, sender_id, body, share_kind, created_at`, [conv.id, req.user.id, body || null, fileRow?.id ?? null, shareKind]);
        if (fileRow?.id) {
          await t.query(
            `insert into public.file_references(file_id,user_id,reference_kind,source_id)
             values ($1,$2,'dm',$3),($1,$4,'dm',$3)
             on conflict do nothing`,
            [fileRow.id, req.user.id, m.id.toString(), other],
          );
        }
        await t.query(
          `update conversations set last_message_at = $2, ${conv.user_low_id === req.user.id ? 'last_read_low_at' : 'last_read_high_at'} = $2 where id = $1`,
          [conv.id, m.created_at]);
        if (isRequest) await notify(t, { userId: other, actorId: req.user.id, type: 'new_message', message: `${req.user.username} sent you a message request`, messageId: m.id });
        else if (accepted) await notify(t, { userId: other, actorId: req.user.id, type: 'new_message', message: `${req.user.username} accepted your message request and replied`, messageId: m.id });
        else await notifyNewMessage(t, { userId: other, actorId: req.user.id, messageId: m.id, username: req.user.username });
        return { ...m, status: conv.status };
      });
      const fileReady = fileRow?.status === 'ready';
      res.status(201).json({
        ...msg,
        attachment: fileReady ? await createFileDeliveryUrl(fileRow, req.user.id, storage) : null,
        attachment_name: fileReady ? fileRow.original_name : null,
      });
    } catch (err) { await discardFile({ db, storage, fileRow, userId: req.user.id }); throw err; }
  }));

  // ---- Share one of MY OWN notes in a chat (a text note is sent as text, an uploaded PDF note as the PDF itself).
  r.post('/messages/:uid/share-note', limit({ max: 60, key: byUser }), wrap(async (req, res) => {
    const other = v.uuid(req.params.uid, 'user id');
    if (other === req.user.id) bad('You cannot message yourself');
    const noteId = v.id(req.body.note_id);
    const caption = v.str(req.body.body ?? '', { name: 'Message', max: REQUEST_MAX_CHARS });
    if (!(await one(`select 1 from users where id = $1 and status = 'active'`, [other]))) notFound('User');
    if (await isBlocked({ one }, req.user.id, other)) bad('Not allowed', 403);

    const note = await one(
      `select n.id, n.title, n.content, n.file_id, f.mime_type
         from notes n
         join note_collections c on c.id = n.collection_id
         left join files f on f.id = n.file_id and f.deleted_at is null
        where n.id = $1 and c.user_id = $2`, [noteId, req.user.id]);
    if (!note) notFound('Note');

    let body: string | null = null, fileId: number | null = null, shareKind: string | null = 'note';
    if (note.file_id && note.mime_type) {           // an uploaded note: share the file itself
      fileId = note.file_id;
      body = caption || null;
      if (note.mime_type !== 'application/pdf') shareKind = null; // images / other files are sent as a normal attachment
    } else {                                        // a written note: share its text
      let text = '';
      try { text = htmlToText(decrypt(note.content, req.user.id)); } catch { text = ''; }
      if (!text) bad('This note is empty, so there is nothing to share');
      const title = String(note.title || '').trim();
      const full = (title ? title + '\n\n' : '') + text;
      body = full.length > NOTE_TEXT_MAX_CHARS ? full.slice(0, NOTE_TEXT_MAX_CHARS) + '\n\n… (shortened)' : full;
    }

    const msg = await tx(async t => {
      const { conv, isRequest, accepted } = await openConversation(t, req.user.id, other);
      const m = await t.one(
        `insert into messages(conversation_id, sender_id, body, file_id, share_kind) values ($1,$2,$3,$4,$5)
         returning id, sender_id, body, share_kind, created_at`, [conv.id, req.user.id, body, fileId, shareKind]);
      if (fileId) {
        await t.query(
          `insert into public.file_references(file_id,user_id,reference_kind,source_id)
           values ($1,$2,'dm',$3),($1,$4,'dm',$3)
           on conflict do nothing`,
          [fileId, req.user.id, m.id.toString(), other],
        );
      }
      await t.query(
        `update conversations set last_message_at = $2, ${conv.user_low_id === req.user.id ? 'last_read_low_at' : 'last_read_high_at'} = $2 where id = $1`,
        [conv.id, m.created_at]);
      if (isRequest) await notify(t, { userId: other, actorId: req.user.id, type: 'new_message', message: `${req.user.username} sent you a message request`, messageId: m.id });
      else if (accepted) await notify(t, { userId: other, actorId: req.user.id, type: 'new_message', message: `${req.user.username} accepted your message request and replied`, messageId: m.id });
      else await notifyNewMessage(t, { userId: other, actorId: req.user.id, messageId: m.id, username: req.user.username });
      return { ...m, status: conv.status };
    });
    res.status(201).json(msg);
  }));

  // ---- Save a shared PDF / text note I RECEIVED into my own library.
  //   share_kind 'book'  -> Books   (My Books)
  //   share_kind 'note'  -> Notes   (My Notes, a PDF file or a text note)
  //   share_kind 'paper' -> never saved: research papers are read-only.
  r.post('/messages/:id/save', limit({ max: 60, key: byUser }), wrap(async (req, res) => {
    const id = v.id(req.params.id);
    const m = await one(
      `select m.id, m.body, m.file_id, m.share_kind, f.original_name
         from messages m
         join conversations c on c.id = m.conversation_id
         left join files f on f.id = m.file_id and f.deleted_at is null
        where m.id = $1 and not m.is_removed and $2 in (c.user_low_id, c.user_high_id) and m.sender_id <> $2`, [id, req.user.id]);
    if (!m) notFound('Message');
    if (!m.share_kind) bad('This message cannot be saved');
    if (m.share_kind === 'paper') bad('Research papers are read-only. You can read this paper here, but it cannot be saved or changed.', 403);
    if (m.file_id && !m.original_name) bad('The file is no longer available', 410);
    const baseName = m.original_name ? String(m.original_name).replace(/\.pdf$/i, '') : '';

    if (m.share_kind === 'book') {
      if (!m.file_id) bad('There is no file to save');
      const title = v.str(req.body.title || baseName, { name: 'Title', min: 1, max: 300 }).replace(/\s+/g, ' ');
      const author = v.str(req.body.author ?? '', { name: 'Author', max: 300 }).replace(/\s+/g, ' ');
      const resourceId = await tx(async t => {
        const rid = (await t.one(
          `insert into resources(type, title, author) values ('book', $1, $2)
           on conflict (type, lower(title), lower(coalesce(author,''))) do update set title = resources.title
           returning id`, [title, author || null])).id;
        await t.query(
          `insert into user_resources(user_id, resource_id, file_id) values ($1,$2,$3)
           on conflict (user_id, resource_id) do update set file_id = coalesce(user_resources.file_id, excluded.file_id)`,
          [req.user.id, rid, m.file_id]);
        await t.query(
          `insert into public.file_references(file_id,user_id,reference_kind,source_id,display_name,mime_type)
           values($1,$2,'library',$3,$4,'application/pdf') on conflict do nothing`,
          [m.file_id, req.user.id, rid.toString(), m.original_name],
        );
        return rid;
      });
      return res.json({ ok: true, kind: 'book', id: resourceId, title });
    }

    // share_kind === 'note'
    if (!m.file_id && !m.body) bad('There is nothing to save');
    const collection = v.str(req.body.collection || 'Shared Notes', { name: 'Collection', min: 1, max: 30 }).replace(/\s+/g, ' ');
    const title = v.str(req.body.title || baseName, { name: 'Title', max: 150 });
    if (m.file_id && await one(
      `select 1 from notes n join note_collections c on c.id = n.collection_id where c.user_id = $1 and n.file_id = $2`, [req.user.id, m.file_id])) {
      bad('This note is already saved in your Notes', 409);
    }
    const note = await tx(async t => {
      const col = await t.one(
        `insert into note_collections(user_id, course_code) values ($1,$2)
         on conflict (user_id, course_code) do update set course_code = excluded.course_code returning id`, [req.user.id, collection]);
      await t.query('select pg_advisory_xact_lock($1)', [col.id]);
      const { n } = await t.one('select coalesce(max(lecture_no), 0) + 1 as n from notes where collection_id = $1', [col.id]);
      const saved = await t.one(
        `insert into notes(collection_id, file_id, title, lecture_no, paper, paper_color, content)
         values ($1,$2,$3,$4,'plain'::paper_type,'#FFFFFF',$5) returning id, title`,
        [col.id, m.file_id, title || `Lecture_${n}`, n, m.file_id ? null : encrypt(textToHtml(m.body), req.user.id)]);
      if (m.file_id) {
        await t.query(
          `insert into public.file_references(file_id,user_id,reference_kind,source_id,display_name,mime_type)
           select $1,$2,'note',$3,$4,f.mime_type
           from public.files f where f.id=$1
           on conflict do nothing`,
          [m.file_id, req.user.id, saved.id.toString(), m.original_name || title],
        );
      }
      return saved;
    });
    res.json({ ok: true, kind: 'note', id: note.id, title: note.title, collection });
  }));

  // ---- Blocking (FR-36, FR-54)
  r.get('/blocks', wrap(async (req, res) => {
    res.json(await rows(
      `select u.id, u.username, u.full_name, p.status_text as status, t.name as tier
         from blocks k
         join users u on u.id = k.blocked_id
         join user_profiles p on p.user_id = u.id
         join membership_tiers t on t.id = p.tier_id
        where k.blocker_id = $1 order by u.username`, [req.user.id]));
  }));
  r.post('/blocks/:uid', wrap(async (req, res) => {
    const target = v.uuid(req.params.uid, 'user id');
    if (target === req.user.id) bad('You cannot block yourself');
    if (!(await one('select 1 from users where id = $1', [target]))) notFound('User');
    await query('insert into blocks(blocker_id, blocked_id) values ($1,$2) on conflict do nothing', [req.user.id, target]);
    res.json({ ok: true });
  }));
  r.delete('/blocks/:uid', wrap(async (req, res) => {
    await query('delete from blocks where blocker_id = $1 and blocked_id = $2', [req.user.id, v.uuid(req.params.uid, 'user id')]);
    res.json({ ok: true });
  }));

  // My Connections (FR-53)
  r.get('/connections', wrap(async (req, res) => {
    res.json(await rows(
      `select u.id, u.username, u.full_name, p.status_text as status, t.name as tier
         from v_connections c
         join users u on u.id = c.peer_id
         join user_profiles p on p.user_id = u.id
         join membership_tiers t on t.id = p.tier_id
        where c.user_id = $1 order by u.username`, [req.user.id]));
  }));

  return r;
}