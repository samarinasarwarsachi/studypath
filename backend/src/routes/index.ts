import { Router } from 'express';
import { makeAuthMiddleware } from '../middleware/auth.js';
import authRoutes from './auth.js';
import meRoutes from './me.js';
import discussionRoutes from './discussion.js';
import courseRoutes from './courses.js';
import qaRoutes from './qa.js';
import playlistFolderRoutes from './playlist-folders.js';
import aiRoutes from './ai.js';
import resourceRoutes from './resources.js';
import rankingRoutes from './ranking.js';
import messageRoutes from './messages.js';
import gifRoutes from './gifs.js';
import toolkitRoutes from './toolkit.js';
import adminRoutes from './admin.js';
import { ping } from '../db.js';
import { wrap } from '../middleware/errors.js';
import publicRoutes from './public.js';
import profileRoutes from './profiles.js';
import storageRoutes from './storage.js';
import type { AppDependencies } from '../types/app.js';

export default function buildRouter(deps: AppDependencies) {
  const { requireAuth, requireAdmin } = makeAuthMiddleware(deps.auth);
  const api = Router();

  api.get('/health', (_req, res) => res.json({ ok: true }));
  api.get('/health/db', wrap(async (_req, res) => { await ping(); res.json({ ok: true }); }));

  api.use(publicRoutes({ rows: deps.publicRows })); // public landing data
  api.use(authRoutes(deps));              // public: register, verify, login, refresh, forgot, reset

  api.use(requireAuth);                   // everything below needs a valid Supabase session
  api.use(storageRoutes(deps));
  api.use(meRoutes(deps));
  api.use(profileRoutes(deps));
  api.use(courseRoutes());
    api.use(discussionRoutes(deps));
  api.use(qaRoutes(deps));
  api.use(playlistFolderRoutes());
  api.use(aiRoutes());
  api.use(resourceRoutes(deps));
  api.use(rankingRoutes());
  api.use(messageRoutes(deps));
  api.use(gifRoutes());
  api.use(toolkitRoutes(deps));
  api.use('/admin', requireAdmin, adminRoutes());
  return api;
}