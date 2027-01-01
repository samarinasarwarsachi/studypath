/**
 * One definition of "resource accuracy", used by profiles and search so the numbers never disagree.
 *
 * Only ratings that actually moved points count: the anti-gaming cap records further ratings from the
 * same pair with 0 points, and those must not inflate the percentage either. (This assumes POINTS_RIGHT
 * and POINTS_WRONG are not configured as 0.) Ratings before an admin rank reset are ignored.
 */
export const countedRatings = (owner: string, resetAt: string) =>
  `from membership_events e
   where e.owner_id = ${owner} and e.accuracy_points <> 0
     and e.created_at > coalesce(${resetAt}, '-infinity')`;

/** SQL for one owner's rating, as a single JSON value. */
export const ratingJson = (owner: string, resetAt: string) =>
  `(select json_build_object(
       'rated', count(*)::int,
       'right', (count(*) filter (where e.accuracy = 'right'))::int,
       'pct', round(100.0 * count(*) filter (where e.accuracy = 'right') / nullif(count(*), 0))::int,
       'response_seconds', round(percentile_cont(0.5) within group (order by e.response_seconds))::int)
     ${countedRatings(owner, resetAt)})`;
