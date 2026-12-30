import { randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import {
  AppError, ENVIRONMENTS, GIT_PROVIDERS, agentSupportsAction, gitRepoUrl, parseGitRepo, compareVersions, isEnvironment, isSecretMode, projectRoleAtLeast,
  type Environment, type MachineProjectDto, type MachineWorkspaceDto, type ProjectRole, type SecretDeliveryState, type SecretMode,
} from '@devdeck/shared';
import type { AppContext } from '../context.js';
import { assertMachineUsable, getProjectMembership, requireProjectRole, requireUser } from '../auth/middleware.js';
import { asyncHandler, clientIp, optionalString, param, requireConfirmation } from '../http.js';
import { audit } from '../services/audit.js';
import { assertInsideMachineRoot, comparablePath, pathFor } from '../services/machinePaths.js';
import { passwordGate } from '../services/passwordGate.js';
import { enqueueCommand } from '../services/provisioning.js';
import { OFFLINE_TTL_SECONDS, enqueueSecretRefresh, gitConnector, ownerRole, type SecretWorkspace } from '../services/workspaceSecrets.js';
import { validBranchName } from './workspaces.js';

interface MachineRow {
  id: string;
  name: string;
  platform: string;
  owner_user_id: string;
  workspace_root: string | null;
  agent_version: string | null;
  agent_status: string;
  revoked_at: string | null;
}

interface WorkspaceRow extends SecretWorkspace {
  branch: string | null;
  repo_remote: string | null;
  status: MachineWorkspaceDto['status'];
  last_sync_at: string | null;
  secrets_state_json: string | null;
}

interface SecretSettings {
  mode: SecretMode;
  environment: Environment;
  gitAccess: boolean;
}

const parse = <T>(json: string | null): T | null => (json ? (JSON.parse(json) as T) : null);

/** Projekte je Maschine: auswählen, einrichten und festlegen, wie ihre Secrets dort ankommen. */
export function machineProjectRoutes(ctx: AppContext): Router {
  const { db } = ctx;
  const router = Router();
  const signedIn = requireUser(db);
  const confirmPassword = passwordGate(db, (req) => log(req, 'workspace.secrets.approve', 'denied', null, { reason: 'Passwort falsch' }));

  function log(req: Request, action: string, result: 'success' | 'denied', ws: { id: string; project_id: string; machine_id: string | null } | null, detail: Record<string, unknown>): void {
    audit(db, {
      actor_type: 'user', actor_id: req.user!.id, actor_label: req.user!.email, action, project_id: ws?.project_id, machine_id: ws?.machine_id,
      target_type: 'workspace', target_id: ws?.id, result, detail, ip: clientIp(req),
    });
  }

  function loadMachine(id: string): MachineRow {
    const row = db.get<MachineRow>('SELECT id, name, platform, owner_user_id, workspace_root, agent_version, agent_status, revoked_at FROM machines WHERE id = ?', id);
    if (!row) throw new AppError('NOT_FOUND', 'Maschine nicht gefunden');
    return row;
  }

  function assertSupported(m: MachineRow): void {
    if (m.revoked_at) throw new AppError('AGENT_OFFLINE', 'Maschine ist widerrufen');
    if (!agentSupportsAction(m.agent_version, 'env.refresh')) {
      throw new AppError('VALIDATION', `Der Agent auf „${m.name}“ kennt diese Funktion noch nicht (Version ${m.agent_version ?? 'unbekannt'}, nötig ist 0.24.0). Bitte zuerst den Agent aktualisieren.`);
    }
  }

  /** GitLab-Token kennt erst Agent 0.24.1. */
  function assertGitSupported(m: MachineRow, projectId: string, gitAccess: boolean): void {
    if (gitAccess && gitConnector(db, projectId)?.provider === 'gitlab' && compareVersions(m.agent_version ?? '0.0.0', '0.24.1') < 0) {
      throw new AppError('VALIDATION', `Für das GitLab-Token braucht „${m.name}“ den Agent 0.24.1 (jetzt ${m.agent_version ?? 'unbekannt'}). Bitte zuerst den Agent aktualisieren.`);
    }
  }

  function loadWorkspace(req: Request): { ws: WorkspaceRow; role: ProjectRole } {
    const ws = db.get<WorkspaceRow>('SELECT * FROM workspaces WHERE id = ? AND project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)', param(req, 'id')!);
    if (!ws) throw new AppError('NOT_FOUND', 'Workspace nicht gefunden');
    const role = getProjectMembership(db, ws.project_id, req.user!.id) ?? (req.user!.system_role === 'admin' ? 'owner' : null);
    if (!role) throw new AppError('FORBIDDEN', 'Kein Zugriff auf diesen Workspace');
    return { ws, role };
  }

  /**
   * Freigabe prüfen. Entwicklungs-Secrets und das Git-Token: ab Maintainer. staging/production: Owner oder Admin mit eigenem Passwort.
   * false = Antwort ist schon gesendet (zu viele Fehlversuche).
   */
  function authorize(req: Request, res: Response, role: ProjectRole, next: SecretSettings, before: SecretSettings | null): boolean {
    const releases = next.mode !== 'none';
    if ((releases || next.gitAccess) && !projectRoleAtLeast(role, 'maintainer')) {
      throw new AppError('FORBIDDEN', 'Secrets und Git-Zugriff für eine Maschine dürfen nur Maintainer, Owner oder Admins freigeben');
    }
    if (!releases || next.environment === 'development') return true;
    if (before && before.mode === next.mode && before.environment === next.environment) return true;
    if (role !== 'owner' && req.user!.system_role !== 'admin') {
      throw new AppError('FORBIDDEN', `Secrets für ${next.environment} dürfen nur Owner oder Admins freigeben`);
    }
    return confirmPassword(req, res);
  }

  function readSettings(body: Record<string, unknown> | undefined): SecretSettings {
    const mode = body?.secret_mode ?? 'none';
    const environment = body?.secret_environment ?? 'development';
    if (!isSecretMode(mode)) throw new AppError('VALIDATION', 'secret_mode ist ungültig');
    if (!isEnvironment(environment)) throw new AppError('VALIDATION', 'secret_environment ist ungültig');
    return { mode, environment, gitAccess: body?.git_access === true };
  }

  function enqueueSetup(machine: MachineRow, ws: { id: string; project_id: string; local_path: string; branch: string | null; repo_remote: string | null; git_access: number }, userId: string): string {
    const project = db.get<{ repo_remote: string | null; default_branch: string | null; claude_hooks: number }>('SELECT repo_remote, default_branch, claude_hooks FROM projects WHERE id = ?', ws.project_id)!;
    const connector = gitConnector(db, ws.project_id);
    const remote = ws.repo_remote ?? project.repo_remote ?? (connector ? gitRepoUrl(connector) : null);
    if (!remote) throw new AppError('VALIDATION', 'Für dieses Projekt ist kein Repository hinterlegt – bitte im Projekt unter „Bearbeiten“ eintragen');
    assertGitSupported(machine, ws.project_id, ws.git_access === 1);
    const provider = connector?.provider ?? parseGitRepo(remote)?.provider;
    // Was DevDeck beitragen könnte, weiß nur der Server; der Agent hängt es an seine Fehlermeldung
    const gitHint = ws.git_access && connector ? null
      : connector ? `Oder hier in den Einstellungen des Projekts (Stift) das ${GIT_PROVIDERS[connector.provider].label}-Token aus DevDeck einschalten.`
      : provider ? `Oder im Projekt unter „Integrationen“ einen ${GIT_PROVIDERS[provider].label}-Konnektor für dieses Repository anlegen und danach hier in den Einstellungen (Stift) das Token einschalten.`
      : null;
    return enqueueCommand(db, {
      machineId: machine.id,
      action: 'workspace.provision',
      payload: {
        workspace_id: ws.id, local_path: ws.local_path, repo_remote: remote, branch: ws.branch ?? project.default_branch, claude_hooks: project.claude_hooks !== 0,
        // vorhandenen Ordner mit laufender Arbeit übernehmen, statt abzubrechen
        adopt: true,
        ...(ws.git_access && connector ? { git_repo_url: gitRepoUrl(connector) } : {}),
        ...(gitHint ? { git_hint: gitHint } : {}),
      },
      requestedBy: userId,
      ttlSeconds: machine.agent_status === 'online' ? undefined : OFFLINE_TTL_SECONDS,
    });
  }

  const toWorkspace = (w: WorkspaceRow): MachineWorkspaceDto => ({
    id: w.id, local_path: w.local_path, branch: w.branch, status: w.status, last_sync_at: w.last_sync_at,
    secret_mode: w.secret_mode, secret_environment: w.secret_environment, git_access: w.git_access === 1,
    secrets_state: parse<SecretDeliveryState>(w.secrets_state_json),
    setup: db.get<{ id: string; status: string; error: string | null }>(
      `SELECT id, status, error FROM agent_commands WHERE workspace_id = ? AND action = 'workspace.provision' ORDER BY created_at DESC, rowid DESC LIMIT 1`, w.id,
    ) ?? null,
  });

  router.get(
    '/machines/:id/projects',
    signedIn,
    asyncHandler(async (req, res) => {
      const user = req.user!;
      const machine = loadMachine(param(req, 'id')!);
      const admin = user.system_role === 'admin';
      const projects = db.all<{ id: string; name: string; slug: string; role: ProjectRole; repo_remote: string | null; default_branch: string | null }>(
        `SELECT p.id, p.name, p.slug, p.repo_remote, p.default_branch, COALESCE(pm.role, 'owner') AS role
         FROM projects p LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = ?
         WHERE p.deleted_at IS NULL AND p.archived_at IS NULL AND p.kind = 'coding' AND (pm.user_id IS NOT NULL OR ?) ORDER BY p.name COLLATE NOCASE`,
        user.id, admin ? 1 : 0,
      );
      const workspaces = db.all<WorkspaceRow>('SELECT * FROM workspaces WHERE machine_id = ? ORDER BY created_at', machine.id);
      // Gleiche Sichtbarkeit wie die Detailseite: Besitzer, Admin oder Mitglied eines Projekts, das hier liegt
      if (!admin && machine.owner_user_id !== user.id && !projects.some((p) => workspaces.some((w) => w.project_id === p.id))) {
        throw new AppError('FORBIDDEN', 'Kein Zugriff auf diese Maschine');
      }
      const counts = db.all<{ project_id: string; environment: Environment; n: number }>('SELECT project_id, environment, COUNT(*) AS n FROM secrets GROUP BY project_id, environment');
      const data: MachineProjectDto[] = projects.map((p) => ({
        ...p,
        has_git_token: gitConnector(db, p.id) !== null,
        git_provider: gitConnector(db, p.id)?.provider ?? parseGitRepo(p.repo_remote)?.provider ?? null,
        secret_counts: Object.fromEntries(ENVIRONMENTS.map((e) => [e, counts.find((c) => c.project_id === p.id && c.environment === e)?.n ?? 0])) as Record<Environment, number>,
        owner_has_access: ownerRole(db, machine.owner_user_id, p.id) !== null,
        workspaces: workspaces.filter((w) => w.project_id === p.id).map(toWorkspace),
      }));
      res.json({ data });
    }),
  );

  // Projekt auf der Maschine einrichten: registrieren, herunterladen, Secrets bereitstellen
  router.post(
    '/machines/:machineId/projects/:projectId',
    signedIn,
    requireProjectRole(db, 'developer'),
    asyncHandler(async (req, res) => {
      const project = req.project!;
      const machineId = param(req, 'machineId')!;
      assertMachineUsable(db, machineId, project.id, req.user!);
      const machine = loadMachine(machineId);
      assertSupported(machine);
      if (project.kind !== 'coding') throw new AppError('VALIDATION', '„Nur Backup“-Projekte haben keinen Quellcode zum Herunterladen');
      if (project.archived_at) throw new AppError('VALIDATION', 'Archivierte Projekte lassen sich nicht einrichten');
      if (!ownerRole(db, machine.owner_user_id, project.id)) {
        throw new AppError('VALIDATION', 'Der Besitzer dieser Maschine ist kein Mitglied des Projekts – bitte zuerst im Projekt unter „Mitglieder“ hinzufügen');
      }
      const settings = readSettings(req.body);
      const rawBranch = optionalString(req.body, 'branch', 200);
      const branch = rawBranch ? validBranchName(rawBranch) : null;
      if (rawBranch && !branch) throw new AppError('VALIDATION', 'branch ist kein gültiger Branch-Name');

      const p = pathFor(machine.platform);
      const wanted = optionalString(req.body, 'local_path', 1000)?.trim();
      if (!wanted && !machine.workspace_root) throw new AppError('VALIDATION', 'Der Workspace-Root der Maschine ist noch nicht bekannt – bitte den Ordner angeben');
      if (wanted && !p.isAbsolute(wanted)) throw new AppError('VALIDATION', 'Der Ordner muss ein vollständiger Pfad sein');
      const localPath = p.resolve(wanted || p.join(machine.workspace_root!, project.slug));
      assertInsideMachineRoot(db, machine.id, localPath);
      if (machine.workspace_root && comparablePath(machine.platform, localPath) === comparablePath(machine.platform, machine.workspace_root)) {
        throw new AppError('VALIDATION', 'Bitte einen eigenen Ordner unterhalb des Workspace-Roots wählen');
      }
      const same = comparablePath(machine.platform, localPath);
      const taken = db
        .all<{ project_id: string; local_path: string }>('SELECT project_id, local_path FROM workspaces WHERE machine_id = ?', machine.id)
        .find((w) => comparablePath(machine.platform, w.local_path) === same);
      if (taken) throw new AppError('CONFLICT', taken.project_id === project.id ? 'Das Projekt ist in diesem Ordner schon eingerichtet' : 'Dieser Ordner gehört auf der Maschine schon zu einem anderen Projekt');

      if (!authorize(req, res, req.projectRole!, settings, null)) return;

      const id = randomUUID();
      const now = new Date().toISOString();
      const ws = { id, project_id: project.id, machine_id: machine.id, local_path: localPath, branch, repo_remote: null, git_access: settings.gitAccess ? 1 : 0 };
      const commandId = db.transaction(() => {
        db.run(
          `INSERT INTO workspaces (id, project_id, machine_id, owner_user_id, local_path, branch, status, secret_mode, secret_environment, git_access, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'provisioning', ?, ?, ?, ?, ?)`,
          id, project.id, machine.id, req.user!.id, localPath, branch, settings.mode, settings.environment, ws.git_access, now, now,
        );
        return enqueueSetup(machine, ws, req.user!.id);
      });
      log(req, 'machine.project.add', 'success', ws, { local_path: localPath, mode: settings.mode, environment: settings.environment, git_access: settings.gitAccess });
      res.status(202).json({ data: { workspace_id: id, command_id: commandId, local_path: localPath, waiting: machine.agent_status !== 'online' } });
    }),
  );

  // Einrichtung wiederholen (z. B. nachdem ein fehlendes Werkzeug installiert wurde)
  router.post(
    '/workspaces/:id/setup',
    signedIn,
    asyncHandler(async (req, res) => {
      const { ws, role } = loadWorkspace(req);
      if (!projectRoleAtLeast(role, 'developer')) throw new AppError('FORBIDDEN', 'Mindestens developer-Rechte nötig');
      if (!ws.machine_id) throw new AppError('AGENT_OFFLINE', 'Workspace ist keiner Maschine zugeordnet');
      const machine = loadMachine(ws.machine_id);
      assertSupported(machine);
      if (db.get(`SELECT 1 AS x FROM agent_commands WHERE workspace_id = ? AND action = 'workspace.provision' AND status IN ('queued', 'running')`, ws.id)) {
        throw new AppError('CONFLICT', 'Die Einrichtung läuft bereits');
      }
      const commandId = enqueueSetup(machine, ws, req.user!.id);
      log(req, 'workspace.provision.request', 'success', ws, { command_id: commandId });
      res.status(202).json({ data: { command_id: commandId, waiting: machine.agent_status !== 'online' } });
    }),
  );

  router.put(
    '/workspaces/:id/secret-settings',
    signedIn,
    asyncHandler(async (req, res) => {
      const { ws, role } = loadWorkspace(req);
      if (!projectRoleAtLeast(role, 'maintainer')) throw new AppError('FORBIDDEN', 'Diese Einstellung dürfen nur Maintainer, Owner oder Admins ändern');
      if (!ws.machine_id) throw new AppError('VALIDATION', 'Workspace ist keiner Maschine zugeordnet');
      const machine = loadMachine(ws.machine_id);
      assertSupported(machine);
      const settings = readSettings(req.body);
      const before = ws.secret_mode === null ? null : { mode: ws.secret_mode, environment: ws.secret_environment, gitAccess: ws.git_access === 1 };
      assertGitSupported(machine, ws.project_id, settings.gitAccess);
      if (!authorize(req, res, role, settings, before)) return;
      db.run('UPDATE workspaces SET secret_mode = ?, secret_environment = ?, git_access = ?, updated_at = ? WHERE id = ?',
        settings.mode, settings.environment, settings.gitAccess ? 1 : 0, new Date().toISOString(), ws.id);
      log(req, 'workspace.secrets.settings', 'success', ws, { mode: settings.mode, environment: settings.environment, git_access: settings.gitAccess, before });
      const next: SecretWorkspace = { ...ws, secret_mode: settings.mode, secret_environment: settings.environment, git_access: settings.gitAccess ? 1 : 0 };
      // Noch nicht heruntergeladen: gleich noch einmal versuchen, denn oft behebt genau diese Einstellung den Fehler
      const setup = toWorkspace(ws).setup?.status;
      const retry = setup === 'failed' || setup === 'expired';
      const commandId = retry ? enqueueSetup(machine, { ...ws, git_access: next.git_access }, req.user!.id)
        : machine.agent_status === 'online' ? enqueueSecretRefresh(ctx, next, req.user!.id) : null;
      res.json({ data: { command_id: commandId, waiting: machine.agent_status !== 'online', setup_retry: retry } });
    }),
  );

  // Secrets sofort neu schreiben; `overwrite` ersetzt auch eigene oder geänderte Dateien
  router.post(
    '/workspaces/:id/secrets/refresh',
    signedIn,
    asyncHandler(async (req, res) => {
      const { ws, role } = loadWorkspace(req);
      const overwrite = req.body?.overwrite === true;
      if (!projectRoleAtLeast(role, 'maintainer')) throw new AppError('FORBIDDEN', 'Nur Maintainer, Owner oder Admins');
      if (overwrite) requireConfirmation(req.body);
      if (!ws.machine_id) throw new AppError('VALIDATION', 'Workspace ist keiner Maschine zugeordnet');
      if (ws.secret_mode === null) throw new AppError('VALIDATION', 'Für diesen Workspace ist noch nicht festgelegt, wie Secrets bereitgestellt werden');
      const machine = loadMachine(ws.machine_id);
      assertSupported(machine);
      if (machine.agent_status !== 'online') throw new AppError('AGENT_OFFLINE', 'Maschine ist nicht online');
      const commandId = enqueueSecretRefresh(ctx, ws, req.user!.id, overwrite);
      log(req, 'workspace.secrets.refresh', 'success', ws, { overwrite });
      res.status(202).json({ data: { command_id: commandId } });
    }),
  );

  return router;
}
