/* What I have already seen, so unread dots and the Messages badge clear at once
   instead of waiting for the next poll. */
export const CHAT_READ_EVENT = 'studypath:chat-read';

const seen = new Map<string, number>();

export function markChatRead(me: string, partner: string, at: string) {
  const time = new Date(at).getTime();
  const key = `${me}|${partner}`;
  if (!time || (seen.get(key) ?? 0) >= time) return;
  seen.set(key, time);
  window.dispatchEvent(new Event(CHAT_READ_EVENT));
}

export function isUnread(me: string, chat: { partner_id: string; unread?: boolean; created_at: string }) {
  return !!chat.unread && (seen.get(`${me}|${chat.partner_id}`) ?? 0) < new Date(chat.created_at).getTime();
}