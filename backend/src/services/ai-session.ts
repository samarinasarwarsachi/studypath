import type { TeachingMode } from './ai-prompt.js';

export type SessionState = { mode: TeachingMode; anchorId: number | null; turns: number };
export type SessionPlan = { active: boolean; startsNew: boolean; turns: number };

const FOLLOW_UP = /\b(hint|clue|stuck|next|more|another|again|still|don'?t (get|understand)|confus\w*|solution|answer|show|reveal|give up|explain (it|that))\b|ইঙ্গিত|সূত্র|আরেক|আরও|বুঝ|সমাধান|উত্তর/i;
const FOLLOW_UP_MAX_CHARS = 200;

export const looksLikeHintFollowUp = (question: string) => question.trim().length <= FOLLOW_UP_MAX_CHARS && FOLLOW_UP.test(question);

/** learn/code: no session. practice: every message in the same mode continues it.
 *  hint: a short follow-up continues the problem, anything else is a NEW problem. Switching mode starts fresh. */
export function planSession(prev: SessionState, mode: TeachingMode, question: string): SessionPlan {
  if (mode !== 'hint' && mode !== 'practice') return { active: false, startsNew: false, turns: 0 };
  const continuing = prev.anchorId !== null && prev.mode === mode && (mode === 'practice' || looksLikeHintFollowUp(question));
  return { active: true, startsNew: !continuing, turns: continuing ? prev.turns : 0 };
}