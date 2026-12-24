import nodemailer from 'nodemailer';
import { config } from '../config.js';

const { host, port, user, pass, from, onlyTo } = config.mail;
const transport = host && user && pass
  ? nodemailer.createTransport({ host, port, secure: port === 465, auth: { user, pass } })
  : null;

/** Sends a plain-text e-mail. Returns false (and sends nothing) when e-mail is not configured or the address is filtered out. */
export async function sendMail(to: string, subject: string, text: string): Promise<boolean> {
  if (!transport) return false;
  if (onlyTo.length && !onlyTo.includes(to.toLowerCase())) return false;
  await transport.sendMail({ from, to, subject, text });
  return true;
}