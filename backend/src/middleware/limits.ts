import rateLimit from 'express-rate-limit';
import { config } from '../config.js';

export const byIp = req => req.ip;
export const byUser = req => req.user?.id || req.ip;
export const byIpAndEmail = req => `${req.ip}|${String(req.body?.email || '').trim().toLowerCase()}`;

/** Fixed-window limiter. Disabled under NODE_ENV=test so integration tests are deterministic. */
export const limit = ({ max, windowMs = 60 * 60 * 1000, key = byIp }) =>
  rateLimit({
    windowMs,
    max,
    keyGenerator: key,
    standardHeaders: true,
    legacyHeaders: false,
    validate: false,
    skip: () => config.isTest,
    message: { error: 'Too many requests, please slow down and try again later', code: 'RATE_LIMIT' },
  });
