import { Router } from 'express';
import { AppError } from '@devdeck/shared';
import type { AppContext } from '../context.js';
import { asyncHandler, param, requireConfirmation, requireString } from '../http.js';
import { requireProjectRole, requireUser } from '../auth/middleware.js';
import { getRollout, listRollouts, rolloutDto, startRollout } from '../services/rollout.js';

/** „Ausrollen“: PC pushen → Pull Request → mergen → Server holt Stand und deployt – ein Knopf (Maintainer). */
export function rolloutRoutes(ctx: AppContext): Router {
  const { db } = ctx;
  const router = Router();
  router.use(requireUser(db));

  router.get(
    '/projects/:projectId/rollouts',
    requireProjectRole(db, 'viewer'),
    asyncHandler(async (req, res) => {
      res.json({ data: listRollouts(db, req.project!.id).map(rolloutDto) });
    }),
  );

  router.get(
    '/projects/:projectId/rollouts/:id',
    requireProjectRole(db, 'viewer'),
    asyncHandler(async (req, res) => {
      const row = getRollout(db, param(req, 'id')!);
      if (!row || row.project_id !== req.project!.id) throw new AppError('NOT_FOUND', 'Lauf nicht gefunden');
      res.json({ data: rolloutDto(row) });
    }),
  );

  router.post(
    '/projects/:projectId/rollouts',
    requireProjectRole(db, 'maintainer'),
    asyncHandler(async (req, res) => {
      requireConfirmation(req.body);
      const title = typeof req.body?.title === 'string' && req.body.title.trim() ? req.body.title.trim().slice(0, 200) : null;
      const row = startRollout(ctx, req.project!.id, req.user!.id, req.user!.email, {
        sourceWorkspaceId: requireString(req.body, 'source_workspace_id'),
        targetWorkspaceId: requireString(req.body, 'target_workspace_id'),
        title,
        deploy: req.body?.deploy !== false,
        waitForChecks: req.body?.wait_for_checks !== false,
      });
      res.status(202).json({ data: rolloutDto(row) });
    }),
  );

  return router;
}
