
import { config } from '../config.js';

/**
 * Membership scoring (proposal section 4.8). Pure function so every tier transition is unit-testable.
 * accuracy: 'right' | 'wrong'; responseSeconds: time from accepting to sending the file;
 * capped: pair limit reached (R13).
 */
export type ScoringRules = Omit<
  typeof config.membership,
  'pairCap' | 'pairWindowDays'
>;

export function scoreRequest(
  accuracy: 'right' | 'wrong',
  responseSeconds: number,
  m: ScoringRules = config.membership,
  capped = false,
) {
  // Record accuracy but do not move points when the pair limit is reached.
  if (capped) {
    return { accuracyPoints: 0, speedBonus: 0, pointsDelta: 0 };
  }

  const accuracyPoints =
    accuracy === 'right' ? m.rightPoints : m.wrongPoints;

  let speedBonus = 0;

  if (accuracy === 'right') {
    if (responseSeconds <= m.fastSeconds) {
      speedBonus = m.fastBonus;
    } else if (responseSeconds <= m.slowSeconds) {
      speedBonus = m.slowBonus;
    }
  }

  return {
    accuracyPoints,
    speedBonus,
    pointsDelta: accuracyPoints + speedBonus,
  };
}

export type Tier = { name: string; min_points: number };

/**
 * Where a member stands on the tier ladder. Pure function (unit-tested).
 * tiers: [{ name, min_points }] in any order; points: current membership points.
 */
export function tierProgress(points: number, tiers: Tier[]) {
  const sorted = [...tiers].sort((a, b) => a.min_points - b.min_points);

  if (!sorted.length) {
    return {
      current: null,
      next: null,
      pointsToNext: 0,
      percent: 100,
    };
  }

  let current = sorted[0];

  for (const tier of sorted) {
    if (points >= tier.min_points) current = tier;
  }

  const next = sorted.find((tier) => tier.min_points > points) ?? null;
  const span = next ? next.min_points - current.min_points : 0;

  return {
    current: current.name,
    next: next ? next.name : null,
    pointsToNext: next ? next.min_points - points : 0,
    percent: next
      ? Math.max(
          0,
          Math.min(
            100,
            Math.round(((points - current.min_points) / span) * 100),
          ),
        )
      : 100,
  };
}
