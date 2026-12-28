import type { ErrorRequestHandler, RequestHandler } from 'express';
import { config } from '../config.js';

export class HttpError extends Error {
  status: number;
  code?: string;
  expose: boolean;
  extra?: Record<string, unknown>; // safe, client-visible extras such as { resets_at }

  constructor(status: number, message: string, code?: string, extra?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.expose = true;
    this.extra = extra;
  }
}
export const bad = (message: string, status = 400, code?: string): never => { throw new HttpError(status, message, code); };
export const notFound = (what = 'Resource'): never => { throw new HttpError(404, `${what} not found`); };

/** Wrap an async route handler so rejections reach the error middleware (Express 4 does not do this). */
export const wrap = (fn: RequestHandler): RequestHandler => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

export const notFoundHandler: RequestHandler = (_req, res) => res.status(404).json({ error: 'Not found' });

// PostgreSQL / driver error codes -> safe HTTP answers (never leak SQL details to the client).
const PG = {
  '23505': [409, 'Already exists'],
  '23503': [400, 'Referenced item does not exist'],
  '23514': [400, 'A value is not allowed'],
  '23502': [400, 'A required value is missing'],
  '22P02': [400, 'Invalid id or value format'],
  '22003': [400, 'Number out of range'],
  '22001': [400, 'A value is too long'],
  '57014': [503, 'The database took too long to answer, please retry'],
  '53300': [503, 'Server is busy, please retry'],
};

// eslint-disable-next-line no-unused-vars
export const errorHandler: ErrorRequestHandler = (err: NodeJS.ErrnoException & { status?: number; statusCode?: number; expose?: boolean; type?: string; where?: string }, req, res, _next) => {
  let status = err.status || err.statusCode;
  let message = err.expose === true && err instanceof HttpError ? err.message : undefined;

  // body-parser / multer / driver errors carry internal wording: translate them, never echo them.
  if (err.type === 'entity.parse.failed') { status = 400; message = 'Invalid JSON body'; }
  else if (err.type === 'entity.too.large') { status = 413; message = 'Request body too large'; }
  else if (!(err instanceof HttpError)) {
    if (err.name === 'MulterError') {
      status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      message = err.code === 'LIMIT_FILE_SIZE' ? `File too large (max ${Math.round(config.limits.maxFileBytes / 1048576)} MB)` : 'Invalid upload';
    } else if (err.code && PG[err.code]) { [status, message] = PG[err.code]; }
    else if (status && status < 500) message = 'Request failed';
  };
  status = status || 500;
  if (status >= 500) {
    const pgContext = err.code === 'P0001'
      ? err.where?.match(/PL\/pgSQL function ([A-Za-z0-9_".]+)(?:\([^)\r\n]*\))? line (\d+) at ([A-Z_ ]+)/)
      : null;
    const context = pgContext ? `; db_context=${pgContext[1]} line ${pgContext[2]} at ${pgContext[3].trim()}` : '';
    console.error(`[error] request failed (${err.name || 'Error'}${err.code ? `; code=${err.code}` : ''}${context}${!config.isProd && err.message ? `; msg=${err.message}` : ''})`);
  }
  res.status(status).json({
    error: message || (status >= 500 ? 'Server error' : 'Request failed'),
    ...(err.code && err.expose ? { code: err.code } : {}),
    ...(err instanceof HttpError && err.extra ? err.extra : {}),
  });
}