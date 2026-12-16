// PATH: StudyPath/frontend/src/icons.tsx  (new file)
import React from 'react';

/* One small set of line icons used instead of emoji, so every page looks the same on every device.
   They use currentColor, so they follow the text colour of the button they sit in. */
const P: Record<string, string> = {
  search: 'M11 4a7 7 0 1 0 4.2 12.6l4.1 4.1 1.4-1.4-4.1-4.1A7 7 0 0 0 11 4Zm0 2a5 5 0 1 1 0 10 5 5 0 0 1 0-10Z',
  star: 'm12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9L12 3Z',
  clip: 'M16.5 6.5v9a4.5 4.5 0 0 1-9 0V5.8a3 3 0 0 1 6 0v8.7a1.5 1.5 0 0 1-3 0V7h-1.5v7.5a3 3 0 0 0 6 0V5.8a4.5 4.5 0 0 0-9 0v9.7a6 6 0 0 0 12 0v-9h-1.5Z',
  book: 'M5 3h12a2 2 0 0 1 2 2v14H7a2 2 0 0 0-2 2V3Zm2 2v11h10V5H7Zm0 13.2V19h10v-.8',
  x: 'M6.4 5 12 10.6 17.6 5 19 6.4 13.4 12 19 17.6 17.6 19 12 13.4 6.4 19 5 17.6 10.6 12 5 6.4 6.4 5Z',
  check: 'm9.5 16.2-3.7-3.7-1.4 1.4 5.1 5.1 10-10-1.4-1.4-8.6 8.6Z',
  mic: 'M12 14a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v5a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.9V21h2v-3.1A7 7 0 0 0 19 11h-2Z',
  smile: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm0 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16Zm-3.5-9.5a1.25 1.25 0 1 0 0-2.5 1.25 1.25 0 0 0 0 2.5Zm7 0a1.25 1.25 0 1 0 0-2.5 1.25 1.25 0 0 0 0 2.5ZM12 17.5a5 5 0 0 0 4.6-3h-9.2a5 5 0 0 0 4.6 3Z',
  gif: 'M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Zm0 2v10h16V7H4Zm3.5 2.2c1 0 1.6.3 2 .7l-.7.8c-.3-.3-.7-.5-1.2-.5-1 0-1.6.7-1.6 1.8s.6 1.8 1.6 1.8c.4 0 .8-.1 1-.3v-.7H7.5v-1h2.7v2.2c-.5.5-1.3.8-2.2.8-1.6 0-2.7-1.1-2.7-2.8s1.1-2.8 2.7-2.8ZM11 9.3h1.1v5.4H11V9.3Zm2.6 0h3.5v1h-2.4v1.1h2v1h-2v2.3h-1.1V9.3Z',
  image: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm0 2v9.6l3.5-3.5 3 3 4-4.6 3.5 4V5H5Zm0 14h14v-1.4l-3.5-4-4 4.6-3-3L5 17.4V19Zm10-11.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Z',
  folder: 'M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6Zm2 0v11h14V8h-8.8l-2-2H5Z',
  note: 'M6 2h9l5 5v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Zm8 1.5V8h4.5L14 3.5ZM7 12h10v1.5H7V12Zm0 3.5h10V17H7v-1.5Z',
  flask: 'M9 2h6v2h-1v5.6l5.4 9A2 2 0 0 1 17.7 22H6.3a2 2 0 0 1-1.7-3.4L10 9.6V4H9V2Zm3 9.4L8.6 17h6.8L12 11.4Z',
  pen: 'm3 17.25 11.06-11.06 3.75 3.75L6.75 21H3v-3.75ZM15.1 4.15l1.6-1.6a1.5 1.5 0 0 1 2.1 0l1.65 1.65a1.5 1.5 0 0 1 0 2.1l-1.6 1.6-3.75-3.75Z',
  block: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20ZM4 12a8 8 0 0 1 12.9-6.3L5.7 16.9A8 8 0 0 1 4 12Zm8 8a8 8 0 0 1-4.9-1.7L18.3 7.1A8 8 0 0 1 12 20Z',
  users: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm7 0a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM9 13c-3 0-7 1.5-7 4.5V20h14v-2.5C16 14.5 12 13 9 13Zm7.2.1c2.9.4 5.8 1.8 5.8 4.4V20h-4v-2.5c0-1.7-.7-3.1-1.8-4.4Z',
  inbox: 'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm0 2v8h4l1 2h6l1-2h4V6H4Z',
  chat: 'M4 3h16a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 1-2Zm1 2v11.2L7.2 15H20V5H5Z',
  lock: 'M17 9h-1V7a4 4 0 0 0-8 0v2H7a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2ZM10 7a2 2 0 0 1 4 0v2h-4V7Z',
  play: 'M8 5v14l11-7L8 5Z',
  pause: 'M6 5h4v14H6V5Zm8 0h4v14h-4V5Z',
  trash: 'M9 3h6l1 2h4v2H4V5h4l1-2Zm-3 6h12l-1 12H7L6 9Z',
  send: 'M3.4 20.4 21 12 3.4 3.6 3.3 10l12.6 2-12.6 2 .1 6.4Z',
  thumb: 'M2 21h4V9H2v12Zm20-11a2 2 0 0 0-2-2h-6.3l1-4.6v-.3c0-.4-.2-.8-.4-1.1L13.2 1 6.6 7.6C6.2 8 6 8.5 6 9v10a2 2 0 0 0 2 2h9c.8 0 1.5-.5 1.8-1.2l3-7c.1-.3.2-.5.2-.8v-2Z',
  down: 'M7.4 8.6 12 13.2l4.6-4.6L18 10l-6 6-6-6 1.4-1.4Z',
};

export type IconName = keyof typeof P;
export function Icon({ n, s = 18, className }: { n: IconName; s?: number; className?: string }) {
  return (
    <svg className={className} width={s} height={s} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
      <path d={P[n]} />
    </svg>
  );
}