import { describe, expect, it } from 'vitest';
import { pointsTrend } from './rankingMath';

describe('pointsTrend', () => {
  it('rebuilds the running total from today\'s points (history is newest first)', () => {
    // newest first: +15 (latest), -10, +10  -> oldest first: +10, -10, +15
    const history = [{ points_delta: 15 }, { points_delta: -10 }, { points_delta: 10 }];
    expect(pointsTrend(25, history)).toEqual([10, 20, 10, 25]);
  });
  it('returns just the current total when there is no history', () => {
    expect(pointsTrend(0, [])).toEqual([0]);
  });
  it('replays the full history from 0 and never goes below 0 (matches the database trigger)', () => {
    // oldest first: -10 while at 0 points (stays 0), then +10
    expect(pointsTrend(10, [{ points_delta: 10 }, { points_delta: -10 }])).toEqual([0, 0, 10]);
    // a wrong rating at 0 points leaves the line flat instead of starting at 10
    expect(pointsTrend(0, [{ points_delta: -10 }])).toEqual([0, 0]);
  });
  it('works backwards from today\'s total when the history is cut off', () => {
    const history = Array.from({ length: 3 }, () => ({ points_delta: 10 })); // pretend the limit is 3
    expect(pointsTrend(100, history, 3)).toEqual([70, 80, 90, 100]);
  });
});