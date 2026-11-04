import { config } from '../config.js';

/**
 * Membership scoring (proposal section 4.8). Pure function so every tier transition is unit-testable.
 * accuracy: 'right' | 'wrong';  responseSeconds: time from accepting to sending the file.
 */
export function scoreRequest(accuracy, responseSeconds, m = config.membership) {
  const accuracyPoints = accuracy === 'right' ? m.rightPoints : m.wrongPoints;
  let speedBonus = 0;
  if (accuracy === 'right') {
    if (responseSeconds <= m.fastSeconds) speedBonus = m.fastBonus;
    else if (responseSeconds <= m.slowSeconds) speedBonus = m.slowBonus;
  }
  return { accuracyPoints, speedBonus, pointsDelta: accuracyPoints + speedBonus };
}
