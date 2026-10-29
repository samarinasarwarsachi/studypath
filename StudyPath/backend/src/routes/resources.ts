import { Router } from 'express';
import { one, rows, query, tx } from '../db.js';
import { wrap, bad, notFound, HttpError } from '../middleware/errors.js';
import { upload, saveUpload, discardFile } from '../services/files.js';
import { notify } from '../services/notify.js';
import { scoreRequest } from '../services/membership.js';
import { limit, byUser } from '../middleware/limits.js';
import * as v from '../middleware/validate.js';
import type { AppDependencies } from '../types/app.js';

/** Books, research papers, and the request -> accept -> send -> save -> rate workflow (UC-07..09). */
export default function resourceRoutes({ storage }: Pick<AppDependencies, 'storage'>) {
  const r = Router();
  const kindOf = q => v.oneOf(q, ['book', 'paper'], 'kind');

  // ---- My Books / My Research Papers (FR-23, FR-24)
  r.get('/items', wrap(async (req, res) => {
    res.json(await rows(
      `select r.id, r.type as kind, r.title, coalesce(r.author,'') as author, f.name as field,
              r.publication_name, (ur.file_id is not null) as has_file, ur.added_at
         from user_resources ur
         join resources r on r.id = ur.resource_id
         left join research_fields f on f.id = r.field_id
        where ur.user_id = $1 and r.type = $2
        order by f.name nulls last, r.title`, [req.user.id, kindOf(req.query.kind)]));
  }));

  r.post('/items', wrap(async (req, res) => {
    const kind = kindOf(req.body.kind);
    const title = v.str(req.body.title, { name: 'Title', min: 1, max: 300 });
    const author = v.str(req.body.author ?? '', { name: 'Author', max: 200 });
    const field = kind === 'paper' ? v.str(req.body.field ?? '', { name: 'Field', max: 80 }) : '';
    const publication = kind === 'paper' ? v.str(req.body.publication_name ?? '', { name: 'Publication', max: 200 }) : '';

    const item = await tx(async t => {
      let fieldId = null;
      if (field) {
        fieldId = (await t.one('select id from research_fields where lower(name) = lower($1)', [field]))?.id
          ?? (await t.one('insert into research_fields(name) values ($1) on conflict (name) do update set name = excluded.name returning id', [field])).id;
      }
      // One shared catalogue row per (type, title, author); the unique expression index makes this race-safe.
      const res = await t.one(
        `insert into resources(type, title, author, field_id, publication_name)
         values ($1,$2,$3,$4,$5)
         on conflict (type, lower(title), lower(coalesce(author,'')))
         do update set field_id = coalesce(resources.field_id, excluded.field_id),
                       publication_name = coalesce(resources.publication_name, excluded.publication_name)
         returning id`, [kind, title, author || null, fieldId, publication || null]);
      await t.query('insert into user_resources(user_id, resource_id) values ($1,$2) on conflict do nothing', [req.user.id, res.id]);
      return { id: res.id, kind, title, author, field: field || null };
    });
    res.status(201).json(item);
  }));

  r.delete('/items/:id', wrap(async (req, res) => {
    await query('delete from user_resources where user_id = $1 and resource_id = $2', [req.user.id, v.id(req.params.id)]);
    res.json({ ok: true });
  }));

  // ---- Who can share it? Only members with sharing ON, holding the item, not blocked either way (FR-25/26)
  r.get('/items/search', wrap(async (req, res) => {
    const kind = kindOf(req.query.kind);
    const q = v.str(req.query.q ?? '', { name: 'q', max: 100 });
    if (q.length < 2) return res.json([]);
    res.json(await rows(
      `select r.id as resource_id, s.owner_id, r.title, coalesce(r.author,'') as author, s.username, s.tier
         from resources r
         join v_sharers s on s.resource_id = r.id
        where r.type = $1 and s.owner_id <> $2
          and (r.title ilike $3 or r.author ilike $3 or r.publication_name ilike $3
               or exists (select 1 from research_fields f where f.id = r.field_id and f.name ilike $3))
          and not exists (select 1 from blocks b
                           where (b.blocker_id = s.owner_id and b.blocked_id = $2)
                              or (b.blocker_id = $2 and b.blocked_id = s.owner_id))
        order by r.title, s.username
        limit 50`, [kind, req.user.id, v.like(q)]));
  }));

  // ---- Send a request (FR-27)
  r.post('/requests', limit({ max: 60, key: byUser }), wrap(async (req, res) => {
    const resourceId = v.id(req.body.resource_id, 'resource_id');
    const ownerId = v.uuid(req.body.owner_id, 'owner_id');
    if (ownerId === req.user.id) bad('You cannot request your own item');

    const out = await tx(async t => {
      const holder = await t.one(
        `select s.username, r.title, r.type
           from v_sharers s join resources r on r.id = s.resource_id
          where s.resource_id = $1 and s.owner_id = $2
            and not exists (select 1 from blocks b
                             where (b.blocker_id = $2 and b.blocked_id = $3) or (b.blocker_id = $3 and b.blocked_id = $2))`,
        [resourceId, ownerId, req.user.id]);
      if (!holder) bad('Member is no longer available', 409);
      let reqRow;
      try {
        reqRow = await t.one('insert into resource_requests(requester_id, owner_id, resource_id) values ($1,$2,$3) returning id, status, created_at',
          [req.user.id, ownerId, resourceId]);
      } catch (err) { if (err.code === '23505') bad('You already have an open request for this item', 409); throw err; }
      await notify(t, { userId: ownerId, actorId: req.user.id, type: 'resource_request', requestId: reqRow.id,
        message: `${req.user.username} has sent you a ${holder.type === 'book' ? 'book' : 'research paper'} request!` });
      return reqRow;
    });
    res.status(201).json(out);
  }));

  // ---- To Me / From Me tabs (FR-28)
  r.get('/requests', wrap(async (req, res) => {
    const to = req.query.dir === 'to';
    res.json(await rows(
      `select rr.id, rr.status, rr.created_at, rr.responded_at, rr.sent_at, rr.rating,
              r.title, r.type as kind, u.id as peer_id, u.username
         from resource_requests rr
         join resources r on r.id = rr.resource_id
         join users u on u.id = ${to ? 'rr.requester_id' : 'rr.owner_id'}
        where ${to ? 'rr.owner_id' : 'rr.requester_id'} = $1
        order by rr.created_at desc limit 100`, [req.user.id]));
  }));

  // accept / reject (owner) or cancel (requester) - only while pending; one atomic UPDATE decides the race.
  r.patch('/requests/:id', wrap(async (req, res) => {
    const id = v.id(req.params.id);
    const action = v.oneOf(req.body.action, ['accept', 'reject', 'cancel'], 'action');
    const spec = {
      accept: { status: 'accepted', who: 'owner_id', notice: ['request_accepted', 'Your request was accepted!'], to: 'requester_id' },
      reject: { status: 'rejected', who: 'owner_id', notice: ['request_rejected', 'Your request was rejected.'], to: 'requester_id' },
      cancel: { status: 'cancelled', who: 'requester_id', notice: null, to: null },
    }[action];

    await tx(async t => {
      const row = await t.one(
        `update resource_requests
            set status = $3::request_status, responded_at = case when $4 then now() else responded_at end
          where id = $1 and ${spec.who} = $2 and status = 'pending'
          returning requester_id, owner_id`, [id, req.user.id, spec.status, action !== 'cancel']);
      if (!row) {
        const exists = await t.one('select status, requester_id, owner_id from resource_requests where id = $1', [id]);
        if (!exists || ![exists.requester_id, exists.owner_id].includes(req.user.id)) notFound('Request');
        if (exists.status !== 'pending') bad('Request is not pending', 409);
        throw new HttpError(403, 'Forbidden');
      }
      if (spec.notice) await notify(t, { userId: row[spec.to], actorId: req.user.id, type: spec.notice[0], message: spec.notice[1], requestId: id });
    });
    res.json({ ok: true });
  }));

  // ---- Owner sends the file in chat (FR-29, UC-08). File is uploaded now, or the owner's stored copy is reused.
  r.post('/requests/:id/send', limit({ max: 60, key: byUser }), upload.single('file'), wrap(async (req, res) => {
    const id = v.id(req.params.id);
    const db = { one, query };
    let fileRow = null, fileIsNew = false;
    try {
      if (req.file) { fileRow = await saveUpload({ db, storage, userId: req.user.id, file: req.file }); fileIsNew = true; }

      await tx(async t => {
        const rr = await t.one(
          `select rr.*, r.title from resource_requests rr join resources r on r.id = rr.resource_id
            where rr.id = $1 and rr.owner_id = $2 for update of rr`, [id, req.user.id]);
        if (!rr) notFound('Request');
        if (rr.status !== 'accepted') bad('Request is not accepted yet', 409);
        if (await t.one(`select 1 from blocks where (blocker_id = $1 and blocked_id = $2) or (blocker_id = $2 and blocked_id = $1)`, [rr.requester_id, rr.owner_id]))
          bad('Not allowed', 403);

        if (!fileRow) {
          fileRow = await t.one(
            `select f.id, f.storage_key from user_resources ur join files f on f.id = ur.file_id and f.deleted_at is null
              where ur.user_id = $1 and ur.resource_id = $2`, [req.user.id, rr.resource_id]);
          if (!fileRow) bad('A valid file is required');
        }

        const conv = await t.one(
          `insert into conversations(user_low_id, user_high_id)
           values (least($1::uuid,$2::uuid), greatest($1::uuid,$2::uuid))
           on conflict (user_low_id, user_high_id) do update set user_low_id = excluded.user_low_id returning id`,
          [rr.owner_id, rr.requester_id]);
        const msg = await t.one(
          `insert into messages(conversation_id, sender_id, body, file_id) values ($1,$2,$3,$4) returning id`,
          [conv.id, rr.owner_id, `Here is the file you requested: ${rr.title}`, fileRow.id]);
        await t.query('update conversations set last_message_at = now() where id = $1', [conv.id]);
        await t.query(`update resource_requests set status = 'sent', sent_at = now(), delivered_message_id = $2 where id = $1`, [id, msg.id]);
        await notify(t, { userId: rr.requester_id, actorId: rr.owner_id, type: 'resource_received', requestId: id, messageId: msg.id,
          message: `${req.user.username} sent you a resource file!` });
      });
    } catch (err) {
      if (fileIsNew) await discardFile({ db, storage, fileRow });
      throw err;
    }
    res.json({ ok: true });
  }));

  // ---- Requester saves the received file into their own collection (FR-30, UC-09)
  r.post('/requests/:id/save', wrap(async (req, res) => {
    const id = v.id(req.params.id);
    const row = await one(
      `insert into user_resources(user_id, resource_id, file_id, source_request_id)
       select rr.requester_id, rr.resource_id, m.file_id, rr.id
         from resource_requests rr join messages m on m.id = rr.delivered_message_id
        where rr.id = $1 and rr.requester_id = $2 and rr.status in ('sent','fulfilled') and m.file_id is not null
       on conflict (user_id, resource_id) do update set file_id = excluded.file_id, source_request_id = excluded.source_request_id
       returning resource_id`, [id, req.user.id]);
    if (!row) bad('Nothing to save yet', 409);
    res.json({ ok: true });
  }));

  // ---- Right / wrong rating -> accuracy + speed ledger -> rank (FR-31, FR-37..39)
  r.post('/requests/:id/rate', wrap(async (req, res) => {
    const id = v.id(req.params.id);
    if (typeof req.body.right !== 'boolean') bad('right must be true or false');
    const accuracy = req.body.right ? 'right' : 'wrong';

    const result = await tx(async t => {
      const rr = await t.one(
        `select id, owner_id, status, rating,
                greatest(0, extract(epoch from (sent_at - responded_at)))::int as response_seconds
           from resource_requests where id = $1 and requester_id = $2 for update`, [id, req.user.id]);
      if (!rr) notFound('Request');
      if (rr.status !== 'sent' || rr.rating) bad('This request cannot be rated', 409);

      const s = scoreRequest(accuracy, rr.response_seconds);
      await t.query(`update resource_requests set rating = $2::rating_value, rated_at = now(), status = 'fulfilled' where id = $1`, [id, accuracy]);
      // The trg_apply_membership trigger adds the points to the owner's profile and recomputes the tier.
      await t.query(
        `insert into membership_events(owner_id, request_id, accuracy, response_seconds, accuracy_points, speed_bonus, points_delta)
         values ($1,$2,$3::rating_value,$4,$5,$6,$7)`,
        [rr.owner_id, id, accuracy, rr.response_seconds, s.accuracyPoints, s.speedBonus, s.pointsDelta]);
      return { ok: true, points_delta: s.pointsDelta };
    });
    res.json(result);
  }));

  return r;
}
