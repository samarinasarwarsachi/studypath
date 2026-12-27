import express from 'express';
import { randomUUID } from 'node:crypto';
import { createHmac, timingSafeEqual } from 'node:crypto';
import cors from 'cors';
import helmet from 'helmet';
import { config } from './config.js';
import buildRouter from './routes/index.js';
import { errorHandler, notFoundHandler, wrap } from './middleware/errors.js';
import type { AppDependencies } from './types/app.js';
import { one } from './db.js';

/** Builds the Express app. `deps` = { auth, storage } so tests can inject fakes. */
export function createApp(deps: AppDependencies) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.use(helmet());
  app.use(cors({
    origin(origin, cb) {
      // no Origin header = curl / server-to-server; browsers must be on the allow-list
      if (!origin || config.corsOrigins.includes(origin)) return cb(null, true);
      cb(null, false);
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['Authorization', 'Content-Type', 'X-Request-ID', 'Idempotency-Key'],
    maxAge: 600,
  }));
  app.use('/api/ai/stream', (req, res, next) => {
    if (!config.ai.perfLogging) return next();
    const suppliedId = req.get('x-request-id') || '';
    const requestId = /^[a-zA-Z0-9._-]{1,100}$/.test(suppliedId)
      ? suppliedId
      : randomUUID();
    const perf = {
      requestId,
      requestStartedAt: new Date().toISOString(),
      startedAt: performance.now(),
      stages: {} as Record<string, number>,
    };
    res.locals.aiPerf = perf;
    res.setHeader('X-Request-ID', requestId);
    res.once('finish', () => {
      console.info('[ai-perf]', JSON.stringify({
        request_id: requestId,
        request_started_at: perf.requestStartedAt,
        ...perf.stages,
        request_total_ms: Math.round((performance.now() - perf.startedAt) * 10) / 10,
        status: res.statusCode,
      }));
    });
    next();
  });
  app.use(express.json({ limit: '1mb' }));
  app.post('/api/storage/delivery-authorize/:id', wrap(async (req, res) => {
    const fileId = Number(req.params.id);
    const token = typeof req.body?.t === 'string' ? req.body.t : '';
    if (!config.cloudflare.fileSigningSecret
      || !Number.isSafeInteger(fileId)
      || fileId <= 0
      || !token.includes('.')) {
      res.status(401).json({ authorized: false });
      return;
    }
    const [payloadEncoded, signatureEncoded] = token.split('.', 2);
    let payload: { fileId: number; subject?: string; key: string; expires: number };
    try {
      payload = JSON.parse(Buffer.from(payloadEncoded, 'base64url').toString('utf8'));
    } catch {
      res.status(401).json({ authorized: false });
      return;
    }
    const expected = createHmac('sha256', config.cloudflare.fileSigningSecret)
      .update(payloadEncoded)
      .digest();
    let supplied: Buffer;
    try {
      supplied = Buffer.from(signatureEncoded, 'base64url');
    } catch {
      res.status(401).json({ authorized: false });
      return;
    }
    if (supplied.length !== expected.length
      || !timingSafeEqual(supplied, expected)
      || payload.fileId !== fileId
      || !Number.isSafeInteger(payload.expires)
      || payload.expires <= Math.floor(Date.now() / 1000)
      || typeof payload.key !== 'string'
      || payload.key.length < 1
      || payload.key.length > 2048
      || typeof payload.subject !== 'string'
      || !/^[0-9a-f-]{36}$/i.test(payload.subject)) {
      res.status(401).json({ authorized: false });
      return;
    }
    const file = await one(`
      select f.id, f.owner_id, f.storage_key
        from public.files f
       where f.id=$1
         and f.deleted_at is null
         and f.status='ready'
         and f.storage_provider='b2'
         and f.storage_key=$2
         and exists (
           select 1 from public.storage_account_deletion d
            where d.user_id=$3 and d.state='inactive'
         )
         and (
           f.owner_id=$3
           or exists (
             select 1 from public.user_resources ur
             where ur.file_id=f.id and ur.user_id=$3
           )
           or exists (
             select 1 from public.notes n
             join public.note_collections c on c.id=n.collection_id
             where n.file_id=f.id and c.user_id=$3
           )
           or exists (
             select 1 from public.messages m
             join public.conversations c on c.id=m.conversation_id
             where m.file_id=f.id and not m.is_removed
               and $3 in (c.user_low_id,c.user_high_id)
               and not exists (
                 select 1 from public.blocks b
                  where (b.blocker_id=$3 and b.blocked_id=case when c.user_low_id=$3 then c.user_high_id else c.user_low_id end)
                     or (b.blocked_id=$3 and b.blocker_id=case when c.user_low_id=$3 then c.user_high_id else c.user_low_id end)
               )
           )
                      or exists (
             select 1 from public.questions q
              where q.attachment_file_id=f.id and not q.is_removed
           )
           or exists (
             select 1 from public.user_profiles up
             join public.users u on u.id = up.user_id
             where up.avatar_file_id=f.id and u.status='active'
               and not exists (
                 select 1 from public.blocks b
                  where (b.blocker_id=$3 and b.blocked_id=up.user_id)
                     or (b.blocked_id=$3 and b.blocker_id=up.user_id)
               )
           )
         )
    `, [fileId, payload.key, payload.subject]);
    if (!file) {
      res.status(401).json({ authorized: false });
      return;
    }
    res.json({ authorized: true, fileId: file.id });
  }));
  app.use('/api', buildRouter(deps));
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
