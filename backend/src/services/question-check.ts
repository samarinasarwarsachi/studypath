import { one, rows, query } from '../db.js';
import { askAi } from './youtube.js';
import { config } from '../config.js';
import { HttpError } from '../middleware/errors.js';

export const NOT_A_QUESTION = 'This was flagged as not a study question, so it was not added to Q&A.';

/** true: a study question. false: something else. null: the AI could not be reached. */
export async function checkQuestion(text: string): Promise<boolean | null> {
  if (!config.courseAi.key) return true; // no moderation key: publish instead of holding it forever
  const reply = await askAi('You moderate a lecture Q&A board. Reply only YES if the text is a genuine question or doubt about studying or the lecture, otherwise (chat, praise, spam, insults, advertising) only NO.', text);
  if (reply === null) return null;
  return !/^no\b/i.test(reply);
}

export const NOT_AN_ANSWER = 'This was not posted: it does not correctly answer the question for this course and lecture. Check it and try again.';

/**
 * Rejects useless or wrong answers to lecture questions, judged in the subject of the lecture
 * (e.g. "scheduling" in Operating Systems). If the AI cannot be reached, the answer is allowed.
 */
export async function assertUsefulAnswer(questionId: number, answer: string) {
  const asked = await one(
    `select q.body as question, c.title as course, p.title as playlist, pv.title as lecture
       from questions q
       join playlists p on p.id = q.playlist_id
       join courses c on c.id = p.course_id
       left join playlist_videos pv on pv.playlist_id = q.playlist_id and pv.video_id = q.video_id
      where q.id = $1 and q.video_id is not null and not q.is_removed`, [questionId]);
  if (!asked) return;
  const reply = await askAi('You check answers on a student Q&A board. You get JSON with course, playlist, lecture, question and answer. Interpret every term of the question in the sense it has in that course and lecture, not its everyday meaning. Reply only NO if the answer does not try to answer, or is wrong or only gives a general non-subject meaning in that context. Reply only YES if it is correct in that context, even if short or incomplete.', JSON.stringify({ ...asked, answer }));
  if (/^no\b/i.test(reply ?? '')) throw new HttpError(422, NOT_AN_ANSWER, 'NOT_AN_ANSWER');
}

/** Background job: check questions that could not be checked when they were posted. */
export async function checkPendingQuestions() {
  const waiting = await rows('select id, author_id, body from questions where awaiting_check order by id limit 20');
  for (const q of waiting) {
    const verdict = await checkQuestion(q.body);
    if (verdict === null) return;
    if (verdict) {
      await query('update questions set is_removed = false, awaiting_check = false where id = $1', [q.id]);
      continue;
    }
    await query(`insert into notifications(user_id, type, message) values ($1,'report_outcome',$2)`,
      [q.author_id, `${NOT_A_QUESTION} You wrote: “${q.body.slice(0, 100)}”`]);
    await query('delete from questions where id = $1', [q.id]);
  }
}
