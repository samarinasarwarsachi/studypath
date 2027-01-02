import { Router } from 'express';
import crypto from 'node:crypto';
import { one, rows, query, tx } from '../db.js';
import { wrap, bad, notFound } from '../middleware/errors.js';
import { upload, saveUpload, discardFile, inspectUpload, withOwnName } from '../services/files.js';
import { notify, notifyNewMessage } from '../services/notify.js';
import { decrypt, encrypt } from '../services/crypto.js';
import { createFileDeliveryUrl } from '../services/storage-delivery.js';
import { limit, byUser } from '../middleware/limits.js';
import { ratingJson } from '../services/sharer-rating.js';
import * as v from '../middleware/validate.js';
import type { AppDependencies } from '../types/app.js';

const CHAT_THEME_IDS = [
  'default',
  'lucky_pink',
  'glow_pup',
  'ocean',
  'odyssey',
  'pixel_dreamscape',
  'sunset',
  'forest',
  'lavender',
  'sky_garden',
  'mono',
];

const computeSafetyNumbers = (convId: number | string, lowId: string, highId: string): string[] => {
  const digest = crypto
    .createHash('sha256')
    .update(`studypath-e2ee:${convId}:${lowId}:${highId}`)
    .digest();
  const blocks: string[] = [];
  for (let i = 0; i < 12; i += 2) {
    const n = ((digest[i] << 8) | digest[i + 1]) % 100000;
    blocks.push(String(n).padStart(5, '0'));
  }
  return blocks;
};

const isMutedNow = (until?: string | Date | null): boolean =>
  !!until && new Date(until).getTime() > Date.now();

const formatConversationSettings = (conv: any, meId: string, myName: string, otherName: string) => {
  const isLow = conv.user_low_id === meId;
  const mutedUntil = isLow ? conv.muted_until_low : conv.muted_until_high;
  return {
    theme_id: 'default',
    quick_emoji: conv.quick_emoji || null,
    nickname_me: (isLow ? conv.nickname_low : conv.nickname_high) || null,
    nickname_other: (isLow ? conv.nickname_high : conv.nickname_low) || null,
    my_name: myName,
    other_name: otherName,
    muted_until: mutedUntil || null,
    is_muted: isMutedNow(mutedUntil),
    allow_sharing: conv.allow_sharing !== false,
    disappearing_seconds: conv.disappearing_seconds || null,
    read_receipts: (isLow ? conv.read_receipts_low : conv.read_receipts_high) !== false,
    is_restricted: !!(isLow ? conv.restricted_low : conv.restricted_high),
    e2ee_verified_at: (isLow ? conv.e2ee_verified_low_at : conv.e2ee_verified_high_at) || null,
    safety_numbers: computeSafetyNumbers(conv.id, conv.user_low_id, conv.user_high_id),
  };
};

const shouldNotifyRecipient = (conv: any, recipientId: string): boolean => {
  const isLow = conv.user_low_id === recipientId;
  const mutedUntil = isLow ? conv.muted_until_low : conv.muted_until_high;
  const restricted = isLow ? conv.restricted_low : conv.restricted_high;
  return !isMutedNow(mutedUntil) && !restricted;
};

const expiresAtFor = (conv: any): Date | null => {
  const secs = Number(conv.disappearing_seconds || 0);
  if (secs > 0) return new Date(Date.now() + secs * 1000);
  return null;
};

const isBlocked = (db, a, b) => db.one(
  'select 1 from blocks where (blocker_id = $1 and blocked_id = $2) or (blocker_id = $2 and blocked_id = $1)', [a, b]);

const AVATAR_SELECT = `
  af.id as avatar_file_id, af.storage_key as avatar_storage_key,
  af.storage_provider as avatar_storage_provider, af.original_name as avatar_original_name,
  af.mime_type as avatar_mime_type`;

const AVATAR_URL_CACHE_MS = 5 * 60 * 1000;
const avatarUrlCache = new Map<string, { url: string | null; expiresAt: number }>();

async function attachAvatars<T extends Record<string, any>>(
  list: T[],
  viewerId: string,
  storage?: AppDependencies['storage'],
) {
  const now = Date.now();
  const inFlight = new Map<string, Promise<string | null>>();
  const resolveUrl = (row: T): Promise<string | null> => {
    if (!storage || !row.avatar_storage_key || !row.avatar_file_id) {
      return Promise.resolve(null);
    }
    const key = `${row.avatar_file_id}:${viewerId}:${row.avatar_storage_key}`;
    const cached = avatarUrlCache.get(key);
    if (cached && cached.expiresAt > now) {
      return Promise.resolve(cached.url);
    }
    let p = inFlight.get(key);
    if (!p) {
      p = createFileDeliveryUrl(
        {
          id: row.avatar_file_id,
          storage_key: row.avatar_storage_key,
          storage_provider: row.avatar_storage_provider,
          original_name: row.avatar_original_name,
          mime_type: row.avatar_mime_type,
        },
        viewerId,
        storage,
      )
        .then((url) => {
          avatarUrlCache.set(key, { url, expiresAt: Date.now() + AVATAR_URL_CACHE_MS });
          if (avatarUrlCache.size > 1000) {
            for (const [k, v] of avatarUrlCache) {
              if (v.expiresAt <= Date.now()) avatarUrlCache.delete(k);
            }
          }
          return url;
        })
        .catch((err) => {
          console.warn('[messages] avatar url failed:', err?.message || err);
          return null;
        });
      inFlight.set(key, p);
    }
    return p;
  };
  return Promise.all(
    list.map(async (row) => {
      const avatar_url = await resolveUrl(row);
      const {
        avatar_file_id: _id,
        avatar_storage_key: _key,
        avatar_storage_provider: _prov,
        avatar_original_name: _name,
        avatar_mime_type: _mime,
        ...rest
      } = row;
      return { ...rest, avatar_url };
    }),
  );

}

/** A GIF is stored as a normal text message: "::gif::<https link>". Only GIPHY's own image hosts are accepted. */
export const GIF_PREFIX = '::gif::';
const GIF_URL = /^https:\/\/media\d*\.giphy\.com\/[A-Za-z0-9_\-./=%~]+\.(gif|webp)(\?[A-Za-z0-9_=&.%~\-]*)?$/;
const isGifBody = (body: string) => body.startsWith(GIF_PREFIX);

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
  const disconnected = !!(await t.one(
    `select 1 from disconnected_connections
      where user_low_id = least($1::uuid,$2::uuid) and user_high_id = greatest($1::uuid,$2::uuid)`,
    [me, other],
  ));
  const connected = !!(await t.one('select 1 from v_connections where user_id = $1 and peer_id = $2 limit 1', [me, other]));
  let conv = await t.one(
    `select id, user_low_id, user_high_id, status, initiated_by,
            muted_until_low, muted_until_high, restricted_low, restricted_high, disappearing_seconds
       from conversations where ${pair} for update`,
    [me, other],
  );

  if (disconnected) {
    await t.query(
      `delete from disconnected_connections
        where user_low_id = least($1::uuid,$2::uuid) and user_high_id = greatest($1::uuid,$2::uuid)`,
      [me, other],
    );
    if (!conv) {
      conv = await t.one(
        `insert into conversations(user_low_id,user_high_id,status,initiated_by)
         values (least($1::uuid,$2::uuid),greatest($1::uuid,$2::uuid),'pending',$1)
         returning id,user_low_id,user_high_id,status,initiated_by,
                   muted_until_low,muted_until_high,restricted_low,restricted_high,disappearing_seconds`,
        [me, other],
      );
    } else {
      await t.query(`update conversations set status='pending',initiated_by=$2 where id=$1`, [conv.id, me]);
      conv = { ...conv, status: 'pending', initiated_by: me };
    }
    return { conv, isRequest: true, accepted: false };
  }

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
       returning id, user_low_id, user_high_id, status, initiated_by,
                 muted_until_low, muted_until_high, restricted_low, restricted_high, disappearing_seconds`,
      [me, other, connected ? 'accepted' : 'pending'],
    );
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
    const list = await rows(
      `select u.id, u.username, u.full_name, p.status_text as status,
              ${ratingJson('u.id', 'p.rank_reset_at')} as rating,
              ${AVATAR_SELECT}
         from users u
         join user_profiles p on p.user_id = u.id
         left join files af on af.id = p.avatar_file_id and af.deleted_at is null and af.status = 'ready'
        where u.status = 'active' and u.id <> $1
          and (
            u.username ilike $2
            or coalesce(u.full_name, '') ilike $2
            or u.email = $3
          )
          and not exists (
            select 1 from blocks b
             where (b.blocker_id = $1 and b.blocked_id = u.id)
                or (b.blocker_id = u.id and b.blocked_id = $1)
          )
        order by u.username limit 20`,
      [req.user.id, v.like(q), q.toLowerCase()],
    );
    res.json(await attachAvatars(list, req.user.id, storage));
  }));

  // Search ONLY connected members (accepted DM conversations or accepted/completed resource requests) for the DM sidebar.
  // Kept separate from /users/search and /items/search so the Home page search continues working unchanged.
  r.get('/connections/search', wrap(async (req, res) => {
    const q = v.str(req.query.q ?? '', { name: 'q', max: 100 });
    if (!q) return res.json([]);
    const list = await rows(
      `with connected_peers as (
         select c.peer_id as id, false as has_chat
           from v_connections c
          where c.user_id = $1
            and not exists (
              select 1 from disconnected_connections d
               where d.user_low_id = least($1::uuid,c.peer_id)
                 and d.user_high_id = greatest($1::uuid,c.peer_id)
            )
         union
         select case when cv.user_low_id = $1 then cv.user_high_id else cv.user_low_id end as id, true as has_chat
           from conversations cv
          where $1 in (cv.user_low_id, cv.user_high_id)
            and cv.status = 'accepted'
            and not exists (
              select 1 from disconnected_connections d
               where d.user_low_id = least($1::uuid,case when cv.user_low_id=$1 then cv.user_high_id else cv.user_low_id end)
                 and d.user_high_id = greatest($1::uuid,case when cv.user_low_id=$1 then cv.user_high_id else cv.user_low_id end)
            )
       ),
       dedup as (
         select id, bool_or(has_chat) as has_chat
           from connected_peers
          where id <> $1
          group by id
       )
       select u.id, u.username, u.full_name, p.status_text as status, t.name as tier,
              ${ratingJson('u.id', 'p.rank_reset_at')} as rating,
              case when cv.user_low_id = $1 then cv.nickname_high else cv.nickname_low end as nickname_other,
              d.has_chat,
              ${AVATAR_SELECT}
         from dedup d
         join users u on u.id = d.id and u.status = 'active'
         join user_profiles p on p.user_id = u.id
         join membership_tiers t on t.id = p.tier_id
         left join files af on af.id = p.avatar_file_id and af.deleted_at is null and af.status = 'ready'
         left join conversations cv
           on cv.user_low_id = least($1::uuid, u.id)
          and cv.user_high_id = greatest($1::uuid, u.id)
        where not exists (
                select 1 from blocks b
                 where (b.blocker_id = $1 and b.blocked_id = u.id)
                    or (b.blocker_id = u.id and b.blocked_id = $1)
              )
          and (
            u.username ilike $2
            or coalesce(u.full_name, '') ilike $2
            or coalesce(case when cv.user_low_id = $1 then cv.nickname_high else cv.nickname_low end, '') ilike $2
          )
        order by
          (case when u.username ilike $3
                  or coalesce(u.full_name, '') ilike $3
                  or coalesce(case when cv.user_low_id = $1 then cv.nickname_high else cv.nickname_low end, '') ilike $3
                then 0 else 1 end),
          u.username
        limit 50`,
      [req.user.id, v.like(q), `${q.replace(/[\\%_]/g, '\\$&')}%`],
    );
    res.json(await attachAvatars(list, req.user.id, storage));
  }));
  r.delete('/connections/:uid', wrap(async (req, res) => {
    const target = v.uuid(req.params.uid, 'user id');
    if (target === req.user.id) bad('You cannot disconnect yourself');
    if (!(await one('select 1 from users where id=$1', [target]))) notFound('User');
    await tx(async t => {
      await t.query(
        `insert into disconnected_connections(user_low_id,user_high_id,disconnected_by)
         values (least($1::uuid,$2::uuid),greatest($1::uuid,$2::uuid),$1)
         on conflict (user_low_id,user_high_id) do update set disconnected_by=$1,disconnected_at=now()`,
        [req.user.id, target],
      );
      await t.query(
        `update resource_requests
          set status='cancelled', rating=null, rated_at=null
         where status in ('accepted','sent','fulfilled')
           and ((requester_id=$1 and owner_id=$2) or (requester_id=$2 and owner_id=$1))`,
        [req.user.id, target],
      );
      await t.query(
        `update conversations set status='declined',initiated_by=$1
          where user_low_id=least($1::uuid,$2::uuid) and user_high_id=greatest($1::uuid,$2::uuid)`,
        [req.user.id, target],
      );
    });
    res.json({ ok: true });
  }));

  r.get('/disconnections', wrap(async (req, res) => {
    const list = await rows(
      `select u.id, u.username, u.full_name, p.status_text as status, t.name as tier,
              ${AVATAR_SELECT}
         from disconnected_connections d
         join users u on u.id = case when d.user_low_id=$1 then d.user_high_id else d.user_low_id end
         join user_profiles p on p.user_id=u.id
         join membership_tiers t on t.id=p.tier_id
         left join files af on af.id=p.avatar_file_id and af.deleted_at is null and af.status='ready'
        where $1 in (d.user_low_id,d.user_high_id)
        order by u.username`,
      [req.user.id],
    );
    res.json(await attachAvatars(list, req.user.id, storage));
  }));

  // Inbox: one row per ACCEPTED conversation, newest first, with unread flag (FR-33).
  // Message requests that are still waiting (or declined) live under /message-requests.
  r.get('/inbox', wrap(async (req, res) => {
    await query(
      `with latest as (
         select c.id, c.user_low_id, c.user_high_id, m.sender_id, m.created_at
           from conversations c
           cross join lateral (
             select sender_id, created_at from messages
              where conversation_id = c.id and not is_removed
              order by created_at desc, id desc limit 1
           ) m
          where $1 in (c.user_low_id, c.user_high_id) and c.status = 'accepted'
            and not exists (
              select 1 from disconnected_connections d
               where d.user_low_id = least($1::uuid,case when c.user_low_id=$1 then c.user_high_id else c.user_low_id end)
                 and d.user_high_id = greatest($1::uuid,case when c.user_low_id=$1 then c.user_high_id else c.user_low_id end)
            )
            and not exists (
              select 1 from blocks b
               where (b.blocker_id = $1 and b.blocked_id = case when c.user_low_id = $1 then c.user_high_id else c.user_low_id end)
                  or (b.blocker_id = case when c.user_low_id = $1 then c.user_high_id else c.user_low_id end and b.blocked_id = $1)
            )
       )
       update conversations c
          set last_delivered_low_at = case when c.user_low_id = $1
                then greatest(coalesce(c.last_delivered_low_at, '-infinity'::timestamptz), latest.created_at)
                else c.last_delivered_low_at end,
              last_delivered_high_at = case when c.user_high_id = $1
                then greatest(coalesce(c.last_delivered_high_at, '-infinity'::timestamptz), latest.created_at)
                else c.last_delivered_high_at end
         from latest
        where c.id = latest.id and latest.sender_id <> $1
          and latest.created_at > coalesce(
            case when c.user_low_id = $1 then c.last_delivered_low_at else c.last_delivered_high_at end,
            '-infinity'
          )`, [req.user.id]);
    const list = await rows(
      `select pr.partner_id, u.username, m.body, (m.file_id is not null) as attachment, m.attachment_mime, m.share_kind, m.created_at,
              (m.sender_id = $1) as mine,
              (m.sender_id <> $1 and m.created_at > coalesce(
                 case when c.user_low_id = $1 then c.last_read_low_at else c.last_read_high_at end, '-infinity')) as unread,
              (coalesce(case when c.user_low_id = $1 then c.muted_until_low else c.muted_until_high end, '-infinity'::timestamptz) > now()) as is_muted,
              coalesce(case when c.user_low_id = $1 then c.restricted_low else c.restricted_high end, false) as is_restricted,
              case when c.user_low_id = $1 then c.nickname_high else c.nickname_low end as nickname_other,
              'default' as theme_id,
              ${AVATAR_SELECT}
         from conversations c
         cross join lateral (select case when c.user_low_id = $1 then c.user_high_id else c.user_low_id end as partner_id) pr
         join users u on u.id = pr.partner_id
         left join user_profiles up on up.user_id = u.id
         left join files af on af.id = up.avatar_file_id and af.deleted_at is null and af.status = 'ready'
         join lateral (select mm.*, ff.mime_type as attachment_mime from messages mm left join files ff on ff.id = mm.file_id
                        where mm.conversation_id = c.id and not mm.is_removed
                          and (mm.expires_at is null or mm.expires_at > now())
                        order by mm.created_at desc, mm.id desc limit 1) m on true
        where $1 in (c.user_low_id, c.user_high_id) and c.status = 'accepted'
          and not exists (select 1 from blocks b where (b.blocker_id = $1 and b.blocked_id = pr.partner_id)
                                                    or (b.blocker_id = pr.partner_id and b.blocked_id = $1))
        order by m.created_at desc, m.id desc limit 100`, [req.user.id]);
    res.json(await attachAvatars(list, req.user.id, storage));
  }));

  // ---- Message requests -------------------------------------------------------------------
  // dir=to   : requests other students sent ME that wait for my answer
  // dir=from : requests I sent that are still waiting, or were declined
  r.get('/message-requests', wrap(async (req, res) => {
    const dir = v.oneOf(req.query.dir ?? 'to', ['to', 'from'], 'dir');
    if (dir === 'to') {
      await query(
        `with first_request as (
           select c.id, c.user_low_id, c.user_high_id, m.sender_id, m.created_at
             from conversations c
             cross join lateral (
               select sender_id, created_at from messages
                where conversation_id = c.id and not is_removed
                order by created_at, id limit 1
             ) m
            where $1 in (c.user_low_id, c.user_high_id)
              and c.status = 'pending' and c.initiated_by <> $1
              and not exists (
                select 1 from blocks b
                 where (b.blocker_id = $1 and b.blocked_id = case when c.user_low_id = $1 then c.user_high_id else c.user_low_id end)
                    or (b.blocker_id = case when c.user_low_id = $1 then c.user_high_id else c.user_low_id end and b.blocked_id = $1)
              )
         )
         update conversations c
            set last_delivered_low_at = case when c.user_low_id = $1
                  then greatest(coalesce(c.last_delivered_low_at, '-infinity'::timestamptz), first_request.created_at)
                  else c.last_delivered_low_at end,
                last_delivered_high_at = case when c.user_high_id = $1
                  then greatest(coalesce(c.last_delivered_high_at, '-infinity'::timestamptz), first_request.created_at)
                  else c.last_delivered_high_at end
           from first_request
          where c.id = first_request.id and first_request.sender_id <> $1
            and first_request.created_at > coalesce(
              case when c.user_low_id = $1 then c.last_delivered_low_at else c.last_delivered_high_at end,
              '-infinity'
            )`, [req.user.id]);
    }
    const list = await rows(
      `select pr.peer_id, u.username, t.name as tier, c.status, c.created_at,
              m.body, (m.file_id is not null) as attachment, m.share_kind, m.created_at as sent_at,
              ${AVATAR_SELECT}
         from conversations c
         cross join lateral (select case when c.user_low_id = $1 then c.user_high_id else c.user_low_id end as peer_id) pr
         join users u on u.id = pr.peer_id
         join user_profiles p on p.user_id = u.id
         join membership_tiers t on t.id = p.tier_id
         left join files af on af.id = p.avatar_file_id and af.deleted_at is null and af.status = 'ready'
         join lateral (select * from messages mm where mm.conversation_id = c.id and not mm.is_removed
                        order by mm.created_at asc, mm.id asc limit 1) m on true
        where $1 in (c.user_low_id, c.user_high_id)
          and ( ($2 = 'to'   and c.initiated_by = pr.peer_id and c.status = 'pending')
             or ($2 = 'from' and c.initiated_by = $1         and c.status in ('pending','declined')) )
          and not exists (select 1 from blocks b where (b.blocker_id = $1 and b.blocked_id = pr.peer_id)
                                                    or (b.blocker_id = pr.peer_id and b.blocked_id = $1))
        order by c.created_at desc limit 100`, [req.user.id, dir]);
    res.json(await attachAvatars(list, req.user.id, storage));
  }));

  // State of my conversation with one person, including Messenger-style chat customization & privacy settings.
  r.get('/conversations/:uid', wrap(async (req, res) => {
    const other = v.uuid(req.params.uid, 'user id');
    const [conv, connectedRow, disconnectedRow, otherUser] = await Promise.all([
      one(
        `select * from conversations
          where user_low_id = least($1::uuid,$2::uuid) and user_high_id = greatest($1::uuid,$2::uuid)`,
        [req.user.id, other],
      ),
      one('select 1 from v_connections where user_id = $1 and peer_id = $2 limit 1', [req.user.id, other]),
      one(
        `select 1 from disconnected_connections
          where user_low_id = least($1::uuid,$2::uuid) and user_high_id = greatest($1::uuid,$2::uuid)`,
        [req.user.id, other],
      ),
      one(
        `select u.username, ${AVATAR_SELECT}
           from users u
           left join user_profiles up on up.user_id = u.id
           left join files af on af.id = up.avatar_file_id and af.deleted_at is null and af.status = 'ready'
          where u.id = $1`,
        [other],
      ),
    ]);
    const connected = !!connectedRow || conv?.status === 'accepted';
    const disconnected = !!disconnectedRow;
    const otherName = otherUser?.username || 'Member';
    const [withAvatar] = otherUser ? await attachAvatars([otherUser], req.user.id, storage) : [{ avatar_url: null }];
    const other_avatar_url = withAvatar?.avatar_url || null;
    if (!conv) {
      return res.json({
        status: connected ? 'accepted' : 'none',
        i_started: false,
        connected,
        disconnected,
        other_avatar_url,
        settings: {
          theme_id: 'default',
          quick_emoji: null,
          nickname_me: null,
          nickname_other: null,
          my_name: req.user.username,
          other_name: otherName,
          muted_until: null,
          is_muted: false,
          allow_sharing: true,
          disappearing_seconds: null,
          read_receipts: true,
          is_restricted: false,
          e2ee_verified_at: null,
          safety_numbers: null,
        },
        pinned_count: 0,
        latest_pinned: null,
      });
    }
    const [pinnedMeta, latestPinned] = await Promise.all([
      one(
        `select count(*)::int as n from messages
          where conversation_id = $1 and pinned_at is not null and not is_removed
            and (expires_at is null or expires_at > now())`,
        [conv.id],
      ),
      one(
        `select m.id, m.sender_id, u.username as sender_name, m.body, m.share_kind,
                coalesce(fr.display_name, f.original_name) as attachment_name,
                m.created_at, m.pinned_at
           from messages m
           join users u on u.id = m.sender_id
           left join files f on f.id = m.file_id and f.deleted_at is null and f.status = 'ready'
           left join lateral (
             select r.display_name from public.file_references r
              where r.file_id = m.file_id and r.user_id = $2
                and r.reference_kind = 'dm' and r.source_id = m.id::text
              limit 1
           ) fr on true
          where m.conversation_id = $1 and m.pinned_at is not null and not m.is_removed
            and (m.expires_at is null or m.expires_at > now())
          order by m.pinned_at desc, m.id desc limit 1`,
        [conv.id, req.user.id],
      ),
    ]);
    res.json({
      status: conv.status,
      i_started: conv.initiated_by === req.user.id,
      connected,
      disconnected,
      other_avatar_url,
      settings: formatConversationSettings(conv, req.user.id, req.user.username, otherName),
      pinned_count: pinnedMeta?.n || 0,
      latest_pinned: latestPinned || null,
    });
  }));

  // Update per-conversation Messenger-style customization & privacy settings.
  r.patch('/conversations/:uid/settings', limit({ max: 120, key: byUser }), wrap(async (req, res) => {
    const other = v.uuid(req.params.uid, 'user id');
    if (other === req.user.id) bad('Invalid conversation');
    const otherUser = await one('select username from users where id = $1', [other]);
    if (!otherUser) notFound('User');

    const body = req.body || {};
    const updated = await tx(async t => {
      let conv = await t.one(
        `select * from conversations
          where user_low_id = least($1::uuid,$2::uuid) and user_high_id = greatest($1::uuid,$2::uuid) for update`,
        [req.user.id, other],
      );
      if (!conv) {
        const connected = !!(await t.one('select 1 from v_connections where user_id = $1 and peer_id = $2 limit 1', [req.user.id, other]));
        if (!connected) notFound('Conversation');
        conv = await t.one(
          `insert into conversations(user_low_id, user_high_id, status, initiated_by)
           values (least($1::uuid,$2::uuid), greatest($1::uuid,$2::uuid), 'accepted', $1)
           on conflict (user_low_id, user_high_id) do update set user_low_id = excluded.user_low_id
           returning *`,
          [req.user.id, other],
        );
      }

      const isLow = conv.user_low_id === req.user.id;
      const sets: string[] = [];
      const params: any[] = [conv.id];
      const add = (col: string, val: any) => { params.push(val); sets.push(`${col} = $${params.length}`); };

      if (body.quick_emoji !== undefined) {
        const emoji = body.quick_emoji === null || body.quick_emoji === ''
          ? null
          : v.str(body.quick_emoji, { name: 'Emoji', min: 1, max: 32 });
        add('quick_emoji', emoji);
      }
      if (body.nickname_me !== undefined) {
        const nick = body.nickname_me === null || String(body.nickname_me).trim() === ''
          ? null
          : v.str(body.nickname_me, { name: 'Nickname', min: 1, max: 60 });
        add(isLow ? 'nickname_low' : 'nickname_high', nick);
      }
      if (body.nickname_other !== undefined) {
        const nick = body.nickname_other === null || String(body.nickname_other).trim() === ''
          ? null
          : v.str(body.nickname_other, { name: 'Nickname', min: 1, max: 60 });
        add(isLow ? 'nickname_high' : 'nickname_low', nick);
      }
      if (body.muted_until !== undefined) {
        let until: string | null = null;
        if (body.muted_until !== null && body.muted_until !== '') {
          const d = new Date(body.muted_until);
          if (Number.isNaN(d.getTime())) bad('Invalid mute timestamp');
          until = d.toISOString();
        }
        add(isLow ? 'muted_until_low' : 'muted_until_high', until);
      }
      if (body.allow_sharing !== undefined) {
        if (typeof body.allow_sharing !== 'boolean') bad('allow_sharing must be true or false');
        add('allow_sharing', body.allow_sharing);
      }
      if (body.disappearing_seconds !== undefined) {
        const raw = body.disappearing_seconds;
        if (raw === null || raw === 0 || raw === 'off') {
          add('disappearing_seconds', null);
        } else if (Number(raw) === 86400) {
          add('disappearing_seconds', 86400);
        } else {
          bad('Disappearing messages must be off or 24 hours');
        }
      }
      if (body.read_receipts !== undefined) {
        if (typeof body.read_receipts !== 'boolean') bad('read_receipts must be true or false');
        add(isLow ? 'read_receipts_low' : 'read_receipts_high', body.read_receipts);
      }
      if (body.is_restricted !== undefined) {
        if (typeof body.is_restricted !== 'boolean') bad('is_restricted must be true or false');
        add(isLow ? 'restricted_low' : 'restricted_high', body.is_restricted);
      }
      if (body.verify_e2ee === true) {
        sets.push(`${isLow ? 'e2ee_verified_low_at' : 'e2ee_verified_high_at'} = now()`);
      }

      if (!sets.length) return conv;
      return t.one(`update conversations set ${sets.join(', ')} where id = $1 returning *`, params);
    });

    res.json({
      ok: true,
      settings: formatConversationSettings(updated, req.user.id, req.user.username, otherUser.username),
    });
  }));

  // All pinned messages in a conversation (newest pin first).
  r.get('/conversations/:uid/pinned', wrap(async (req, res) => {
    const other = v.uuid(req.params.uid, 'user id');
    const conv = await one(
      `select id from conversations
        where user_low_id = least($1::uuid,$2::uuid) and user_high_id = greatest($1::uuid,$2::uuid)`,
      [req.user.id, other],
    );
    if (!conv) return res.json([]);
    res.json(await rows(
      `select m.id, m.sender_id, u.username as sender_name, m.body, m.share_kind,
              coalesce(fr.display_name, f.original_name) as attachment_name,
              m.created_at, m.pinned_at, pu.username as pinned_by_name
         from messages m
         join users u on u.id = m.sender_id
         left join users pu on pu.id = m.pinned_by
         left join files f on f.id = m.file_id and f.deleted_at is null and f.status = 'ready'
         left join lateral (
           select r.display_name from public.file_references r
            where r.file_id = m.file_id and r.user_id = $2
              and r.reference_kind = 'dm' and r.source_id = m.id::text
            limit 1
         ) fr on true
        where m.conversation_id = $1 and m.pinned_at is not null and not m.is_removed
          and (m.expires_at is null or m.expires_at > now())
        order by m.pinned_at desc, m.id desc limit 100`,
      [conv.id, req.user.id],
    ));
  }));

  // Shared media (photos & videos) and files in a conversation.
  r.get('/conversations/:uid/media', wrap(async (req, res) => {
    const other = v.uuid(req.params.uid, 'user id');
    const conv = await one(
      `select id from conversations
        where user_low_id = least($1::uuid,$2::uuid) and user_high_id = greatest($1::uuid,$2::uuid)`,
      [req.user.id, other],
    );
    if (!conv) return res.json({ photos: [], videos: [], files: [] });
    const list = await rows(
      `select m.id as message_id, m.sender_id, m.created_at, m.share_kind,
              f.id as file_id, f.storage_key, f.storage_provider, f.size_bytes,
              coalesce(fr.display_name, f.original_name) as name,
              coalesce(fr.mime_type, f.mime_type) as mime_type
         from messages m
         join files f on f.id = m.file_id and f.deleted_at is null and f.status = 'ready'
         left join lateral (
           select r.display_name, r.mime_type from public.file_references r
            where r.file_id = m.file_id and r.user_id = $2
              and r.reference_kind = 'dm' and r.source_id = m.id::text
            limit 1
         ) fr on true
        where m.conversation_id = $1 and not m.is_removed
          and (m.expires_at is null or m.expires_at > now())
        order by m.created_at desc, m.id desc limit 200`,
      [conv.id, req.user.id],
    );
    const photos: any[] = [];
    const videos: any[] = [];
    const files: any[] = [];
    for (const item of list) {
      if (/^voice_\d+s\.(webm|ogg|m4a)$/i.test(item.name || '')) continue;
      const url = await createFileDeliveryUrl({
        id: item.file_id,
        storage_key: item.storage_key,
        storage_provider: item.storage_provider,
        original_name: item.name,
        mime_type: item.mime_type,
      }, req.user.id, storage);
      const entry = {
        message_id: item.message_id,
        file_id: item.file_id,
        sender_id: item.sender_id,
        name: item.name || 'File',
        mime_type: item.mime_type || 'application/octet-stream',
        size_bytes: Number(item.size_bytes || 0),
        share_kind: item.share_kind || null,
        created_at: item.created_at,
        url,
      };
      if (/^image\//i.test(entry.mime_type) || /\.(png|jpe?g|gif|webp)$/i.test(entry.name)) {
        photos.push(entry);
      } else if (/^video\//i.test(entry.mime_type) || /\.(mp4|webm|mov|m4v|mkv)$/i.test(entry.name)) {
        videos.push(entry);
      } else {
        files.push(entry);
      }
    }
    res.json({ photos, videos, files });
  }));

  // Search messages inside one conversation.
  r.get('/conversations/:uid/search', wrap(async (req, res) => {
    const other = v.uuid(req.params.uid, 'user id');
    const q = v.str(req.query.q ?? '', { name: 'q', max: 120 }).trim();
    if (!q) return res.json([]);
    const conv = await one(
      `select id from conversations
        where user_low_id = least($1::uuid,$2::uuid) and user_high_id = greatest($1::uuid,$2::uuid)`,
      [req.user.id, other],
    );
    if (!conv) return res.json([]);
    res.json(await rows(
      `select m.id, m.sender_id, u.username as sender_name, m.body, m.share_kind,
              coalesce(fr.display_name, f.original_name) as attachment_name, m.created_at
         from messages m
         join users u on u.id = m.sender_id
         left join files f on f.id = m.file_id and f.deleted_at is null and f.status = 'ready'
         left join lateral (
           select r.display_name from public.file_references r
            where r.file_id = m.file_id and r.user_id = $2
              and r.reference_kind = 'dm' and r.source_id = m.id::text
            limit 1
         ) fr on true
        where m.conversation_id = $1 and not m.is_removed
          and (m.expires_at is null or m.expires_at > now())
          and (coalesce(m.body, '') ilike $3
            or coalesce(fr.display_name, f.original_name, '') ilike $3)
        order by m.created_at desc, m.id desc limit 50`,
      [conv.id, req.user.id, v.like(q)],
    ));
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
      `select id, user_low_id, read_receipts_low, read_receipts_high, restricted_low, restricted_high
         from conversations
        where user_low_id = least($1::uuid,$2::uuid) and user_high_id = greatest($1::uuid,$2::uuid)`, [req.user.id, other]);
    if (!conv) return res.json([]);
    const side = conv.user_low_id === req.user.id ? 'low' : 'high';
    const sendReadReceipt = (side === 'low' ? conv.read_receipts_low : conv.read_receipts_high) !== false
      && !(side === 'low' ? conv.restricted_low : conv.restricted_high);
    if (sendReadReceipt) {
      await query(
        `update conversations
            set last_read_${side}_at = greatest(coalesce(last_read_${side}_at, '-infinity'::timestamptz), now()),
                last_delivered_${side}_at = greatest(coalesce(last_delivered_${side}_at, '-infinity'::timestamptz), now())
          where id = $1`,
        [conv.id],
      );
    } else {
      await query(
        `update conversations
            set last_delivered_${side}_at = greatest(coalesce(last_delivered_${side}_at, '-infinity'::timestamptz), now())
          where id = $1`,
        [conv.id],
      );
    }
    const list = (await rows(
      `select * from (
         select m.id, m.sender_id, case when m.is_removed then null else m.body end as body,
           case when m.is_removed then null else m.share_kind end as share_kind,
           m.is_removed, m.reply_to_id, m.pinned_at, m.pinned_by, m.edited_at, m.expires_at, m.created_at, f.id as file_id,
                case when m.sender_id = $2 then
                  case
                    when (case when c.user_low_id = $2 then c.read_receipts_high and not c.restricted_high else c.read_receipts_low and not c.restricted_low end)
                         and (case when c.user_low_id = $2 then c.last_read_high_at else c.last_read_low_at end) >= m.created_at then 'seen'
                    when (case when c.user_low_id = $2 then c.last_delivered_high_at else c.last_delivered_low_at end) >= m.created_at then 'delivered'
                    else 'sent'
                  end
                end as delivery_state,
                f.storage_key, f.storage_provider, f.original_name, f.mime_type, f.size_bytes as attachment_size,
                r.display_name as reference_name, r.mime_type as reference_mime,
           rm.sender_id as reply_to_sender_id,
           case when rm.is_removed then null else rm.body end as reply_to_body,
           rm.is_removed as reply_to_is_removed, ru.username as reply_to_username,
           case when rm.is_removed then null else rm.share_kind end as reply_to_share_kind,
           coalesce((select x.display_name from public.file_references x
                      where x.file_id = rm.file_id and x.user_id = $2
                        and x.reference_kind = 'dm' and x.source_id = rm.id::text
                      limit 1), rrf.original_name) as reply_to_file_name,
                rr.id as request_id, rr.rating as request_rating,
           (rr.requester_id = $2 and rr.status = 'sent' and rr.rating is null) as can_rate,
                exists (select 1 from user_resources ur join resources rs on rs.id = ur.resource_id
                   where ur.user_id = $2 and ur.file_id is not null and m.file_id is not null
                     and (ur.file_id = m.file_id
                       or (m.share_kind = 'book' and rs.type = 'book'
                         and lower(rs.title) = lower(btrim(regexp_replace(
                               regexp_replace(coalesce(r.display_name, f.original_name), '\\.pdf$', '', 'i'), '\\s+', ' ', 'g'))))))
                  as saved_to_books,
                exists (select 1 from user_resources ur join resources rs on rs.id = ur.resource_id
                   where ur.user_id = $2 and ur.file_id is not null and m.file_id is not null
                     and (ur.file_id = m.file_id
                       or (m.share_kind = 'paper' and rs.type = 'paper'
                         and lower(rs.title) = lower(btrim(regexp_replace(
                               regexp_replace(coalesce(r.display_name, f.original_name), '\\.pdf$', '', 'i'), '\\s+', ' ', 'g'))))))
                  as saved_to_papers,
                exists (select 1 from notes n join note_collections nc on nc.id = n.collection_id
                   where nc.user_id = $2 and m.file_id is not null and n.file_id = m.file_id) as saved_to_notes,
                case when m.is_removed then '[]'::json else coalesce((
                  select json_agg(json_build_object('user_id', mr.user_id, 'emoji', mr.emoji) order by mr.created_at)
                    from message_reactions mr
                   where mr.message_id = m.id
                ), '[]'::json) end as reactions
           from messages m
           join conversations c on c.id = m.conversation_id
           left join files f on f.id = m.file_id and not m.is_removed
           and f.deleted_at is null and f.status = 'ready'
           left join messages rm on rm.id = m.reply_to_id
           left join users ru on ru.id = rm.sender_id
           left join files rrf on rrf.id = rm.file_id and not rm.is_removed
             and rrf.deleted_at is null and rrf.status = 'ready'
           left join lateral (
             select fr.display_name, fr.mime_type
               from public.file_references fr
              where fr.file_id = m.file_id
                and fr.user_id = $2
                and fr.reference_kind = 'dm'
                and fr.source_id = m.id::text
              limit 1
           ) r on true
           left join resource_requests rr on rr.delivered_message_id = m.id
          where m.conversation_id = $1
            and (m.expires_at is null or m.expires_at > now())
          order by m.created_at desc, m.id desc limit 200) x
        order by created_at, id`, [conv.id, req.user.id]));
    res.json(await Promise.all(list.map(async ({
    file_id,
    storage_key,
    storage_provider,
    original_name,
    mime_type,
    reference_name,
    reference_mime,
    reply_to_sender_id,
    reply_to_body,
    reply_to_is_removed,
    reply_to_username,
    reply_to_share_kind,
    reply_to_file_name,
    ...m
  }) => ({
      ...m,
    attachment: !m.is_removed && file_id && storage_key
      ? await createFileDeliveryUrl({
        id: file_id,
        storage_key,
        storage_provider,
        original_name: reference_name || original_name,
        mime_type: reference_mime || mime_type,
      }, req.user.id, storage)
        : null,
    attachment_name: m.is_removed ? null : reference_name || original_name || null,
      attachment_file_id: m.is_removed ? null : file_id ?? null, // lets the app ask for a fresh link when a signed link has expired
    attachment_mime: reference_mime || mime_type || null,
    reply_to: m.reply_to_id ? {
      id: m.reply_to_id,
      sender_id: reply_to_sender_id,
      body: reply_to_body,
      is_removed: reply_to_is_removed,
      username: reply_to_username,
      share_kind: reply_to_share_kind,
      attachment_name: reply_to_file_name,
    } : null,
  }))));
  }));

  // Pin or unpin a message in a conversation (any participant).
  r.patch('/messages/:id/pin', limit({ max: 120, key: byUser }), wrap(async (req, res) => {
    const id = v.id(req.params.id, 'message id');
    const pinned = req.body?.pinned !== false;
    const message = await one(
      `select m.id, m.is_removed, m.expires_at from messages m
        join conversations c on c.id = m.conversation_id
       where m.id = $1 and $2 in (c.user_low_id, c.user_high_id)`,
      [id, req.user.id],
    );
    if (!message || message.is_removed) notFound('Message');
    if (message.expires_at && new Date(message.expires_at).getTime() <= Date.now()) notFound('Message');
    const row = pinned
      ? await one(
        'update messages set pinned_at = now(), pinned_by = $2 where id = $1 returning pinned_at, pinned_by',
        [id, req.user.id],
      )
      : await one(
        'update messages set pinned_at = null, pinned_by = null where id = $1 returning pinned_at, pinned_by',
        [id],
      );
    res.json({ ok: true, pinned_at: row?.pinned_at || null, pinned_by: row?.pinned_by || null });
  }));

  // React (or toggle/remove my reaction) on a message in a conversation I belong to.
  r.put('/messages/:id/reaction', limit({ max: 240, key: byUser }), wrap(async (req, res) => {
    const id = v.id(req.params.id, 'message id');
    const rawEmoji = req.body?.emoji;
    const emoji = rawEmoji === null || rawEmoji === undefined || String(rawEmoji).trim() === ''
      ? null
      : v.str(rawEmoji, { name: 'Emoji', min: 1, max: 32 }).normalize('NFC');
    const reactions = await tx(async t => {
      const message = await t.one(
        `select m.id, m.is_removed, m.expires_at from messages m
          join conversations c on c.id = m.conversation_id
         where m.id = $1 and $2 in (c.user_low_id, c.user_high_id)
         for update of m`,
        [id, req.user.id],
      );
      if (!message || message.is_removed) notFound('Message');
      if (message.expires_at && new Date(message.expires_at).getTime() <= Date.now()) notFound('Message');

      if (!emoji) {
        await t.query('delete from message_reactions where message_id = $1 and user_id = $2', [id, req.user.id]);
      } else {
        const existing = await t.one(
          'select emoji from message_reactions where message_id = $1 and user_id = $2',
          [id, req.user.id],
        );
        const existingEmoji = existing?.emoji ? String(existing.emoji).normalize('NFC') : null;
        if (existingEmoji === emoji) {
          await t.query('delete from message_reactions where message_id = $1 and user_id = $2', [id, req.user.id]);
        } else {
          await t.query(
            `insert into message_reactions(message_id, user_id, emoji)
             values ($1,$2,$3)
             on conflict (message_id, user_id) do update
               set emoji = excluded.emoji, created_at = now()`,
            [id, req.user.id, emoji],
          );
        }
      }
      return t.rows(
        'select distinct on (user_id) user_id, emoji from message_reactions where message_id = $1 order by user_id, created_at desc',
        [id],
      );
    });
    res.json({ ok: true, reactions });
  }));

  // Unsend one of my own messages. Keep the row so replies and conversation history remain consistent.
  r.delete('/messages/:id', limit({ max: 120, key: byUser }), wrap(async (req, res) => {
    const id = v.id(req.params.id, 'message id');
    const message = await one(
      `select m.sender_id from messages m
        join conversations c on c.id = m.conversation_id
       where m.id = $1 and $2 in (c.user_low_id, c.user_high_id)`,
      [id, req.user.id],
    );
    if (!message) notFound('Message');
    if (message.sender_id !== req.user.id) bad('You can only unsend your own messages', 403);
    await query('delete from message_reactions where message_id = $1', [id]);
    await query('update messages set is_removed = true, pinned_at = null, pinned_by = null where id = $1 and sender_id = $2', [id, req.user.id]);
    res.json({ ok: true });
  }));

  r.post('/messages/:uid', limit({ max: 300, key: byUser }), upload.single('file'), wrap(async (req, res) => {
    const other = v.uuid(req.params.uid, 'user id');
    if (other === req.user.id) bad('You cannot message yourself');
    const body = v.str(req.body.body ?? '', { name: 'Message', max: 4000 });
    const replyToId = req.body.reply_to_id ? v.id(req.body.reply_to_id, 'reply_to_id') : null;
    if (isGifBody(body) && req.file) bad('A GIF cannot be sent together with a file');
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
      fileRow = await withOwnName({ one }, fileRow, req.user.id);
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
    const fileReady = fileRow?.status === 'ready';
    const discardAndRethrow = async (err: unknown): Promise<never> => {
      await discardFile({ db, storage, fileRow, userId: req.user.id });
      throw err;
    };
    const attachment = await (fileReady
      ? createFileDeliveryUrl(fileRow, req.user.id, storage)
      : Promise.resolve(null)
    ).catch(discardAndRethrow);
    const msg = await tx(async t => {
      const { conv, isRequest, accepted } = await openConversation(t, req.user.id, other);
      if (replyToId && !(await t.one(
        'select 1 from messages where id = $1 and conversation_id = $2 and not is_removed',
        [replyToId, conv.id],
      ))) bad('The message you are replying to is no longer available', 409);
      if (isGifBody(body)) {
        if (!GIF_URL.test(body.slice(GIF_PREFIX.length).trim()) || body.length > 600) bad('This GIF link is not allowed');
        if (isRequest) bad('Send a text message first. GIFs and voice messages are available once your request is accepted.');
      }
      if (isRequest && body.length > REQUEST_MAX_CHARS) bad(`Keep your message request under ${REQUEST_MAX_CHARS} characters`);
      const m = await t.one(
        `insert into messages(conversation_id, sender_id, body, file_id, share_kind, reply_to_id, expires_at)
         values ($1,$2,$3,$4,$5,$6,$7)
         returning id, sender_id, body, share_kind, reply_to_id, expires_at, created_at`,
        [conv.id, req.user.id, body || null, fileRow?.id ?? null, shareKind, replyToId, expiresAtFor(conv)]);
      if (fileRow?.id) {
        // Keep the sender's own file name: the shared files row may hold another student's name.
        await t.query(
          `insert into public.file_references(file_id,user_id,reference_kind,source_id,display_name)
           values ($1,$2,'dm',$3,$5),($1,$4,'dm',$3,$5)
           on conflict do nothing`,
          [fileRow.id, req.user.id, m.id.toString(), other, fileRow.original_name],
        );
      }
      await t.query(
        `update conversations set last_message_at = greatest(coalesce(last_message_at, '-infinity'::timestamptz), $2), ${conv.user_low_id === req.user.id ? 'last_read_low_at' : 'last_read_high_at'} = greatest(coalesce(${conv.user_low_id === req.user.id ? 'last_read_low_at' : 'last_read_high_at'}, '-infinity'::timestamptz), $2) where id = $1`,
        [conv.id, m.created_at]);
      if (isRequest) await notify(t, { userId: other, actorId: req.user.id, type: 'new_message', message: `${req.user.username} sent you a message request`, messageId: m.id });
      else if (accepted) await notify(t, { userId: other, actorId: req.user.id, type: 'new_message', message: `${req.user.username} accepted your message request and replied`, messageId: m.id });
      else if (shouldNotifyRecipient(conv, other)) await notifyNewMessage(t, { userId: other, actorId: req.user.id, messageId: m.id, username: req.user.username });
      return { ...m, status: conv.status };
    }).catch(discardAndRethrow);
    res.status(201).json({
      ...msg,
      attachment,
      attachment_name: fileReady ? fileRow.original_name : null,
    });
  }));

  // ---- Share a book / research paper from MY OWN library (a PDF I already uploaded to Books or Research) in a chat.
  r.post('/messages/:uid/share-item', limit({ max: 60, key: byUser }), wrap(async (req, res) => {
    const other = v.uuid(req.params.uid, 'user id');
    if (other === req.user.id) bad('You cannot message yourself');
    const resourceId = v.id(req.body.resource_id, 'resource id');
    const caption = v.str(req.body.body ?? '', { name: 'Message', max: REQUEST_MAX_CHARS });
    const replyToId = req.body.reply_to_id ? v.id(req.body.reply_to_id, 'reply_to_id') : null;
    if (!(await one(`select 1 from users where id = $1 and status = 'active'`, [other]))) notFound('User');
    if (await isBlocked({ one }, req.user.id, other)) bad('Not allowed', 403);

    const item = await one(
      `select r.type, f.id as file_id,
              coalesce(fr.mime_type, f.mime_type) as mime_type,
              coalesce(fr.display_name, f.original_name) as original_name
         from user_resources ur
         join resources r on r.id = ur.resource_id
         join files f on f.id = ur.file_id and f.deleted_at is null and f.status = 'ready'
         left join public.file_references fr
           on fr.file_id=f.id and fr.user_id=ur.user_id
          and fr.reference_kind='library' and fr.source_id=ur.resource_id::text
        where ur.user_id = $1 and ur.resource_id = $2`, [req.user.id, resourceId]);
    if (!item) bad('This item has no stored file in your library yet. Open it in Books or Research and upload the PDF first.', 404);
    if (item.mime_type !== 'application/pdf') bad('Only PDF files can be shared from your library');
    const shareKind = item.type === 'book' ? 'book' : 'paper';

    const msg = await tx(async t => {
      const { conv, isRequest, accepted } = await openConversation(t, req.user.id, other);
      if (replyToId && !(await t.one(
        'select 1 from messages where id = $1 and conversation_id = $2 and not is_removed',
        [replyToId, conv.id],
      ))) bad('The message you are replying to is no longer available', 409);
      const m = await t.one(
        `insert into messages(conversation_id, sender_id, body, file_id, share_kind, reply_to_id, expires_at)
         values ($1,$2,$3,$4,$5,$6,$7)
         returning id, sender_id, body, share_kind, reply_to_id, expires_at, created_at`,
        [conv.id, req.user.id, caption || null, item.file_id, shareKind, replyToId, expiresAtFor(conv)]);
      await t.query(
        `insert into public.file_references(file_id,user_id,reference_kind,source_id,display_name,mime_type)
         values ($1,$2,'dm',$3,$5,$6),($1,$4,'dm',$3,$5,$6)
         on conflict do nothing`,
        [item.file_id, req.user.id, m.id.toString(), other, item.original_name, item.mime_type],
      );
      await t.query(
        `update conversations set last_message_at = greatest(coalesce(last_message_at, '-infinity'::timestamptz), $2), ${conv.user_low_id === req.user.id ? 'last_read_low_at' : 'last_read_high_at'} = greatest(coalesce(${conv.user_low_id === req.user.id ? 'last_read_low_at' : 'last_read_high_at'}, '-infinity'::timestamptz), $2) where id = $1`,
        [conv.id, m.created_at]);
      if (isRequest) await notify(t, { userId: other, actorId: req.user.id, type: 'new_message', message: `${req.user.username} sent you a message request`, messageId: m.id });
      else if (accepted) await notify(t, { userId: other, actorId: req.user.id, type: 'new_message', message: `${req.user.username} accepted your message request and replied`, messageId: m.id });
      else if (shouldNotifyRecipient(conv, other)) await notifyNewMessage(t, { userId: other, actorId: req.user.id, messageId: m.id, username: req.user.username });
      return { ...m, status: conv.status };
    });
    res.status(201).json(msg);
  }));

  // ---- Share one of MY OWN notes in a chat (a text note is sent as text, an uploaded PDF note as the PDF itself).
  r.post('/messages/:uid/share-note', limit({ max: 60, key: byUser }), wrap(async (req, res) => {
    const other = v.uuid(req.params.uid, 'user id');
    if (other === req.user.id) bad('You cannot message yourself');
    const noteId = v.id(req.body.note_id);
    const caption = v.str(req.body.body ?? '', { name: 'Message', max: REQUEST_MAX_CHARS });
    const replyToId = req.body.reply_to_id ? v.id(req.body.reply_to_id, 'reply_to_id') : null;
    if (!(await one(`select 1 from users where id = $1 and status = 'active'`, [other]))) notFound('User');
    if (await isBlocked({ one }, req.user.id, other)) bad('Not allowed', 403);

    const note = await one(
      `select n.id, n.title, n.content, n.file_id, f.mime_type
         from notes n
         join note_collections c on c.id = n.collection_id
         left join files f on f.id = n.file_id and f.deleted_at is null
        where n.id = $1 and c.user_id = $2`, [noteId, req.user.id]);
    if (!note) notFound('Note');

    let fileId: number | null = note.file_id ?? null;
    let shareKind: string | null = 'note';
    let fileName: string | null = note.title || null;
    let newFile: any = null; // set only when we upload a PDF here, so it can be removed if sending fails
    const body: string | null = caption || null;
    const db = { one, query };

    if (note.file_id && note.mime_type) {           // an uploaded note: share the file itself
      if (note.mime_type !== 'application/pdf') shareKind = null; // images / other files are sent as a normal attachment
    } else {                                        // a written note: send its saved PDF copy
      const p = await one(
        `select p.data, p.updated_at < n.updated_at as stale
           from note_pdfs p join notes n on n.id = p.note_id where p.note_id = $1`, [noteId]);
      if (!p || p.stale) bad('Open this note and press Read to create its PDF, then share it again', 409);
      const buffer = Buffer.from(decrypt(p.data, req.user.id), 'base64');
      fileName = `${String(note.title || '').trim().slice(0, 150) || 'Note'}.pdf`;
      newFile = await saveUpload({
        db, storage, userId: req.user.id,
        file: {
          buffer,
          size: buffer.length,
          originalname: Buffer.from(fileName, 'utf8').toString('latin1'), // same encoding multer gives
        } as any,
      });
      fileId = newFile.id;
    }

    const msg = await tx(async t => {
      const { conv, isRequest, accepted } = await openConversation(t, req.user.id, other);
      if (replyToId && !(await t.one(
        'select 1 from messages where id = $1 and conversation_id = $2 and not is_removed',
        [replyToId, conv.id],
      ))) bad('The message you are replying to is no longer available', 409);
      const m = await t.one(
        `insert into messages(conversation_id, sender_id, body, file_id, share_kind, reply_to_id, expires_at)
         values ($1,$2,$3,$4,$5,$6,$7)
         returning id, sender_id, body, share_kind, reply_to_id, expires_at, created_at`,
        [conv.id, req.user.id, body, fileId, shareKind, replyToId, expiresAtFor(conv)]);
      if (fileId) {
        await t.query(
          `insert into public.file_references(file_id,user_id,reference_kind,source_id,display_name,mime_type)
           select $1,$2,'dm',$3,$4,f.mime_type
             from public.files f where f.id=$1
           on conflict do nothing`,
          [fileId, req.user.id, m.id.toString(), fileName],
        );
        await t.query(
          `insert into public.file_references(file_id,user_id,reference_kind,source_id,display_name,mime_type)
           select $1,$2,'dm',$3,$4,f.mime_type
             from public.files f where f.id=$1
           on conflict do nothing`,
          [fileId, other, m.id.toString(), fileName],
        );
      }
      await t.query(
        `update conversations set last_message_at = greatest(coalesce(last_message_at, '-infinity'::timestamptz), $2), ${conv.user_low_id === req.user.id ? 'last_read_low_at' : 'last_read_high_at'} = greatest(coalesce(${conv.user_low_id === req.user.id ? 'last_read_low_at' : 'last_read_high_at'}, '-infinity'::timestamptz), $2) where id = $1`,
        [conv.id, m.created_at]);
      if (isRequest) await notify(t, { userId: other, actorId: req.user.id, type: 'new_message', message: `${req.user.username} sent you a message request`, messageId: m.id });
      else if (accepted) await notify(t, { userId: other, actorId: req.user.id, type: 'new_message', message: `${req.user.username} accepted your message request and replied`, messageId: m.id });
      else if (shouldNotifyRecipient(conv, other)) await notifyNewMessage(t, { userId: other, actorId: req.user.id, messageId: m.id, username: req.user.username });
      return { ...m, status: conv.status };
    }).catch(async err => {
      await discardFile({ db, storage, fileRow: newFile, userId: req.user.id });
      throw err;
    });
    res.status(201).json(msg);
  }));

  // ---- Save a shared PDF / text note I RECEIVED into my own library.
  //   share_kind 'book'  -> Books   (My Books)
  //   share_kind 'note'  -> Notes   (My Notes, a PDF file or a text note)
  //   share_kind 'paper' -> Research (My Research Papers)
  // Edit the text/caption of one of my own messages (not a GIF or voice message).
  r.patch('/messages/:id', limit({ max: 120, key: byUser }), wrap(async (req, res) => {
    const body = v.str(req.body.body, { name: 'Message', min: 1, max: 4000 });
    if (isGifBody(body)) bad('A message cannot be changed into a GIF');
    const done = await query(
      `update messages m set body = $3, edited_at = now()
        where m.id = $1 and m.sender_id = $2 and not m.is_removed
          and coalesce(m.body, '') not like '::gif::%'
          and not exists (
            select 1 from files f where f.id = m.file_id and f.mime_type like 'audio/%'
          )`,
      [v.id(req.params.id, 'message id'), req.user.id, body]);
    if (!done.rowCount) notFound('Message');
    res.json({ ok: true });
  }));

  r.post('/messages/:id/save', limit({ max: 60, key: byUser }), wrap(async (req, res) => {
    const id = v.id(req.params.id);
    const m = await one(
      `select m.id, m.body, m.file_id, m.share_kind,
              coalesce(fr.display_name, f.original_name) as original_name,
              coalesce(fr.mime_type, f.mime_type) as mime_type
         from messages m
         join conversations c on c.id = m.conversation_id
         left join files f on f.id = m.file_id and f.deleted_at is null and f.status = 'ready'
         left join lateral (
           select r.display_name, r.mime_type from public.file_references r
            where r.file_id = m.file_id and r.user_id = $2
              and r.reference_kind = 'dm' and r.source_id = m.id::text
            limit 1
         ) fr on true
        where m.id = $1 and not m.is_removed and $2 in (c.user_low_id, c.user_high_id) and m.sender_id <> $2`, [id, req.user.id]);
    if (!m) notFound('Message');
    if (!m.share_kind) bad('This message cannot be saved');
    if (m.file_id && !m.original_name) bad('The file is no longer available', 410);
    const baseName = m.original_name ? String(m.original_name).replace(/\.pdf$/i, '') : '';

    if (m.share_kind === 'book' || m.share_kind === 'paper') {
      if (!m.file_id) bad('There is no file to save');
      const title = v.str(req.body.title || baseName, { name: 'Title', min: 1, max: 300 }).replace(/\s+/g, ' ');
      const author = v.str(req.body.author ?? '', { name: 'Author', max: 300 }).replace(/\s+/g, ' ');
      const rawFolderId = req.body.folder_id;
      const hasFolderId = rawFolderId !== undefined && rawFolderId !== null && rawFolderId !== '';
      const folderId = hasFolderId ? v.id(rawFolderId, 'folder_id') : null;
      const resourceId = await tx(async t => {
        if (folderId !== null && !(await t.one(
          `select 1 from library_folders where id = $1 and user_id = $2 and kind = $3::resource_type`,
          [folderId, req.user.id, m.share_kind],
        ))) notFound('Folder');
        const rid = (await t.one(
          `insert into resources(type, title, author) values ($3::resource_type, $1, $2)
           on conflict (type, lower(title), lower(coalesce(author,''))) do update set title = resources.title
           returning id`, [title, author || null, m.share_kind])).id;
        const saved = await t.one(
          `insert into user_resources(user_id, resource_id, file_id, folder_id) values ($1,$2,$3,$4)
           on conflict (user_id, resource_id) do update
             set file_id = coalesce(user_resources.file_id, excluded.file_id),
                 folder_id = case when $5 then excluded.folder_id else user_resources.folder_id end
           returning file_id`,
          [req.user.id, rid, m.file_id, folderId, hasFolderId]);
        await t.query(
          `insert into public.file_references(file_id,user_id,reference_kind,source_id,display_name,mime_type)
           select f.id,$2,'library',$3,coalesce($4,f.original_name),f.mime_type
             from public.files f where f.id=$1
           on conflict do nothing`,
          [saved.file_id, req.user.id, rid.toString(), saved.file_id === m.file_id ? m.original_name : null],
        );
        return rid;
      });
      return res.json({ ok: true, kind: m.share_kind, id: resourceId, title, folder_id: folderId });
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
            let col = await t.one(
        `select id from note_collections
          where user_id = $1 and parent_id is null and lower(course_code) = lower($2)`,
        [req.user.id, collection],
      );
      if (!col) {
        col = await t.one(
          `insert into note_collections(user_id, course_code, parent_id) values ($1,$2,null) returning id`,
          [req.user.id, collection],
        );
      }
      await t.query('select pg_advisory_xact_lock($1)', [col.id]);
      const { n } = await t.one('select coalesce(max(lecture_no), 0) + 1 as n from notes where collection_id = $1', [col.id]);
      const saved = await t.one(
        `insert into notes(collection_id, file_id, title, lecture_no, paper, paper_color, content)
         values ($1,$2,$3,$4,'plain'::paper_type,'#FFFFFF',$5) returning id, title`,
        [col.id, m.file_id, title || `Lecture_${n}`, n, m.file_id ? null : encrypt(textToHtml(m.body), req.user.id)]);
      if (m.file_id) {
        await t.query(
          `insert into public.file_references(file_id,user_id,reference_kind,source_id,display_name,mime_type)
           values($1,$2,'note',$3,$4,$5) on conflict do nothing`,
          [m.file_id, req.user.id, saved.id.toString(), m.original_name, m.mime_type],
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
    const list = await rows(
      `select u.id, u.username, u.full_name, p.status_text as status, t.name as tier,
              ${AVATAR_SELECT}
         from v_connections c
         join users u on u.id = c.peer_id
         join user_profiles p on p.user_id = u.id
         join membership_tiers t on t.id = p.tier_id
         left join files af on af.id = p.avatar_file_id and af.deleted_at is null and af.status = 'ready'
        where c.user_id = $1
          and not exists (
            select 1 from disconnected_connections d
             where d.user_low_id = least($1::uuid,c.peer_id)
               and d.user_high_id = greatest($1::uuid,c.peer_id)
          )
        order by u.username`, [req.user.id]);
    res.json(await attachAvatars(list, req.user.id, storage));
  }));

  return r;
}