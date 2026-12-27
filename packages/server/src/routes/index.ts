import { Router } from 'express';
import type { AppContext } from '../context.js';
import { requireUser } from '../auth/middleware.js';
import { authRoutes } from './auth.js';
import { userRoutes } from './users.js';
import { projectRoutes } from './projects.js';
import { taskRoutes } from './tasks.js';
import { auditRoutes } from './audit.js';
import { machineRoutes } from './machines.js';
import { machineCommandRoutes } from './machineCommands.js';
import { remoteRoutes } from './remote.js';
import { agentRoutes } from './agent.js';
import { machineProjectRoutes } from './machineProjects.js';
import { workspaceRoutes } from './workspaces.js';
import { sessionRoutes } from './sessions.js';
import { vaultRoutes } from './vault.js';
import { knowledgeRoutes } from './knowledge.js';
import { connectorRoutes } from './connectors.js';
import { alertRoutes } from './alerts.js';
import { systemRoutes } from './system.js';
import { architectureRoutes } from './architecture.js';
import { backupRoutes } from './backups.js';
import { projectBackupRoutes } from './projectBackups.js';
import { monitoringRoutes } from './monitoring.js';
import { dashboardRoutes } from './dashboard.js';
import { projectAppRoutes } from './projectApps.js';
import { rolloutRoutes } from './rollouts.js';

/** Alle authentifizierten DevDeck-API-Router unter /api montieren. */
export function apiRoutes(ctx: AppContext): Router {
  const { db } = ctx;
  const router = Router();

  router.use('/auth', authRoutes(ctx));
  router.use('/users', requireUser(db), userRoutes(ctx));
  router.use('/projects', requireUser(db), projectRoutes(ctx));
  router.use('/', machineProjectRoutes(ctx));
  router.use('/machines', machineRoutes(ctx));
  router.use('/machines', remoteRoutes(ctx));
  router.use('/machines', machineCommandRoutes(ctx));
  router.use('/alerts', alertRoutes(ctx));
  router.use('/audit', requireUser(db), auditRoutes(ctx));
  // Agent-Protokoll: eigene Auth (Maschinen-Token), keine Browser-Session
  router.use('/agent', agentRoutes(ctx));
  // Workspace/Task/Session/Vault-Routen auf '/' gemountet (Projekte kommen in den Routen selbst)
  router.use('/', workspaceRoutes(ctx));
  router.use('/', taskRoutes(ctx));
  router.use('/', sessionRoutes(ctx));
  router.use('/', vaultRoutes(ctx));
  router.use('/', knowledgeRoutes(ctx));
  router.use('/', connectorRoutes(ctx));
  router.use('/', architectureRoutes(ctx));
  router.use('/', monitoringRoutes(ctx));
  router.use('/', dashboardRoutes(ctx));
  router.use('/', projectAppRoutes(ctx));
  router.use('/', rolloutRoutes(ctx));
  // Projekt-Backups vor den Admin-only-System-Backups mounten (deren Router verlangt Admin für alles dahinter)
  router.use('/', projectBackupRoutes(ctx));
  router.use('/', backupRoutes(ctx));
  router.use('/', systemRoutes(ctx));

  return router;
}
