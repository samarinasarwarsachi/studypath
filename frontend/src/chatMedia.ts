// PATH: StudyPath/frontend/src/chatMedia.ts  (new file)
// Small helpers for GIFs, emoji-only messages and voice messages in the chat.

/** A GIF travels as a normal text message: "::gif::<link>". The server only accepts GIPHY links. */
export const GIF_PREFIX = '::gif::';
export const gifBody = (url: string) => GIF_PREFIX + url;
export const gifUrlOf = (body?: string | null): string =>
  body && body.startsWith(GIF_PREFIX) ? body.slice(GIF_PREFIX.length).trim() : '';

/** True when a message is only 1 to 3 emoji (shown big, without a bubble, like Messenger). */
export const isEmojiOnly = (body?: string | null): boolean => {
  const t = (body || '').trim();
  if (!t || t.length > 24) return false;
  try {
    const re = /^(?:\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}])*\s*){1,3}$/u;
    return re.test(t);
  } catch {
    return false;
  }
};

/* ---- voice messages ---- */
export const MAX_VOICE_SECONDS = 300;

/** The best recording format this browser can make (Chrome / Firefox: webm or ogg, Safari: mp4). */
export const pickRecorderMime = (): string => {
  const list = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/ogg'];
  const MR = (window as any).MediaRecorder;
  if (!MR) return '';
  return list.find((t) => MR.isTypeSupported?.(t)) || '';
};
export const extForMime = (mime: string) =>
  /mp4/.test(mime) ? 'm4a' : /ogg/.test(mime) ? 'ogg' : 'webm';

/** The length is stored in the file name ("voice_12s.webm"): browsers cannot read the length of a live recording. */
export const voiceFileName = (seconds: number, mime: string) =>
  `voice_${Math.max(1, Math.round(seconds))}s.${extForMime(mime)}`;
export const isVoiceName = (name?: string | null) => /^voice_\d+s\.(webm|ogg|m4a)$/i.test(name || '');
export const voiceSecondsOf = (name?: string | null): number => {
  const m = /^voice_(\d+)s\./i.exec(name || '');
  return m ? Number(m[1]) : 0;
};
export const mmss = (s: number) => {
  const t = Math.max(0, Math.round(s));
  return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0');
};