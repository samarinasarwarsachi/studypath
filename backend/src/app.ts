import express from 'express';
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
    allowedHeaders: ['Authorization', 'Content-Type'],
    maxAge: 600,
  }));
  app.use(express.json({ limit: '1mb' }));
  app.use('/api', buildRouter(deps));
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
