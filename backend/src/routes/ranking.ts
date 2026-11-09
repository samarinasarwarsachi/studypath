import { Router } from 'express';
import { one, rows } from '../db.js';
import { wrap } from '../middleware/errors.js';
import { tierProgress } from '../services/membership.js';
import { config } from '../config.js';
import * as v from '../middleware/validate.js';

/** Ranking and tiers (FR-37..39): my score card, the tier ladder and the leaderboard. */
export default function rankingRoutes() {
  const r = Router();

  // Only active students are ranked; rank() gives equal points the same place.
  const myRank = async (points: number) => (await one(
    `select 1 + count(*) as rank
       from user_profiles p join users u on u.id = p.user_id and u.status = 'active' and u.role = 'student'
      where p.membership_points > $1`, [points])).rank;

  // ---- My score card: points, tier, progress, accuracy stats and the latest rated requests
  r.get('/membership', wrap(async (req, res) => {
    const me = await one(
      `select p.membership_points as points, t.name as tier
         from user_profiles p join membership_tiers t on t.id = p.tier_id
        where p.user_id = $1`, [req.user.id]);
    const tiers = await rows('select id, name, min_points from membership_tiers order by min_points');
    const stats = await one(
      `select count(*) filter (where accuracy = 'right') as right_count,
              count(*) filter (where accuracy = 'wrong') as wrong_count,
              coalesce(round(avg(response_seconds))::int, 0) as avg_response_seconds
         from membership_events e join user_profiles p on p.user_id = e.owner_id
        where e.owner_id = $1 and e.created_at > coalesce(p.rank_reset_at, '-infinity')`, [req.user.id]);
    const history = await rows(
      `select e.id, e.accuracy, e.points_delta, e.speed_bonus, e.response_seconds, e.created_at,
              r.title, r.type as kind
         from membership_events e
         join resource_requests rr on rr.id = e.request_id
         join resources r on r.id = rr.resource_id
         join user_profiles p on p.user_id = e.owner_id
        where e.owner_id = $1 and e.created_at > coalesce(p.rank_reset_at, '-infinity')
        order by e.created_at desc, e.id desc limit 20`, [req.user.id]);
    res.json({
      points: me.points,
      tier: me.tier,
      rank: await myRank(me.points),
      progress: tierProgress(me.points, tiers),
      tiers,
      stats,
      history,
      scoring: config.membership, // the real point rules, so the UI never shows stale numbers
    });
  }));

  // ---- Leaderboard. Ranks are computed for everyone first, then blocked pairs are hidden from each other.
  r.get('/ranking', wrap(async (req, res) => {
    const limit = v.limitParam(req.query.limit, 20, 50);
    const leaders = await rows(
      `with ranked as (
         select u.id, u.username, p.membership_points as points, t.name as tier,
                rank() over (order by p.membership_points desc) as rank
           from users u
           join user_profiles p on p.user_id = u.id
           join membership_tiers t on t.id = p.tier_id
          where u.status = 'active' and u.role = 'student'
       )
       select r.id, r.username, r.points, r.tier, r.rank, (r.id = $1) as is_me
         from ranked r
        where r.id = $1
           or not exists (select 1 from blocks b
                           where (b.blocker_id = r.id and b.blocked_id = $1) or (b.blocker_id = $1 and b.blocked_id = r.id))
        order by r.rank, r.username
        limit $2`, [req.user.id, limit]);
    const mine = await one(
      `select p.membership_points as points, t.name as tier
         from user_profiles p join membership_tiers t on t.id = p.tier_id where p.user_id = $1`, [req.user.id]);
    res.json({ leaders, me: { points: mine.points, tier: mine.tier, rank: await myRank(mine.points) } });
  }));

  return r;
}