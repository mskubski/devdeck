import { Router } from 'express';
import type { AppContext } from '../context.js';
import { asyncHandler } from '../http.js';
import { requireUser } from '../auth/middleware.js';
import { buildDashboard } from '../services/dashboard.js';

/** Dashboard (Startseite): rechtegerechte Übersicht über Projekte, Maschinen, Backups und Monitoring. */
export function dashboardRoutes(ctx: AppContext): Router {
  const router = Router();
  router.use(requireUser(ctx.db));

  router.get(
    '/dashboard',
    asyncHandler(async (req, res) => {
      res.json({ data: buildDashboard(ctx, req.user!) });
    }),
  );

  return router;
}
