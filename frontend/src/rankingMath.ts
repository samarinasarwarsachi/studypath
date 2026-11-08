/* Pure helper for the Ranking page (kept separate so it can be unit-tested). */

/** How many history rows /membership returns (backend `limit 20`). */
export const HISTORY_LIMIT = 20;

/**
 * Points after each of my latest rated requests (oldest to newest).
 *
 * The database never lets points drop below 0 (trigger uses GREATEST(0, ...)), so subtracting raw deltas from today's total
 * can start the line at a wrong value. When the WHOLE history since the last reset is visible we therefore replay it from 0
 * exactly as the trigger does. If the replay does not end at today's total (points edited by hand, or history cut at
 * HISTORY_LIMIT) we fall back to working backwards from today's total.
 */
export function pointsTrend(points: number, history: { points_delta: number }[], limit: number = HISTORY_LIMIT): number[] {
  const oldestFirst = [...history].reverse();

  if (history.length < limit) {
    const replay = [0];
    oldestFirst.forEach(h => replay.push(Math.max(0, replay[replay.length - 1] + h.points_delta)));
    if (replay[replay.length - 1] === points) return replay;
  }

  const start = points - oldestFirst.reduce((sum, h) => sum + h.points_delta, 0);
  const series = [start];
  oldestFirst.forEach(h => series.push(series[series.length - 1] + h.points_delta));
  return series;
}