import { randomUUID } from 'node:crypto';
import { Router, type Request } from 'express';
import { LIVE_SESSION_REPORTS,
  AGENT_PROTOCOL_VERSION,
  GIT_PROVIDERS,
  gitRepoUrl,
  AppError,
  type EnrollRequest,
  type HeartbeatRequest,
  type SecretsFetchResponse,
  writesEnvFile,
  writesSecretFiles,
} from '@devdeck/shared';
import { asyncHandler, clientIp, optionalString, param, requireString } from '../http.js';
import { Backoff, clip, sendRateLimited } from '../services/rateLimit.js';
import type { AppContext } from '../context.js';
import { requireAgent } from '../auth/middleware.js';
import { generateToken, hashToken } from '../auth/tokens.js';
import { liveStateOf } from '../services/liveSessions.js';
import { audit } from '../services/audit.js';
import { watchdogForHeartbeat } from '../services/alerts/watchdog.js';
import { VaultService } from '../vault/vault.js';
import { endRemoteSession } from '../services/remoteRelay.js';
import { completeCommand, pollCommands, requestWorkspaceStatus } from '../services/provisioning.js';
import { buildProjectContext } from '../services/contextBuilder.js';
import { pathContains, pathFor } from '../services/machinePaths.js';
import { SECRET_WORKSPACE_COLUMNS, gitTokenFor, recordSecretDelivery, secretsRevision, type SecretWorkspace } from '../services/workspaceSecrets.js';
import { projectSecretsFor, secretVersionsFor } from '../vault/projection.js';
import { importProjectData, type ImportSecret } from '../services/projectImport.js';
import { sanitizeFacts } from '../services/architecture/facts.js';
import { sanitizeApplications, sanitizeAutostart, sanitizeInventory, sanitizePatches, sanitizeRemote } from '../services/inventory.js';
import { pruneMachineLogs, sanitizeLogReport, storeMachineLogs } from '../services/machineLogs.js';
import { getProjectMembership } from '../auth/middleware.js';
import { failRefusedRun, ingestReport } from '../services/projectBackups.js';
import { mountReplicaTransferRoutes } from './agentReplicas.js';
import { ingestProbeResults, probesFor } from '../services/monitoring.js';

/** Agent-Protokoll (pollbasiert, PLAN §11). */
const GIT_TEXT_MAX = 300;
/** Unveränderte Inventar-JSONs höchstens so lange überspringen, bis der „erhoben am“-Zeitstempel aufgefrischt wird. */
const INVENTORY_REFRESH_MS = 30 * 60_000;

function gitText(value: unknown, max = GIT_TEXT_MAX): string | null {
  return typeof value === 'string' ? value.slice(0, max) : null;
}

/** Nur https://-Links (kein javascript:/data:/http:) speichern; sonst null. */
export function httpsUrl(value: unknown, max = 500): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (!v || v.length > max || /[\s<>"'`\\]/.test(v)) return null;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && u.hostname ? v : null;
  } catch {
    return null;
  }
}

/** Heartbeat-Textfeld: nur String, begrenzt (sonst null → COALESCE behält den alten Wert). */
export function hbText(value: unknown, max: number): string | null {
  return typeof value === 'string' ? value.slice(0, max) : null;
}

function gitCount(value: unknown): number {
  // nur Zahlen und Zahl-Strings; Number(objekt) kann bei manipulierten Objekten sogar eine Ausnahme werfen
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : 0;
  return Number.isFinite(n) ? Math.max(0, Math.min(1_000_000, Math.trunc(n))) : 0;
}

/**
 * Git-Zustand eines Agents auf bekannte Felder mit festen Typen reduzieren.
 * Die Web-UI zeigt diese Werte an (ahead/behind auch in Attributen) – nie ungeprüfte Strukturen speichern.
 */
export function sanitizeGit(raw: unknown): {
  branch: string | null;
  commit: string | null;
  dirty: boolean;
  ahead: number;
  behind: number;
  files: string[];
  author: string | null;
  committed_at: string | null;
  message: string | null;
} | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const g = raw as Record<string, unknown>;
  const files = Array.isArray(g.files) ? g.files.filter((f): f is string => typeof f === 'string').slice(0, 200).map((f) => f.slice(0, 500)) : [];
  return {
    branch: gitText(g.branch, 200),
    commit: gitText(g.commit, 64),
    dirty: g.dirty === true || files.length > 0,
    ahead: gitCount(g.ahead),
    behind: gitCount(g.behind),
    files,
    author: gitText(g.author, 200),
    committed_at: gitText(g.committed_at, 64),
    message: gitText(g.message, 500),
  };
}

export function agentRoutes(ctx: AppContext): Router {
  const { db } = ctx;
  const router = Router();

  // Backoff für Enrollment-Fehlversuche je IP (Token-Raten verhindern, Audit-Zuwachs begrenzen)
  const enrollBackoff = new Backoff({ freeAttempts: 10, baseLockMs: 5_000, maxLockMs: 15 * 60_000, windowMs: 15 * 60_000 });

  router.post(
    '/enroll',
    asyncHandler(async (req, res) => {
      const enrollKey = `ip:${clientIp(req) ?? 'unknown'}`;
      const lockedMs = enrollBackoff.lockedForMs(enrollKey);
      if (lockedMs > 0) {
        sendRateLimited(res, lockedMs);
        return;
      }
      const body = req.body as EnrollRequest;
      const enrollmentToken = requireString(body, 'enrollment_token');
      const name = requireString(body, 'name').slice(0, 120);
      const platform = optionalString(body, 'platform', 60) ?? process.platform;
      const agentVersion = optionalString(body, 'agent_version', 40) ?? '0.0.0';

      const row = db.get<{
        id: string;
        created_by: string;
        project_id: string | null;
        expires_at: string;
        used_at: string | null;
        revoked_at: string | null;
      }>(
        `SELECT id, created_by, project_id, expires_at, used_at, revoked_at
         FROM enrollment_tokens WHERE token_hash = ?`,
        hashToken(enrollmentToken),
      );

      const deny = (reason: string): never => {
        enrollBackoff.fail(enrollKey);
        if (enrollBackoff.auditSlot(enrollKey, 60_000, Date.now(), 5) !== null) {
          audit(db, {
            actor_type: 'agent',
            actor_label: clip(name, 120),
            action: 'machine.enroll',
            result: 'denied',
            detail: { reason },
            ip: clientIp(req),
          });
        }
        throw new AppError('UNAUTHORIZED', `Enrollment abgelehnt: ${reason}`);
      };

      if (!row) deny('Token unbekannt');
      else if (row.revoked_at) deny('Token widerrufen');
      else if (row.used_at) deny('Token bereits verwendet');
      else if (new Date(row.expires_at).getTime() <= Date.now()) deny('Token abgelaufen');

      const machineToken = generateToken();
      const machineId = randomUUID();
      const now = new Date().toISOString();
      db.transaction(() => {
        db.run(
          `INSERT INTO machines (id, owner_user_id, name, platform, agent_version,
                                 agent_status, created_at, token_hash)
           VALUES (?, ?, ?, ?, ?, 'online', ?, ?)`,
          machineId,
          row!.created_by,
          name,
          platform,
          agentVersion,
          now,
          hashToken(machineToken),
        );
        db.run('UPDATE enrollment_tokens SET used_at = ? WHERE id = ?', now, row!.id);
      });

      audit(db, {
        actor_type: 'agent',
        actor_id: machineId,
        actor_label: name,
        action: 'machine.enroll',
        machine_id: machineId,
        result: 'success',
        detail: { platform, agent_version: agentVersion, project_id: row!.project_id },
      });

      res.status(201).json({
        data: {
          machine_id: machineId,
          machine_token: machineToken,
          server_time: now,
          protocol_version: AGENT_PROTOCOL_VERSION,
        },
      });
    }),
  );

  router.use(requireAgent(db));

  /** Besitzer ist Mitglied des (nicht gelöschten) Projekts oder aktiver System-Admin. */
  function ownerMayAccessProject(ownerUserId: string, projectId: string): boolean {
    const project = db.get<{ id: string }>('SELECT id FROM projects WHERE id = ? AND deleted_at IS NULL', projectId);
    if (!project) return false;
    if (getProjectMembership(db, projectId, ownerUserId)) return true;
    const owner = db.get<{ system_role: string; disabled: number }>('SELECT system_role, disabled FROM users WHERE id = ?', ownerUserId);
    return owner?.system_role === 'admin' && !owner.disabled;
  }

  router.post(
    '/heartbeat',
    asyncHandler(async (req, res) => {
      const machine = req.machine!;
      const body = (req.body ?? {}) as HeartbeatRequest;
      const now = new Date().toISOString();
      const agentVersion = optionalString(body, 'agent_version', 40);

      const previousVersion = machine.agent_version;
      // Alles in einer Transaktion: bei einem Fehler bleibt kein halber Stand zurück
      let registered = 0;
      db.transaction(() => {
        db.run(
          `UPDATE machines SET last_seen_at = ?, agent_status = 'online',
                               agent_version = COALESCE(?, agent_version),
                               workspace_root = COALESCE(?, workspace_root),
                               agent_commit = COALESCE(?, agent_commit),
                               agent_node = COALESCE(?, agent_node),
                               agent_entry = COALESCE(?, agent_entry),
                               commands_enabled = ?
           WHERE id = ?`,
          now,
          agentVersion ?? null,
          optionalString(body, 'workspace_root', 1000) ?? null,
          optionalString(body, 'agent_commit', 60),
          optionalString(body, 'agent_node', 40),
          optionalString(body, 'agent_entry', 500),
          body.remote_commands === true ? 1 : 0,
          machine.id,
        );

        // Große Inventar-JSONs nur schreiben, wenn sie sich geändert haben (oder der Zeitstempel veraltet ist)
        const stored = db.get<Record<string, string | null>>(
          `SELECT inventory_json, inventory_at, applications_json, applications_at, patches_json, patches_at,
                  autostart_json, remote_json FROM machines WHERE id = ?`,
          machine.id,
        );
        const unchanged = (json: string, column: string, atColumn?: string): boolean => {
          if (!stored || stored[column] !== json) return false;
          if (!atColumn) return true;
          const at = Date.parse(stored[atColumn] ?? '');
          return Number.isFinite(at) && Date.now() - at < INVENTORY_REFRESH_MS;
        };

        const inventory = sanitizeInventory(body.inventory);
        if (inventory) {
          const json = JSON.stringify(inventory);
          if (!unchanged(json, 'inventory_json', 'inventory_at')) {
            db.run('UPDATE machines SET inventory_json = ?, inventory_at = ? WHERE id = ?', json, now, machine.id);
          }
        }

        const applications = sanitizeApplications(body.applications);
        if (applications) {
          const collectedAt = typeof body.applications?.collected_at === 'string' ? body.applications.collected_at.slice(0, 40) : now;
          const json = JSON.stringify(applications);
          if (!unchanged(json, 'applications_json', 'applications_at')) {
            db.run('UPDATE machines SET applications_json = ?, applications_at = ? WHERE id = ?', json, collectedAt, machine.id);
          }
        }

        const patches = sanitizePatches(body.patches);
        if (patches) {
          const json = JSON.stringify(patches);
          if (!unchanged(json, 'patches_json', 'patches_at')) {
            db.run('UPDATE machines SET patches_json = ?, patches_at = ? WHERE id = ?', json, patches.collected_at, machine.id);
          }
        }

        const autostart = sanitizeAutostart(body.autostart);
        if (autostart) {
          const json = JSON.stringify(autostart);
          if (!unchanged(json, 'autostart_json')) db.run('UPDATE machines SET autostart_json = ? WHERE id = ?', json, machine.id);
        }

        const remote = sanitizeRemote(body.remote);
        if (remote) {
          const json = JSON.stringify(remote);
          if (!unchanged(json, 'remote_json')) db.run('UPDATE machines SET remote_json = ? WHERE id = ?', json, machine.id);
        }

        const logReport = sanitizeLogReport(body.logs);
        if (logReport) {
          storeMachineLogs(db, machine.id, logReport.entries);
          pruneMachineLogs(db, { machineId: machine.id });
          db.run('UPDATE machines SET logs_at = ?, logs_notes_json = ? WHERE id = ?', logReport.collected_at, JSON.stringify(logReport.notes), machine.id);
        }

        const summaries = Array.isArray(body.workspaces) ? body.workspaces : [];
        for (const ws of summaries.slice(0, 50)) {
          if (!ws || typeof ws.local_path !== 'string' || !ws.local_path || ws.local_path.length > 1000) continue;
          const wsProject = hbText(ws.project, 200);
          const wsBranch = hbText(ws.branch, 200);
          const wsStatus = hbText(ws.status, 40);
          let projectId: string | null = null;
          if (wsProject) {
            const project = db.get<{ id: string }>(
              "SELECT id FROM projects WHERE deleted_at IS NULL AND kind = 'coding' AND (slug = ? OR lower(name) = lower(?))",
              wsProject,
              wsProject,
            );
            projectId = project?.id ?? null;
          }
          if (!projectId) continue;
          // Nur Projekte, in denen der Maschinenbesitzer Mitglied (oder Admin) ist – kein Anhängen an fremde Projekte
          if (!ownerMayAccessProject(machine.owner_user_id, projectId)) continue;
          const existing = db.get<{ id: string }>(
            `SELECT id FROM workspaces WHERE project_id = ? AND machine_id = ? AND local_path = ?`,
            projectId,
            machine.id,
            ws.local_path,
          );
          if (existing) {
            db.run(
              `UPDATE workspaces SET branch = COALESCE(?, branch), status = COALESCE(?, status),
                                     updated_at = ? WHERE id = ?`,
              wsBranch,
              wsStatus,
              now,
              existing.id,
            );
          } else {
            db.run(
              `INSERT INTO workspaces (id, project_id, machine_id, owner_user_id, local_path,
                                       repo_remote, branch, status, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
              randomUUID(),
              projectId,
              machine.id,
              machine.owner_user_id,
              ws.local_path,
              wsBranch,
              wsStatus ?? 'unknown',
              now,
              now,
            );
          }
          registered += 1;
        }
      });

      // Nie geprüfte Workspaces dieser Maschine jetzt prüfen lassen (Status „unknown“ vermeiden)
      const unchecked = db.all<{ id: string; machine_id: string | null; local_path: string }>(
        `SELECT id, machine_id, local_path FROM workspaces WHERE machine_id = ? AND checked_at IS NULL AND project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)`,
        machine.id,
      );
      for (const w of unchecked) requestWorkspaceStatus(db, w, null);
      // Neuer Agent-Code (z. B. nach einem Update) liefert andere/mehr Fakten → alle Workspaces der Maschine neu prüfen
      if (agentVersion && agentVersion !== previousVersion) {
        const all = db.all<{ id: string; machine_id: string | null; local_path: string }>(
          'SELECT id, machine_id, local_path FROM workspaces WHERE machine_id = ? AND project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)', machine.id,
        );
        for (const w of all) requestWorkspaceStatus(db, w, null, true);
      }

      // Monitoring: Ergebnisse der letzten Prüfungen übernehmen und die Prüfaufträge dieser Maschine zurückgeben
      ingestProbeResults(ctx, machine, body.probe_results);
      res.json({ data: { ok: true, server_time: now, workspaces: registered, probes: probesFor(ctx, machine.id), ...watchdogForHeartbeat(ctx, { id: machine.id, agent_version: agentVersion ?? machine.agent_version }, body.watchdog_revision) } });
    }),
  );

  // Long-Polling: wartet auf ausstehende Commands (204 wenn nichts kommt)
  router.get(
    '/commands',
    asyncHandler(async (req, res) => {
      const machine = req.machine!;
      const wait = Number(req.query.wait ?? 25) || 0;
      const aborter = new AbortController();
      const onClose = () => {
        if (!res.writableFinished) aborter.abort();
      };
      // res 'close' (nicht req): req feuert in neueren Node-Versionen schon nach dem Lesen des Bodys
      res.on('close', onClose);
      let commands;
      try {
        commands = await pollCommands(db, machine.id, wait, aborter.signal);
      } finally {
        res.off('close', onClose);
      }
      if (aborter.signal.aborted) return;
      if (commands.length === 0) {
        res.status(204).end();
        return;
      }
      res.json({ data: commands });
    }),
  );

  router.post(
    '/commands/:id/result',
    asyncHandler(async (req, res) => {
      const machine = req.machine!;
      const commandId = param(req, 'id')!;
      const status = req.body?.status;
      if (status !== 'done' && status !== 'failed') {
        throw new AppError('VALIDATION', 'status muss done oder failed sein');
      }
      const cmdRow = db.get<{ action: string; payload_json: string | null }>('SELECT action, payload_json FROM agent_commands WHERE id = ? AND machine_id = ?', commandId, machine.id);
      let resultData = req.body?.data ?? undefined;
      // Das vom Agent erzeugte VNC-Passwort gehört in den Vault und nie in das gespeicherte Befehlsergebnis
      if (status === 'done' && cmdRow?.action === 'remote.install' && resultData && typeof resultData.password === 'string') {
        if (!ctx.vault) throw new AppError('VAULT_ERROR', 'Vault ist auf diesem Server nicht initialisiert');
        db.run('UPDATE machines SET remote_secret_ref = ? WHERE id = ?', ctx.vault.put(resultData.password, VaultService.aad(`machine:${machine.id}`, 'remote', 'vnc', 1)), machine.id);
        resultData = { ...resultData };
        delete resultData.password;
      }
      const outcome = completeCommand(db, commandId, machine.id, {
        status,
        data: resultData,
        error: req.body?.error ?? undefined,
      });
      if (status === 'done' && outcome.first && cmdRow?.action === 'env.refresh') {
        // Entfernen ohne Zugriff aufs Projekt: Der Agent kann den neuen Stand nicht selbst melden
        const p = JSON.parse(cmdRow.payload_json ?? '{}') as { workspace_id?: string; revoke?: boolean; revision?: string };
        if (p.revoke && p.workspace_id) recordSecretDelivery(db, p.workspace_id, p.revision, resultData);
      }
      if (status === 'failed' && outcome.first && (cmdRow?.action === 'backup.run' || cmdRow?.action === 'backup.receive')) {
        failRefusedRun(ctx, machine.id, cmdRow.payload_json, String(req.body?.error?.message ?? ''));
      }
      if (status === 'failed' && cmdRow?.action === 'remote.open') {
        try {
          endRemoteSession(ctx, String(JSON.parse(cmdRow.payload_json ?? '{}').session_id ?? ''), 'agent-failed');
        } catch {
          /* Payload nicht lesbar */
        }
      }
      if (cmdRow?.action === 'command.run' && outcome.first) {
        audit(db, {
          actor_type: 'agent', actor_id: machine.id, actor_label: machine.name, action: 'machine.command.finish', machine_id: machine.id,
          target_type: 'command', target_id: commandId, result: status === 'done' && resultData?.exit_code === 0 ? 'success' : 'failure',
          detail: status === 'done' ? { exit_code: resultData?.exit_code ?? null, timed_out: resultData?.timed_out === true } : { error: clip(String(req.body?.error?.message ?? '')) },
        });
      }
      if (status === 'done' && outcome.first) {
        const cmd = db.get<{ action: string }>('SELECT action FROM agent_commands WHERE id = ?', commandId);
        const state = cmd?.action === 'agent.autostart' ? sanitizeAutostart(req.body?.data) : null;
        if (state) db.run('UPDATE machines SET autostart_json = ? WHERE id = ?', JSON.stringify(state), machine.id);
        const remoteState = cmd?.action === 'remote.detect' || cmd?.action === 'remote.install' ? sanitizeRemote(req.body?.data?.remote) : null;
        if (remoteState) db.run('UPDATE machines SET remote_json = ? WHERE id = ?', JSON.stringify(remoteState), machine.id);
        // Nach einer Installation steht der frische Patch-Stand im Ergebnis: sofort übernehmen
        const fresh = cmd?.action === 'patches.install' ? sanitizePatches(req.body?.data?.patches) : null;
        if (fresh) db.run('UPDATE machines SET patches_json = ?, patches_at = ? WHERE id = ?', JSON.stringify(fresh), fresh.collected_at, machine.id);
      }
      res.json({ data: { ok: true, first_report: outcome.first } });
    }),
  );

  // Workspace-Status (Git + Readiness) vom Agenten melden
  router.post(
    '/workspaces/:id/status',
    asyncHandler(async (req, res) => {
      const machine = req.machine!;
      const workspaceId = param(req, 'id')!;
      const ws = db.get<{ id: string; machine_id: string | null; project_id: string }>(
        'SELECT id, machine_id, project_id FROM workspaces WHERE id = ?',
        workspaceId,
      );
      if (!ws) throw new AppError('NOT_FOUND', 'Workspace nicht gefunden');
      if (ws.machine_id !== machine.id) {
        throw new AppError('FORBIDDEN', 'Workspace gehört zu einer anderen Maschine');
      }

      const body = req.body ?? {};
      const git = sanitizeGit(body.git);
      const readiness = body.readiness ?? null;
      const now = new Date().toISOString();

      // Fakten für die Architektur-Karte: nur Namen/bereinigte Hosts; serverseitig nochmals begrenzt und bereinigt
      const factsJson = sanitizeFacts(body.facts);

      let status = 'unknown';
      if (readiness && typeof readiness.overall === 'string') {
        status =
          readiness.overall === 'READY'
            ? 'ready'
            : readiness.overall === 'WARNING'
              ? 'warning'
              : 'blocked';
      }

      db.transaction(() => {
        db.run(
          `UPDATE workspaces SET
             branch = COALESCE(?, branch),
             last_git_commit = COALESCE(?, last_git_commit),
             status = ?, updated_at = ?,
             readiness_json = ?, git_json = ?, checked_at = ?,
             facts_json = COALESCE(?, facts_json), facts_at = CASE WHEN ? IS NULL THEN facts_at ELSE ? END
           WHERE id = ?`,
          git && typeof git.branch === 'string' ? git.branch : null,
          git && typeof git.commit === 'string' ? git.commit : null,
          status,
          now,
          readiness ? JSON.stringify(readiness).slice(0, 20_000) : null,
          git ? JSON.stringify(git).slice(0, 20_000) : null,
          now,
          factsJson,
          factsJson,
          now,
          workspaceId,
        );
        if (git && typeof git.commit === 'string' && git.commit) {
          db.run(
            `INSERT INTO git_metadata (id, project_id, workspace_id, commit_sha, branch, author,
                                       committed_at, message, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            randomUUID(),
            ws.project_id,
            workspaceId,
            git.commit,
            git.branch ?? null,
            git.author ?? null,
            git.committed_at ?? null,
            git.message ?? null,
            now,
          );
        }
      });

      audit(db, {
        actor_type: 'agent',
        actor_id: machine.id,
        actor_label: machine.name,
        action: 'workspace.status_report',
        project_id: ws.project_id,
        machine_id: machine.id,
        target_type: 'workspace',
        target_id: workspaceId,
        result: 'success',
        detail: { status, dirty: git?.dirty ?? null },
      });

      res.json({ data: { ok: true, status } });
    }),
  );

  // Import vorhandener Projektdaten (CHANGELOG/ROADMAP/.env/credentials.md), vom Agenten aus dem Workspace gelesen
  router.post(
    '/import',
    asyncHandler(async (req, res) => {
      const machine = req.machine!;
      const ws = resolveOwnedWorkspace(req);
      // Der Maschinenbesitzer muss im Projekt mindestens Maintainer sein (wie beim manuellen Anlegen von Secrets)
      const owner = db.get<{ system_role: string }>('SELECT system_role FROM users WHERE id = ?', machine.owner_user_id);
      const role = getProjectMembership(db, ws.project_id, machine.owner_user_id);
      if (owner?.system_role !== 'admin' && role !== 'owner' && role !== 'maintainer') {
        throw new AppError('FORBIDDEN', 'Import erfordert Maintainer-Rechte im Projekt');
      }
      const arr = (v: unknown, max: number, what: string): any[] => {
        if (v === undefined) return [];
        if (!Array.isArray(v) || v.length > max) throw new AppError('VALIDATION', `${what}: Array mit höchstens ${max} Einträgen erwartet`);
        return v;
      };
      const str = (v: unknown): v is string => typeof v === 'string';
      const changelog = arr(req.body?.changelog, 2000, 'changelog')
        .filter((c) => c && str(c.summary) && c.summary.trim())
        .map((c) => ({ version: str(c.version) ? c.version : null, date: str(c.date) ? c.date : null, summary: c.summary.trim(), body: str(c.body) ? c.body : null }));
      const tasks = arr(req.body?.tasks, 1000, 'tasks')
        .filter((t) => t && str(t.title) && t.title.trim())
        .map((t) => ({ title: t.title.trim(), done: t.done === true, priority: Number(t.priority) || 3, section: str(t.section) ? t.section : null }));
      const secrets: ImportSecret[] = arr(req.body?.secrets, 500, 'secrets')
        .filter((s) => s && str(s.name) && /^[A-Za-z_][A-Za-z0-9_]*$/.test(s.name) && str(s.value) && s.value.length > 0 && s.value.length <= 50_000)
        .map((s) => ({
          name: s.name,
          value: s.value,
          environment: ['development', 'staging', 'production'].includes(s.environment) ? s.environment : 'production',
          source: str(s.source) ? s.source.slice(0, 200) : undefined,
        }));
      const summary = importProjectData(ctx, {
        projectId: ws.project_id,
        userId: machine.owner_user_id,
        actorLabel: `agent:${machine.name ?? machine.id}`,
        machineId: machine.id,
        changelog, tasks, secrets,
        overwrite: req.body?.overwrite === true,
        dryRun: req.body?.dry_run !== false,
      });
      res.json({ data: summary });
    }),
  );

  // Workspaces dieser Maschine (der Agent scannt nur diese Pfade nach Claude-Code-Sessions)
  router.get(
    '/workspaces',
    asyncHandler(async (req, res) => {
      const rows = db.all<{ id: string; project_id: string; local_path: string }>(
        'SELECT id, project_id, local_path FROM workspaces WHERE machine_id = ? AND project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)',
        req.machine!.id,
      );
      res.json({ data: rows });
    }),
  );

  // Claude-Code-Sessions importieren (nur Metadaten, idempotent über external_id)
  router.post(
    '/sessions/import',
    asyncHandler(async (req, res) => {
      const machine = req.machine!;
      const list = Array.isArray(req.body?.sessions) ? (req.body.sessions as Array<Record<string, unknown>>) : null;
      if (!list) throw new AppError('VALIDATION', 'sessions muss ein Array sein');
      const str = (v: unknown, max: number): string | null =>
        typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;
      const iso = (v: unknown): string | null => {
        const s = str(v, 40);
        return s && !Number.isNaN(Date.parse(s)) ? new Date(s).toISOString() : null;
      };
      const ACTIVE_MS = 15 * 60_000;
      let created = 0;
      let updated = 0;
      let skipped = 0;
      for (const item of list.slice(0, 200)) {
        const externalId = str(item.external_id, 100);
        const startedAt = iso(item.started_at);
        const lastActivity = iso(item.last_activity_at) ?? startedAt;
        const wsId = str(item.workspace_id, 100);
        const ws = wsId
          ? db.get<{ id: string; project_id: string }>(
              'SELECT id, project_id FROM workspaces WHERE id = ? AND machine_id = ? AND project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)',
              wsId,
              machine.id,
            )
          : undefined;
        if (!externalId || !startedAt || !lastActivity || !ws) {
          skipped++;
          continue;
        }
        // Hat der Hook das Ende gemeldet, gilt das (bis neue Aktivität kommt); sonst zählt die letzte Aktivität
        const live = db.get<{ live_state: string | null; live_at: string | null }>('SELECT live_state, live_at FROM coding_sessions WHERE machine_id = ? AND external_id = ?', machine.id, externalId);
        const ended = live?.live_state === 'ended' && Date.parse(lastActivity) <= Date.parse(live.live_at ?? '') + 60_000;
        const active = !ended && (Date.now() - Date.parse(lastActivity) < ACTIVE_MS || (live !== undefined && liveStateOf({ ...live, last_activity_at: lastActivity }) !== null));
        const status = active ? 'open' : 'closed';
        const endedAt = active ? null : lastActivity;
        const count = Number.isFinite(Number(item.message_count)) ? Math.max(0, Math.floor(Number(item.message_count))) : null;
        const existing = db.get<{ id: string }>(
          'SELECT id FROM coding_sessions WHERE machine_id = ? AND external_id = ?',
          machine.id,
          externalId,
        );
        if (existing) {
          db.run(
            `UPDATE coding_sessions SET goal = COALESCE(?, goal), git_branch = COALESCE(?, git_branch),
               pr_url = COALESCE(?, pr_url), message_count = ?, last_activity_at = ?, status = ?, ended_at = ?
             WHERE id = ?`,
            str(item.title, 300),
            str(item.git_branch, 200),
            httpsUrl(item.pr_url),
            count,
            lastActivity,
            status,
            endedAt,
            existing.id,
          );
          updated++;
        } else {
          db.run(
            `INSERT INTO coding_sessions (id, project_id, workspace_id, machine_id, user_id, agent_name, started_at,
               ended_at, status, goal, source, external_id, git_branch, pr_url, message_count, last_activity_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'claude-code', ?, ?, ?, ?, ?)`,
            randomUUID(),
            ws.project_id,
            ws.id,
            machine.id,
            machine.owner_user_id,
            str(item.entrypoint, 60) ? `claude (${str(item.entrypoint, 60)})` : 'claude',
            startedAt,
            endedAt,
            status,
            str(item.title, 300),
            externalId,
            str(item.git_branch, 200),
            httpsUrl(item.pr_url),
            count,
            lastActivity,
          );
          created++;
        }
      }
      res.json({ data: { created, updated, skipped } });
    }),
  );

  // Live-Status einer Claude-Code-Session (aus den Hooks im Workspace): nur Kennung, Zustand und Zeit – nie Inhalte
  router.post(
    '/sessions/live',
    asyncHandler(async (req, res) => {
      const machine = req.machine!;
      const externalId = req.body?.external_id;
      const state = LIVE_SESSION_REPORTS.find((s) => s === req.body?.state);
      if (typeof externalId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(externalId) || !state) throw new AppError('VALIDATION', 'external_id oder state ungültig');
      const ws = db.get<{ id: string; project_id: string }>(
        'SELECT id, project_id FROM workspaces WHERE id = ? AND machine_id = ? AND project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL AND claude_hooks = 1)',
        typeof req.body?.workspace_id === 'string' ? req.body.workspace_id : '',
        machine.id,
      );
      if (!ws) throw new AppError('NOT_FOUND', 'Workspace nicht gefunden');
      const now = new Date().toISOString();
      const closed = state === 'ended';
      const changed = db.run(
        `UPDATE coding_sessions SET live_state = ?, live_at = ?, status = ?, ended_at = ?, last_activity_at = CASE WHEN ? = 'working' THEN ? ELSE last_activity_at END
         WHERE machine_id = ? AND external_id = ?`,
        state, now, closed ? 'closed' : 'open', closed ? now : null, state, now, machine.id, externalId,
      ).changes;
      // Eine Session, in der nie etwas geschrieben wurde, gar nicht erst anlegen
      if (!changed && state === 'working') {
        db.run(
          `INSERT INTO coding_sessions (id, project_id, workspace_id, machine_id, user_id, agent_name, started_at, status, source, external_id, last_activity_at, live_state, live_at)
           VALUES (?, ?, ?, ?, ?, 'claude', ?, 'open', 'claude-code', ?, ?, ?, ?)`,
          randomUUID(), ws.project_id, ws.id, machine.id, machine.owner_user_id, now, externalId, now, state, now,
        );
      }
      res.json({ data: { ok: true } });
    }),
  );

  // Session-Zustand vom Agenten (Start/Ende einer Coding Session)
  router.post(
    '/sessions/:id/state',
    asyncHandler(async (req, res) => {
      const machine = req.machine!;
      const sessionId = param(req, 'id')!;
      const session = db.get<{ id: string; project_id: string; status: string }>(
        'SELECT id, project_id, status FROM coding_sessions WHERE id = ?',
        sessionId,
      );
      if (!session) throw new AppError('NOT_FOUND', 'Session nicht gefunden');

      const state = req.body?.state;
      const now = new Date().toISOString();
      if (state === 'started') {
        db.run(
          `UPDATE coding_sessions SET status = 'open', machine_id = ? WHERE id = ?`,
          machine.id,
          sessionId,
        );
      } else if (state === 'finished') {
        db.run(
          `UPDATE coding_sessions SET status = 'closed', ended_at = COALESCE(ended_at, ?)
           WHERE id = ?`,
          now,
          sessionId,
        );
      } else {
        throw new AppError('VALIDATION', 'state muss started oder finished sein');
      }
      res.json({ data: { ok: true } });
    }),
  );

  /** Workspace laden (per ID oder über den Ordner, in dem gearbeitet wird) + sicherstellen, dass er der anfragenden Maschine gehört. */
  function resolveOwnedWorkspace(req: Request): SecretWorkspace {
    const machine = req.machine!;
    const workspaceId = typeof req.body?.workspace_id === 'string' ? req.body.workspace_id : null;
    let ws: SecretWorkspace | undefined;
    if (workspaceId) {
      ws = db.get<SecretWorkspace>(`SELECT ${SECRET_WORKSPACE_COLUMNS} FROM workspaces w WHERE w.id = ?`, workspaceId);
      if (!ws) throw new AppError('NOT_FOUND', 'Workspace nicht gefunden');
    } else {
      const dir = req.body?.local_path;
      if (typeof dir !== 'string' || !pathFor(machine.platform).isAbsolute(dir)) throw new AppError('VALIDATION', 'workspace_id ist erforderlich');
      ws = db
        .all<SecretWorkspace>(`SELECT ${SECRET_WORKSPACE_COLUMNS} FROM workspaces w WHERE w.machine_id = ?`, machine.id)
        .filter((w) => pathContains(machine.platform, w.local_path, dir))
        .sort((x, y) => y.local_path.length - x.local_path.length)[0];
      if (!ws) throw new AppError('NOT_FOUND', 'Dieser Ordner gehört zu keinem Projekt, das auf dieser Maschine eingerichtet ist');
    }
    if (ws.machine_id !== machine.id) {
      throw new AppError('FORBIDDEN', 'Workspace gehört zu einer anderen Maschine');
    }
    if (!ownerMayAccessProject(machine.owner_user_id, ws.project_id)) {
      throw new AppError('FORBIDDEN', 'Maschinenbesitzer ist kein Mitglied dieses Projekts');
    }
    return ws;
  }

  // context.refresh / Workspace Sync+Provision: .devdeck/-Dateien aus SQLite erzeugen (Phase F).
  router.post(
    '/context/write',
    asyncHandler(async (req, res) => {
      const ws = resolveOwnedWorkspace(req);
      const files = buildProjectContext({ db, projectId: ws.project_id });
      const now = new Date().toISOString();
      db.run('UPDATE workspaces SET last_context_sync_at = ? WHERE id = ?', now, ws.id);
      audit(db, {
        actor_type: 'agent',
        actor_id: req.machine!.id,
        actor_label: req.machine!.name,
        action: 'context.write',
        project_id: ws.project_id,
        machine_id: req.machine!.id,
        target_type: 'workspace',
        target_id: ws.id,
        result: 'success',
      });
      res.json({ data: files });
    }),
  );

  // env.refresh / workspace.provision: autorisierte Secrets für den Maschinenbesitzer projizieren.
  router.post(
    '/secrets/fetch',
    asyncHandler(async (req, res) => {
      if (!ctx.vault) throw new AppError('VAULT_ERROR', 'Vault ist auf diesem Server nicht initialisiert');
      const ws = resolveOwnedWorkspace(req);
      const machine = req.machine!;
      const owner = db.get<{ system_role: string }>(
        'SELECT system_role FROM users WHERE id = ?',
        machine.owner_user_id,
      );
      const isAdmin = owner?.system_role === 'admin';
      // Umgebung und Umfang bestimmt allein die Freigabe am Workspace, nie die Anfrage der Maschine
      const environment = ws.secret_environment;
      const purpose = req.body?.purpose === 'run' ? 'run' : req.body?.purpose === 'files' ? 'files' : 'legacy';
      if (purpose === 'run' && ws.secret_mode === 'none') throw new AppError('FORBIDDEN', 'Für dieses Projekt sind auf dieser Maschine keine Secrets freigegeben');
      const wanted = purpose === 'run' || (purpose === 'files' ? writesSecretFiles(ws.secret_mode) : writesEnvFile(ws.secret_mode));
      const projected = wanted ? projectSecretsFor(db, ctx.vault, ws.project_id, machine.owner_user_id, isAdmin, environment) : { env: {}, files: [] };
      if (purpose === 'run') projected.files = [];
      audit(db, {
        actor_type: 'agent',
        actor_id: machine.id,
        actor_label: machine.name,
        action: 'secret.projection',
        project_id: ws.project_id,
        machine_id: machine.id,
        target_type: 'workspace',
        target_id: ws.id,
        result: 'success',
        detail: {
          environment,
          purpose,
          env_count: Object.keys(projected.env).length,
          file_count: projected.files.length,
        },
      });
      const git = gitTokenFor(ctx, ws, machine.owner_user_id);
      const data: SecretsFetchResponse = {
        mode: ws.secret_mode, environment, revision: secretsRevision(ctx, ws, { id: machine.owner_user_id, isAdmin }),
        ...projected, git: git ? { repo_url: gitRepoUrl(git) } : null,
      };
      res.json({ data });
    }),
  );

  // Der Agent meldet, welche Secret-Dateien jetzt auf der Maschine liegen (nur Namen)
  router.post(
    '/secrets/applied',
    asyncHandler(async (req, res) => {
      const ws = resolveOwnedWorkspace(req);
      recordSecretDelivery(db, ws.id, req.body?.revision, req.body?.state);
      res.json({ data: { ok: true } });
    }),
  );

  // Git-Zugangsdaten auf Abruf: nur für das Repository des Projekts und nur, wenn es für diesen Workspace freigegeben ist
  const gitAudit = new Map<string, number>();
  router.post(
    '/git/credential',
    asyncHandler(async (req, res) => {
      const ws = resolveOwnedWorkspace(req);
      const machine = req.machine!;
      const git = gitTokenFor(ctx, ws, machine.owner_user_id);
      if (!git) throw new AppError('FORBIDDEN', 'Für diesen Workspace ist kein Git-Token freigegeben');
      const wantedPath = String(req.body?.path ?? '').replace(/^\/+/, '').toLowerCase();
      const repo = git.repo.toLowerCase();
      const matches = [repo, `${repo}.git`].some((r) => wantedPath === r || wantedPath.startsWith(`${r}/`));
      if (req.body?.protocol !== 'https' || String(req.body?.host).toLowerCase() !== GIT_PROVIDERS[git.provider].host || !matches) {
        throw new AppError('FORBIDDEN', 'Das Token gilt nur für das Repository dieses Projekts');
      }
      // Git fragt bei jedem Zugriff: höchstens ein Eintrag je Workspace und 10 Minuten
      if (Date.now() - (gitAudit.get(ws.id) ?? 0) > 10 * 60_000) {
        gitAudit.set(ws.id, Date.now());
        audit(db, {
          actor_type: 'agent', actor_id: machine.id, actor_label: machine.name, action: 'git.credential', project_id: ws.project_id, machine_id: machine.id,
          target_type: 'workspace', target_id: ws.id, result: 'success', detail: { provider: git.provider, repo: git.repo },
        });
      }
      res.setHeader('Cache-Control', 'no-store');
      res.json({ data: { username: GIT_PROVIDERS[git.provider].username, password: git.token() } });
    }),
  );

  // Projekt-Backups: Fortschritt/Ergebnis/Ordner-Scan des Agenten
  router.post(
    '/backups/report',
    asyncHandler(async (req, res) => {
      ingestReport(ctx, req.machine!, req.body);
      res.json({ data: { ok: true } });
    }),
  );

  // Replikation von Backups: Dateiübertragung Agent ↔ Server
  mountReplicaTransferRoutes(router, ctx);

  // Projekt-Backups: nur die Secrets, die die Quellen des Jobs brauchen (Berechtigung des Maschinen-Besitzers)
  router.post(
    '/backup-jobs/:jobId/secrets',
    asyncHandler(async (req, res) => {
      if (!ctx.vault) throw new AppError('VAULT_ERROR', 'Vault ist auf diesem Server nicht initialisiert');
      const machine = req.machine!;
      const job = db.get<{ id: string; project_id: string; machine_id: string }>(
        'SELECT id, project_id, machine_id FROM backup_jobs WHERE id = ? AND project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)',
        param(req, 'jobId'),
      );
      if (!job || job.machine_id !== machine.id) throw new AppError('NOT_FOUND', 'Backup-Job nicht gefunden');
      const names = (req.body as { names?: unknown })?.names;
      if (!Array.isArray(names) || names.length > 20) throw new AppError('VALIDATION', 'names muss eine Liste (max. 20) sein');
      const owner = db.get<{ system_role: string }>('SELECT system_role FROM users WHERE id = ?', machine.owner_user_id);
      const byEnv = new Map<string, ReturnType<typeof projectSecretsFor>>();
      const secrets: Record<string, string> = {};
      for (const n of names as Array<{ name?: unknown; environment?: unknown }>) {
        if (typeof n?.name !== 'string' || typeof n.environment !== 'string') throw new AppError('VALIDATION', 'Ungültiger Secret-Eintrag');
        let projected = byEnv.get(n.environment);
        if (!projected) {
          projected = projectSecretsFor(db, ctx.vault, job.project_id, machine.owner_user_id, owner?.system_role === 'admin', n.environment);
          byEnv.set(n.environment, projected);
        }
        const value = projected.env[n.name];
        if (value !== undefined) secrets[`${n.environment}::${n.name}`] = value;
      }
      audit(db, {
        actor_type: 'agent',
        actor_id: machine.id,
        actor_label: machine.name,
        action: 'backup.secret_projection',
        project_id: job.project_id,
        machine_id: machine.id,
        target_type: 'backup_job',
        target_id: job.id,
        result: 'success',
        detail: { requested: names.length, delivered: Object.keys(secrets).length },
      });
      res.json({ data: { secrets } });
    }),
  );

  // workspace.sync: leichte Versionsprüfung ohne Entschlüsselung (keine Secret-Werte).
  router.post(
    '/secrets/check',
    asyncHandler(async (req, res) => {
      const ws = resolveOwnedWorkspace(req);
      const environment = ws.secret_environment;
      const secrets = secretVersionsFor(db, ws.project_id, environment);
      res.json({ data: { environment, secrets } });
    }),
  );

  return router;
}
