import express from 'express';
import { randomUUID } from 'node:crypto';
import cors from 'cors';
import helmet from 'helmet';
import { config } from './config.js';
import buildRouter from './routes/index.js';
import { errorHandler, notFoundHandler } from './middleware/errors.js';
import type { AppDependencies } from './types/app.js';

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
    allowedHeaders: ['Authorization', 'Content-Type', 'X-Request-ID'],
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
  app.use('/api', buildRouter(deps));
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
