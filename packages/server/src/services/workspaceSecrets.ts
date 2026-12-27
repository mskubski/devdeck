import { createHash } from 'node:crypto';
import { agentSupportsAction, writesSecretFiles, type Environment, type SecretDeliveryState, type SecretMode, gitRepoUrl, parseGitRepo, type GitProvider, type GitRepoRef } from '@devdeck/shared';
import type { AppContext } from '../context.js';
import type { Database } from '../db/database.js';
import { getProjectMembership, secretCapabilitiesFor } from '../auth/middleware.js';
import { deliverableSecrets } from '../vault/projection.js';
import { enqueueCommand } from './provisioning.js';

/** Aufträge, die auf eine ausgeschaltete Maschine warten dürfen (Einrichten, Secrets entfernen). */
export const OFFLINE_TTL_SECONDS = 7 * 24 * 3600;
const RETRY_MS = 15 * 60_000;

export interface SecretWorkspace {
  id: string;
  project_id: string;
  machine_id: string | null;
  local_path: string;
  secret_mode: SecretMode | null;
  secret_environment: Environment;
  git_access: number;
  secrets_revision: string | null;
  secrets_attempt_at: string | null;
}

export const SECRET_WORKSPACE_COLUMNS =
  'w.id, w.project_id, w.machine_id, w.local_path, w.secret_mode, w.secret_environment, w.git_access, w.secrets_revision, w.secrets_attempt_at';

/** GitHub- oder GitLab-Konnektor für das Repository des Projekts; für ein anderes als das am Projekt hinterlegte gilt er nicht. */
export function gitConnector(db: Database, projectId: string): (GitRepoRef & { secret_id: string; vault_reference: string }) | null {
  const project = db.get<{ repo_remote: string | null }>('SELECT repo_remote FROM projects WHERE id = ?', projectId);
  const wanted = parseGitRepo(project?.repo_remote);
  const rows = db.all<{ type: GitProvider; secret_id: string; config_json: string; vault_reference: string }>(
    `SELECT c.type, c.secret_id, c.config_json, s.vault_reference FROM project_connectors c JOIN secrets s ON s.id = c.secret_id
     WHERE c.project_id = ? AND c.type IN ('github', 'gitlab') ORDER BY c.created_at`,
    projectId,
  );
  for (const row of rows) {
    const repo = String((JSON.parse(row.config_json) as { repo?: string }).repo ?? '');
    if (!repo) continue;
    if (project?.repo_remote && (wanted?.provider !== row.type || wanted.repo.toLowerCase() !== repo.toLowerCase())) continue;
    return { provider: row.type, secret_id: row.secret_id, repo, vault_reference: row.vault_reference };
  }
  return null;
}

/** Hat der Besitzer der Maschine Zugriff auf das (nicht gelöschte) Projekt? */
export function ownerRole(db: Database, ownerId: string, projectId: string): ReturnType<typeof getProjectMembership> {
  if (!db.get('SELECT 1 AS x FROM projects WHERE id = ? AND deleted_at IS NULL', projectId)) return null;
  const owner = db.get<{ system_role: string; disabled: number }>('SELECT system_role, disabled FROM users WHERE id = ?', ownerId);
  if (!owner || owner.disabled) return null;
  return getProjectMembership(db, projectId, ownerId) ?? (owner.system_role === 'admin' ? 'owner' : null);
}

/** Token des Git-Konnektors, falls diese Maschine es nutzen darf. */
export function gitTokenFor(ctx: AppContext, ws: Pick<SecretWorkspace, 'project_id' | 'git_access'>, ownerId: string): (GitRepoRef & { token: () => string }) | null {
  if (!ws.git_access || !ctx.vault) return null;
  const connector = gitConnector(ctx.db, ws.project_id);
  const role = ownerRole(ctx.db, ownerId, ws.project_id);
  if (!connector || !role || !ctx.vault.has(connector.vault_reference)) return null;
  if (!secretCapabilitiesFor(ctx.db, connector.secret_id, ownerId, role).has('secret.use')) return null;
  const vault = ctx.vault;
  return { provider: connector.provider, repo: connector.repo, token: () => vault.getString(connector.vault_reference) };
}

/** Kennung dessen, was auf der Maschine liegen soll: Ändert sie sich, bekommt die Maschine den neuen Stand. Enthält keine Werte. */
export function secretsRevision(ctx: AppContext, ws: SecretWorkspace, owner: { id: string; isAdmin: boolean }): string {
  const secrets = ctx.vault && writesSecretFiles(ws.secret_mode)
    ? deliverableSecrets(ctx.db, ctx.vault, ws.project_id, owner.id, owner.isAdmin, ws.secret_environment).map((s) => [
        s.id, s.name, s.version,
        s.kind === 'file' ? ctx.db.all('SELECT target_path FROM secret_targets WHERE secret_id = ? ORDER BY target_path', s.id) : null,
      ])
    : null;
  const access = gitTokenFor(ctx, ws, owner.id);
  // GitHub weiter nur als Name, sonst bekämen alle Maschinen ihre unveränderten Secrets noch einmal
  const git = access && (access.provider === 'github' ? access.repo : gitRepoUrl(access));
  return createHash('sha256').update(JSON.stringify([ws.secret_mode, ws.secret_environment, ownerRole(ctx.db, owner.id, ws.project_id) !== null, secrets, git])).digest('hex').slice(0, 32);
}

/** Auftrag an den Agent, die Secret-Dateien dieses Workspaces dem Soll anzugleichen. */
export function enqueueSecretRefresh(ctx: AppContext, ws: SecretWorkspace, requestedBy: string | null, overwrite = false): string {
  const { db } = ctx;
  const m = db.get<{ owner_user_id: string; system_role: string }>('SELECT m.owner_user_id, u.system_role FROM machines m JOIN users u ON u.id = m.owner_user_id WHERE m.id = ?', ws.machine_id)!;
  const revoked = ownerRole(db, m.owner_user_id, ws.project_id) === null;
  db.run('UPDATE workspaces SET secrets_attempt_at = ? WHERE id = ?', new Date().toISOString(), ws.id);
  return enqueueCommand(db, {
    machineId: ws.machine_id!,
    action: 'env.refresh',
    payload: {
      workspace_id: ws.id, local_path: ws.local_path, ...(overwrite ? { overwrite: true } : {}),
      // Kein Zugriff mehr: Der Agent dürfte nichts abrufen, also trägt der Auftrag selbst das Entfernen
      ...(revoked ? { revoke: true, revision: secretsRevision(ctx, ws, { id: m.owner_user_id, isAdmin: m.system_role === 'admin' }) } : {}),
    },
    requestedBy,
  });
}

/**
 * Secret-Dateien eines Workspaces von der Maschine entfernen lassen (Workspace entfernt, verschoben oder einer anderen Maschine zugeordnet).
 * Mit `reset` erlischt auch die Freigabe. Gelöscht wird nur, was DevDeck selbst geschrieben hat und seither unverändert ist.
 */
export function releaseWorkspaceSecrets(
  db: Database, target: { id: string; machine_id: string | null; local_path: string }, userId: string, reset: boolean,
): 'none' | 'queued' | 'offline' {
  const ws = db.get<{ secret_mode: string | null; git_access: number }>('SELECT secret_mode, git_access FROM workspaces WHERE id = ?', target.id);
  db.run('UPDATE workspaces SET secrets_revision = NULL, secrets_attempt_at = NULL, secrets_state_json = NULL WHERE id = ?', target.id);
  if (reset) db.run(`UPDATE workspaces SET secret_mode = NULL, secret_environment = 'development', git_access = 0 WHERE id = ?`, target.id);
  if (!target.machine_id || !ws || (ws.secret_mode === null && !ws.git_access)) return 'none';
  const machine = db.get<{ agent_version: string | null; agent_status: string; revoked_at: string | null }>(
    'SELECT agent_version, agent_status, revoked_at FROM machines WHERE id = ?', target.machine_id,
  );
  if (!machine || machine.revoked_at || !agentSupportsAction(machine.agent_version, 'env.refresh')) return 'none';
  enqueueCommand(db, { machineId: target.machine_id, action: 'env.refresh', payload: { local_path: target.local_path, revoke: true }, requestedBy: userId, ttlSeconds: OFFLINE_TTL_SECONDS });
  return machine.agent_status === 'online' ? 'queued' : 'offline';
}

/** Geänderte Secrets und Rechte an die Maschinen verteilen, die gerade online sind. */
export function runSecretDeliveryTick(ctx: AppContext, now = Date.now()): number {
  const rows = ctx.db.all<SecretWorkspace & { owner_user_id: string; system_role: string; agent_version: string | null }>(
    `SELECT ${SECRET_WORKSPACE_COLUMNS}, m.owner_user_id, m.agent_version, u.system_role
     FROM workspaces w JOIN machines m ON m.id = w.machine_id JOIN users u ON u.id = m.owner_user_id
     WHERE w.secret_mode IS NOT NULL AND m.agent_status = 'online' AND m.revoked_at IS NULL
       AND (w.last_sync_at IS NOT NULL OR w.git_json IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM agent_commands c WHERE c.workspace_id = w.id AND c.status IN ('queued', 'running') AND c.action IN ('env.refresh', 'workspace.provision'))`,
  );
  let sent = 0;
  for (const ws of rows) {
    if (!agentSupportsAction(ws.agent_version, 'env.refresh')) continue;
    if (secretsRevision(ctx, ws, { id: ws.owner_user_id, isAdmin: ws.system_role === 'admin' }) === ws.secrets_revision) continue;
    if (ws.secrets_attempt_at && now - Date.parse(ws.secrets_attempt_at) < RETRY_MS && lastRefreshFailed(ctx.db, ws.id)) continue;
    enqueueSecretRefresh(ctx, ws, null);
    sent += 1;
  }
  return sent;
}

function lastRefreshFailed(db: Database, workspaceId: string): boolean {
  const last = db.get<{ status: string }>(`SELECT status FROM agent_commands WHERE workspace_id = ? AND action = 'env.refresh' ORDER BY created_at DESC, rowid DESC LIMIT 1`, workspaceId);
  return last !== undefined && last.status !== 'done';
}

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');

/** Meldung des Agents auf bekannte Felder reduzieren. */
export function sanitizeDeliveryState(raw: unknown): SecretDeliveryState {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v.slice(0, 50) : []);
  return {
    at: new Date().toISOString(),
    files: list(r.files).map((f) => text(f, 200)).filter(Boolean),
    conflicts: list(r.conflicts).map((c) => ({ file: text((c as { file?: unknown } | null)?.file, 200), reason: text((c as { reason?: unknown } | null)?.reason, 300) })).filter((c) => c.file),
    git: r.git === 'own' || r.git === 'devdeck' || r.git === 'none' ? r.git : null,
  };
}

/** Der Agent hat den Stand `revision` angewendet. */
export function recordSecretDelivery(db: Database, workspaceId: string, revision: unknown, state: unknown): void {
  const s = sanitizeDeliveryState(state);
  if (s.git === null) {
    const prev = db.get<{ secrets_state_json: string | null }>('SELECT secrets_state_json FROM workspaces WHERE id = ?', workspaceId)?.secrets_state_json;
    if (prev) s.git = (JSON.parse(prev) as SecretDeliveryState).git;
  }
  db.run('UPDATE workspaces SET secrets_revision = ?, secrets_state_json = ? WHERE id = ?', text(revision, 64) || null, JSON.stringify(s), workspaceId);
}
