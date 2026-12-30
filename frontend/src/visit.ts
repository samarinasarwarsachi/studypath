/* When this visit started. Kept per tab: a reload continues the visit; a new tab or signing out starts another one. */
import { SESSION_CLEARED_EVENT } from './api';

const KEY = 'studypath:visit-started';
let started = Date.now();
const begin = () => {
  started = Date.now();
  try { sessionStorage.setItem(KEY, String(started)); } catch { /* storage blocked: counted from the page load */ }
};
try {
  const saved = Number(sessionStorage.getItem(KEY));
  if (saved > 0 && saved <= started) started = saved;
  else begin();
} catch { /* storage blocked: counted from the page load */ }
window.addEventListener(SESSION_CLEARED_EVENT, begin);

/** Seconds since the visit started. A length of time, so a wrong clock on the device does not matter. */
export const visitSeconds = () => Math.ceil((Date.now() - started) / 1000);
