import { one, query } from '../db.js';
import { bad } from '../middleware/errors.js';
import { DEFAULT_PREFERENCES, EXPLANATION_LEVELS, LANGUAGES, RESPONSE_STYLES, type AIPreferences } from './ai-prompt.js';

const pick = <T extends string>(value: unknown, allowed: readonly T[], name: string): T => {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) bad(`${name} must be one of: ${allowed.join(', ')}`);
  return value as T;
};

export function validatePreferences(input: any, base: AIPreferences = DEFAULT_PREFERENCES): AIPreferences {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) bad('Preferences must be an object');
  return {
    explanationLevel: input.explanationLevel === undefined ? base.explanationLevel : pick(input.explanationLevel, EXPLANATION_LEVELS, 'explanationLevel'),
    responseStyle: input.responseStyle === undefined ? base.responseStyle : pick(input.responseStyle, RESPONSE_STYLES, 'responseStyle'),
    preferredLanguage: input.preferredLanguage === undefined ? base.preferredLanguage : pick(input.preferredLanguage, LANGUAGES, 'preferredLanguage'),
  };
}

const fromRow = (r: any): AIPreferences => ({ explanationLevel: r.explanation_level, responseStyle: r.response_style, preferredLanguage: r.preferred_language });

export async function getPreferences(userId: string): Promise<AIPreferences> {
  const r = await one('SELECT explanation_level, response_style, preferred_language FROM ai_preferences WHERE user_id = $1', [userId]);
  return r ? fromRow(r) : { ...DEFAULT_PREFERENCES };
}

export async function updatePreferences(userId: string, patch: unknown): Promise<AIPreferences> {
  const next = validatePreferences(patch, await getPreferences(userId));
  await query(
    `INSERT INTO ai_preferences(user_id, explanation_level, response_style, preferred_language) VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id) DO UPDATE SET explanation_level = $2, response_style = $3, preferred_language = $4, updated_at = now()`,
    [userId, next.explanationLevel, next.responseStyle, next.preferredLanguage],
  );
  return next;
}

export async function resetPreferences(userId: string): Promise<AIPreferences> {
  await query('DELETE FROM ai_preferences WHERE user_id = $1', [userId]);
  return { ...DEFAULT_PREFERENCES };
}