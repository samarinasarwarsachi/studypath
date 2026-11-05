import { Router } from 'express';
import { one, rows, query, tx } from '../db.js';
import { wrap, bad, notFound } from '../middleware/errors.js';
import { upload, saveUpload, discardFile } from '../services/files.js';
import { notifyNewMessage } from '../services/notify.js';
import { limit, byUser } from '../middleware/limits.js';
import * as v from '../middleware/validate.js';
import type { AppDependencies } from '../types/app.js';

const isBlocked = (db, a, b) => db.one(
  'select 1 from blocks where (blocker_id = $1 and blocked_id = $2) or (blocker_id = $2 and blocked_id = $1)', [a, b]);

/** 1-to-1 messaging, user search, blocking (FR-32..36, UC-10). */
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

  // Inbox: one row per conversation, newest first, with unread flag (FR-33).
  r.get('/inbox', wrap(async (req, res) => {
    res.json(await rows(
      `select pr.partner_id, u.username, m.body, (m.file_id is not null) as attachment, m.created_at,
              (m.sender_id <> $1 and m.created_at > coalesce(
                 case when c.user_low_id = $1 then c.last_read_low_at else c.last_read_high_at end, '-infinity')) as unread
         from conversations c
         cross join lateral (select case when c.user_low_id = $1 then c.user_high_id else c.user_low_id end as partner_id) pr
         join users u on u.id = pr.partner_id
         join lateral (select * from messages mm where mm.conversation_id = c.id and not mm.is_removed
                        order by mm.created_at desc, mm.id desc limit 1) m on true
        where $1 in (c.user_low_id, c.user_high_id)
        order by m.created_at desc limit 100`, [req.user.id]));
  }));

  // Messages with one person; attachments become short-lived signed URLs; marks the chat as read (FR-34).
  r.get('/messages/:uid', wrap(async (req, res) => {
    const other = v.uuid(req.params.uid, 'user id');
    const conv = await one(
      `select id, user_low_id from conversations
        where user_low_id = least($1::uuid,$2::uuid) and user_high_id = greatest($1::uuid,$2::uuid)`, [req.user.id, other]);
    if (!conv) return res.json([]);
    const list = (await rows(
      `select * from (
         select m.id, m.sender_id, m.body, m.created_at, f.storage_key, f.original_name
           from messages m left join files f on f.id = m.file_id
          where m.conversation_id = $1 and not m.is_removed
          order by m.created_at desc, m.id desc limit 200) x
        order by created_at, id`, [conv.id]));
    const urls = await storage.signedUrls(list.filter(m => m.storage_key).map(m => m.storage_key));
    await query(
      `update conversations set ${conv.user_low_id === req.user.id ? 'last_read_low_at' : 'last_read_high_at'} = now() where id = $1`, [conv.id]);
    res.json(list.map(({ storage_key, original_name, ...m }) => ({
      ...m, attachment: storage_key ? (urls.get(storage_key) ?? null) : null, attachment_name: original_name ?? null,
    })));
  }));

  r.post('/messages/:uid', limit({ max: 300, key: byUser }), upload.single('file'), wrap(async (req, res) => {
    const other = v.uuid(req.params.uid, 'user id');
    if (other === req.user.id) bad('You cannot message yourself');
    const body = v.str(req.body.body ?? '', { name: 'Message', max: 4000 });
    if (!body && !req.file) bad('Empty message');
    if (!(await one(`select 1 from users where id = $1 and status = 'active'`, [other]))) notFound('User');
    if (await isBlocked({ one }, req.user.id, other)) bad('Not allowed', 403);

    const db = { one, query };
    const fileRow = req.file ? await saveUpload({ db, storage, userId: req.user.id, file: req.file }) : null;
    try {
      const msg = await tx(async t => {
        const conv = await t.one(
          `insert into conversations(user_low_id, user_high_id)
           values (least($1::uuid,$2::uuid), greatest($1::uuid,$2::uuid))
           on conflict (user_low_id, user_high_id) do update set user_low_id = excluded.user_low_id
           returning id, user_low_id`, [req.user.id, other]);
        const m = await t.one(
          `insert into messages(conversation_id, sender_id, body, file_id) values ($1,$2,$3,$4)
           returning id, sender_id, body, created_at`, [conv.id, req.user.id, body || null, fileRow?.id ?? null]);
        await t.query(
          `update conversations set last_message_at = $2, ${conv.user_low_id === req.user.id ? 'last_read_low_at' : 'last_read_high_at'} = $2 where id = $1`,
          [conv.id, m.created_at]);
        await notifyNewMessage(t, { userId: other, actorId: req.user.id, messageId: m.id, username: req.user.username });
        return m;
      });
      res.status(201).json({ ...msg, attachment: fileRow ? await storage.signedUrl(fileRow.storage_key) : null, attachment_name: fileRow?.original_name ?? null });
    } catch (err) { await discardFile({ db, storage, fileRow }); throw err; }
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
