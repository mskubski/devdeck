import { randomUUID } from 'node:crypto';
import { AppError, agentSupportsAction } from '@devdeck/shared';
import type { AppContext } from '../context.js';
import type { Database } from '../db/database.js';
import { audit } from './audit.js';
import { enqueueCommand } from './provisioning.js';

/**
 * „Ausrollen“: ein Knopf für den ganzen Weg vom Entwicklungsrechner auf den Server.
 *   1. PC: aktuellen Branch pushen (workspace.push)
 *   2. GitHub: Pull Request vom Branch in den Ziel-Branch anlegen (oder den offenen wiederverwenden)
 *   3. GitHub: PR mergen (normaler Merge, nie Admin-/Force; bei Pflicht-Prüfungen wird auf „grün“ gewartet)
 *   4. Server: Stand holen und deployen (workspace.deploy) – oder nur syncen
 * Jeder Schritt ist wiederholbar (offener PR wird wiederverwendet, schon gemergter Stand übersprungen).
 */

export type StepKey = 'push' | 'pr' | 'merge' | 'deploy';
export type StepStatus = 'pending' | 'running' | 'done' | 'skipped' | 'failed';
export interface RolloutStep {
  key: StepKey;
  label: string;
  status: StepStatus;
  detail: string | null;
}

export interface RolloutOptions {
  sourceWorkspaceId: string;
  targetWorkspaceId: string;
  /** Titel des Pull Requests (Standard: letzter Commit-Titel ist dem Server unbekannt → „Ausrollen: <Branch>“) */
  title?: string | null;
  /** Nach dem Merge deployen (Dienste neu starten); sonst nur Stand holen (Sync) */
  deploy: boolean;
  /** Bei Pflicht-Prüfungen (CI) auf „grün“ warten, statt sofort abzubrechen */
  waitForChecks: boolean;
}

export interface RolloutRow {
  id: string;
  project_id: string;
  source_workspace_id: string | null;
  target_workspace_id: string | null;
  branch: string | null;
  base_branch: string | null;
  pr_number: number | null;
  pr_url: string | null;
  status: 'running' | 'done' | 'failed';
  steps_json: string;
  error: string | null;
  options_json: string | null;
  created_by: string | null;
  created_at: string;
  finished_at: string | null;
}

/** Zeitverhalten – in Tests verkürzbar. */
export const rolloutTuning = {
  pollMs: 1500,
  /** Agent holt einen Auftrag nicht ab (Maschine offline/hängt) */
  pickupTimeoutMs: 2 * 60_000,
  /** Gesamtdauer eines Agent-Auftrags (Push, Deploy mit Gesundheitsprüfung) */
  commandTimeoutMs: 10 * 60_000,
  /** Wartezeit auf Pflicht-Prüfungen des PR (CI) */
  checksTimeoutMs: 15 * 60_000,
  checksPollMs: 15_000,
};

const STEP_LABELS: Record<StepKey, string> = {
  push: 'PC: Branch nach GitHub pushen',
  pr: 'GitHub: Pull Request anlegen',
  merge: 'GitHub: Pull Request mergen',
  deploy: 'Server: Stand holen und deployen',
};

const running = new Set<string>();
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// ───────────────────────────── GitHub (Pull Requests) ─────────────────────────────

const API = 'https://api.github.com';

interface PullRequest {
  number: number;
  html_url: string;
  state: string;
  merged: boolean;
  mergeable: boolean | null;
  mergeable_state: string;
  title: string;
}

export class GitHubPulls {
  readonly owner: string;
  constructor(readonly repo: string, private readonly token: string, private readonly doFetch: typeof fetch) {
    this.owner = repo.split('/')[0] ?? '';
  }

  private async call(method: string, path: string, body?: unknown): Promise<{ status: number; data: any }> {
    let res: Response;
    try {
      res = await this.doFetch(`${API}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'devdeck', ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new AppError('INTERNAL', 'GitHub nicht erreichbar');
    }
    if (res.status === 401) throw new AppError('UNAUTHORIZED', 'GitHub-Token ungültig oder abgelaufen (Projekt → Integrationen)');
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  }

  private permissionHint(): string {
    return `Das GitHub-Token darf keine Pull Requests anlegen/mergen. Im Token (fine-grained) nötig: „Pull requests: Read and write“ und „Contents: Read and write“ für ${this.repo} (Projekt → Integrationen → GitHub-Token ersetzen).`;
  }

  /** Commits, die der Branch gegenüber dem Ziel voraus ist (0 = nichts zu mergen). */
  async aheadBy(base: string, branch: string): Promise<number> {
    const r = await this.call('GET', `/repos/${this.repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(branch)}`);
    if (r.status === 404) throw new AppError('NOT_FOUND', `Branch „${branch}“ oder „${base}“ ist auf GitHub nicht zu finden – wurde gepusht?`);
    if (r.status === 403) throw new AppError('FORBIDDEN', this.permissionHint());
    if (r.status !== 200) throw new AppError('INTERNAL', `GitHub-Vergleich: HTTP ${r.status}`);
    return Number(r.data.ahead_by) || 0;
  }

  async findOpen(base: string, branch: string): Promise<PullRequest | null> {
    const r = await this.call('GET', `/repos/${this.repo}/pulls?state=open&base=${encodeURIComponent(base)}&head=${encodeURIComponent(`${this.owner}:${branch}`)}&per_page=1`);
    if (r.status === 403 || r.status === 404) throw new AppError('FORBIDDEN', this.permissionHint());
    if (r.status !== 200) throw new AppError('INTERNAL', `GitHub-PR-Suche: HTTP ${r.status}`);
    return Array.isArray(r.data) && r.data[0] ? (r.data[0] as PullRequest) : null;
  }

  async create(base: string, branch: string, title: string, body: string): Promise<PullRequest> {
    const r = await this.call('POST', `/repos/${this.repo}/pulls`, { title, head: branch, base, body });
    if (r.status === 201) return r.data as PullRequest;
    if (r.status === 403 || r.status === 404) throw new AppError('FORBIDDEN', this.permissionHint());
    const msg = (r.data?.errors?.[0]?.message as string | undefined) ?? (r.data?.message as string | undefined) ?? `HTTP ${r.status}`;
    throw new AppError('CONFLICT', `Pull Request konnte nicht angelegt werden: ${msg}`);
  }

  async get(number: number): Promise<PullRequest> {
    const r = await this.call('GET', `/repos/${this.repo}/pulls/${number}`);
    if (r.status !== 200) throw new AppError('INTERNAL', `GitHub-PR-Abfrage: HTTP ${r.status}`);
    return r.data as PullRequest;
  }

  /** @returns 'merged' | 'wait' (Pflicht-Prüfungen/Aktualisierung nötig) | Fehlertext als Exception */
  async merge(number: number, title: string): Promise<'merged' | 'wait' | 'behind'> {
    const r = await this.call('PUT', `/repos/${this.repo}/pulls/${number}/merge`, { merge_method: 'merge', commit_title: `${title} (#${number})` });
    if (r.status === 200) return 'merged';
    if (r.status === 403) throw new AppError('FORBIDDEN', this.permissionHint());
    const message = String(r.data?.message ?? `HTTP ${r.status}`);
    if (r.status === 405 || r.status === 409) {
      if (/conflict/i.test(message)) throw new AppError('GIT_CONFLICT', 'Der Pull Request hat Merge-Konflikte mit dem Ziel-Branch. Auf dem PC den Ziel-Branch in den Branch mergen (git merge origin/<ziel>), Konflikte lösen, committen und erneut ausrollen.');
      if (/not up to date|out-of-date|behind/i.test(message)) return 'behind';
      if (/status check|check|required|review|protected|expected|pending/i.test(message) || r.status === 405) return 'wait';
    }
    throw new AppError('CONFLICT', `GitHub verweigert den Merge: ${message}`);
  }

  async updateBranch(number: number): Promise<void> {
    await this.call('PUT', `/repos/${this.repo}/pulls/${number}/update-branch`, {});
  }
}

// ───────────────────────────── Ablauf ─────────────────────────────

interface WsRow {
  id: string;
  project_id: string;
  machine_id: string | null;
  local_path: string;
  branch: string | null;
  deploy_branch: string | null;
}

function loadWs(db: Database, id: string, projectId: string): WsRow {
  const ws = db.get<WsRow>('SELECT id, project_id, machine_id, local_path, branch, deploy_branch FROM workspaces WHERE id = ?', id);
  if (!ws || ws.project_id !== projectId) throw new AppError('NOT_FOUND', 'Workspace nicht gefunden');
  return ws;
}

function assertMachineReady(db: Database, ws: WsRow, action: string): void {
  if (!ws.machine_id) throw new AppError('AGENT_OFFLINE', `Workspace „${ws.local_path}“ ist keiner Maschine zugeordnet`);
  const m = db.get<{ name: string; agent_version: string | null; agent_status: string; revoked_at: string | null }>(
    'SELECT name, agent_version, agent_status, revoked_at FROM machines WHERE id = ?', ws.machine_id,
  );
  if (!m || m.revoked_at) throw new AppError('AGENT_OFFLINE', 'Maschine widerrufen oder unbekannt');
  if (m.agent_status !== 'online') throw new AppError('AGENT_OFFLINE', `Maschine „${m.name}“ ist nicht online`);
  if (!agentSupportsAction(m.agent_version, action)) {
    throw new AppError('VALIDATION', `Der Agent auf „${m.name}“ (Version ${m.agent_version ?? 'unbekannt'}) kennt diese Funktion noch nicht – bitte zuerst aktualisieren.`);
  }
}

function defaultBase(db: Database, project: string, target: WsRow): string {
  const p = db.get<{ default_branch: string | null }>('SELECT default_branch FROM projects WHERE id = ?', project);
  return target.deploy_branch || p?.default_branch || 'main';
}

export function rolloutDto(row: RolloutRow) {
  let steps: RolloutStep[] = [];
  try { steps = JSON.parse(row.steps_json) as RolloutStep[]; } catch { /* leer */ }
  return {
    id: row.id, project_id: row.project_id, source_workspace_id: row.source_workspace_id, target_workspace_id: row.target_workspace_id,
    branch: row.branch, base_branch: row.base_branch, pr_number: row.pr_number, pr_url: row.pr_url,
    status: row.status, steps, error: row.error, created_at: row.created_at, finished_at: row.finished_at,
  };
}

/** Läufe, die der Server nicht mehr ausführt (Neustart), als abgebrochen kennzeichnen. */
export function reapStaleRollouts(db: Database): void {
  const stale = db.all<{ id: string }>(`SELECT id FROM rollouts WHERE status = 'running'`).filter((r) => !running.has(r.id));
  for (const r of stale) {
    db.run(`UPDATE rollouts SET status = 'failed', error = 'Der Server wurde währenddessen neu gestartet – bitte erneut ausrollen (bereits erledigte Schritte werden übersprungen).', finished_at = ? WHERE id = ?`, new Date().toISOString(), r.id);
  }
}

export function getRollout(db: Database, id: string): RolloutRow | undefined {
  reapStaleRollouts(db);
  return db.get<RolloutRow>('SELECT * FROM rollouts WHERE id = ?', id);
}

export function listRollouts(db: Database, projectId: string, limit = 10): RolloutRow[] {
  reapStaleRollouts(db);
  return db.all<RolloutRow>('SELECT * FROM rollouts WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?', projectId, limit);
}

/** Prüft alles Nötige synchron (Rechte/Maschinen/GitHub-Zugang) und startet den Ablauf im Hintergrund. */
export function startRollout(ctx: AppContext, projectId: string, userId: string, userLabel: string, opts: RolloutOptions): RolloutRow {
  const { db } = ctx;
  if (opts.sourceWorkspaceId === opts.targetWorkspaceId) throw new AppError('VALIDATION', 'Quelle (PC) und Ziel (Server) müssen verschiedene Workspaces sein');
  const source = loadWs(db, opts.sourceWorkspaceId, projectId);
  const target = loadWs(db, opts.targetWorkspaceId, projectId);
  assertMachineReady(db, source, 'workspace.push');
  assertMachineReady(db, target, opts.deploy ? 'workspace.deploy' : 'workspace.sync');
  reapStaleRollouts(db);
  if (db.get(`SELECT 1 FROM rollouts WHERE project_id = ? AND status = 'running'`, projectId)) {
    throw new AppError('CONFLICT', 'Für dieses Projekt läuft bereits ein Ausrollen');
  }
  if (!ctx.vault) throw new AppError('VAULT_ERROR', 'Vault ist nicht initialisiert');
  const connector = db.get<{ config_json: string; secret_id: string | null }>(
    `SELECT config_json, secret_id FROM project_connectors WHERE project_id = ? AND type = 'github' ORDER BY created_at LIMIT 1`, projectId,
  );
  if (!connector) {
    const name = db.get<{ name: string }>('SELECT name FROM projects WHERE id = ?', projectId)?.name ?? projectId;
    const others = db.all<{ type: string; name: string }>('SELECT type, name FROM project_connectors WHERE project_id = ?', projectId);
    throw new AppError(
      'VALIDATION',
      `Das Projekt „${name}“ hat keinen GitHub-Konnektor (vorhanden: ${others.length ? others.map((c) => `${c.name} [${c.type}]`).join(', ') : 'keiner'}). ` +
        'Konnektor im Tab „Integrationen“ genau dieses Projekts anlegen – ein Konnektor eines anderen Projekts zählt nicht.',
    );
  }
  const secret = connector.secret_id ? db.get<{ vault_reference: string }>('SELECT vault_reference FROM secrets WHERE id = ?', connector.secret_id) : undefined;
  if (!secret || !ctx.vault.has(secret.vault_reference)) throw new AppError('SECRET_UNAVAILABLE', 'Der GitHub-Konnektor hat kein Token im Vault');
  const repo = (JSON.parse(connector.config_json) as { repo?: string }).repo;
  if (!repo) throw new AppError('VALIDATION', 'GitHub-Konnektor ohne Repository');
  const gh = new GitHubPulls(repo, ctx.vault.getString(secret.vault_reference), ctx.fetch ?? fetch);

  const base = defaultBase(db, projectId, target);
  const steps: RolloutStep[] = (['push', 'pr', 'merge', 'deploy'] as StepKey[]).map((key) => ({
    key, label: key === 'deploy' && !opts.deploy ? 'Server: Stand holen (Sync)' : STEP_LABELS[key], status: 'pending', detail: null,
  }));
  const id = randomUUID();
  db.run(
    `INSERT INTO rollouts (id, project_id, source_workspace_id, target_workspace_id, base_branch, status, steps_json, options_json, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?, ?)`,
    id, projectId, source.id, target.id, base, JSON.stringify(steps), JSON.stringify(opts), userId, new Date().toISOString(),
  );
  audit(db, {
    actor_type: 'user', actor_id: userId, actor_label: userLabel, action: 'rollout.start', project_id: projectId,
    target_type: 'rollout', target_id: id, result: 'success', detail: { source: source.id, target: target.id, base, deploy: opts.deploy },
  });
  running.add(id);
  void runRollout(ctx, id, userId, userLabel, { source, target, base, gh, opts, steps })
    .catch((e) => console.error('Ausrollen fehlgeschlagen unerwartet:', e))
    .finally(() => running.delete(id));
  return db.get<RolloutRow>('SELECT * FROM rollouts WHERE id = ?', id)!;
}

interface Run { source: WsRow; target: WsRow; base: string; gh: GitHubPulls; opts: RolloutOptions; steps: RolloutStep[] }

async function waitForCommand(db: Database, commandId: string): Promise<Record<string, any>> {
  const started = Date.now();
  let pickedUp = false;
  for (;;) {
    const c = db.get<{ status: string; result_json: string | null; error: string | null; started_at: string | null }>(
      'SELECT status, result_json, error, started_at FROM agent_commands WHERE id = ?', commandId,
    );
    if (!c) throw new AppError('NOT_FOUND', 'Auftrag verschwunden');
    if (c.status === 'done') { try { return c.result_json ? JSON.parse(c.result_json) : {}; } catch { return {}; } }
    if (c.status === 'failed' || c.status === 'expired') throw new AppError('INTERNAL', c.error ?? 'Auftrag fehlgeschlagen');
    if (c.status === 'running') pickedUp = true;
    const age = Date.now() - started;
    if (!pickedUp && age > rolloutTuning.pickupTimeoutMs) throw new AppError('AGENT_OFFLINE', 'Der Agent hat den Auftrag nicht abgeholt – ist die Maschine online?');
    if (age > rolloutTuning.commandTimeoutMs) throw new AppError('INTERNAL', 'Der Auftrag dauert ungewöhnlich lange – Ergebnis siehe Tab „Sync-Log“');
    await sleep(rolloutTuning.pollMs);
  }
}

async function runRollout(ctx: AppContext, id: string, userId: string, userLabel: string, run: Run): Promise<void> {
  const { db } = ctx;
  const save = (): void => { db.run('UPDATE rollouts SET steps_json = ? WHERE id = ?', JSON.stringify(run.steps), id); };
  const step = (key: StepKey): RolloutStep => run.steps.find((s) => s.key === key)!;
  const set = (key: StepKey, status: StepStatus, detail: string | null = null): void => { const s = step(key); s.status = status; s.detail = detail; save(); };
  const queue = (ws: WsRow, action: 'workspace.push' | 'workspace.sync' | 'workspace.deploy', payload: Record<string, unknown>): string =>
    enqueueCommand(db, { machineId: ws.machine_id!, action, payload: { workspace_id: ws.id, local_path: ws.local_path, ...payload }, requestedBy: userId });

  let current: StepKey = 'push';
  let branch = '';
  let title = '';
  let prNumber: number | null = null;
  try {
    // 1) PC pushen
    set('push', 'running');
    const pushed = await waitForCommand(db, queue(run.source, 'workspace.push', {}));
    branch = String(pushed.branch ?? '');
    if (!branch || branch === 'HEAD') throw new AppError('VALIDATION', 'Auf dem PC ist kein Branch ausgecheckt');
    const dirty = Number(pushed.git?.files?.length ?? 0);
    const pushedCount = Number(pushed.pushed ?? 0);
    set('push', 'done', `${branch}: ${pushedCount} Commit(s) gepusht${dirty > 0 ? ` – ${dirty} nicht committete Änderung(en) auf dem PC sind NICHT enthalten` : ''}`);
    db.run('UPDATE rollouts SET branch = ? WHERE id = ?', branch, id);
    title = (run.opts.title?.trim() || `Ausrollen: ${branch}`).slice(0, 200);

    // 2) Pull Request
    current = 'pr';
    if (branch === run.base) {
      set('pr', 'skipped', `Der PC steht auf „${run.base}“ – kein Pull Request nötig`);
      set('merge', 'skipped', 'Kein Pull Request nötig');
    } else {
      set('pr', 'running');
      const ahead = await run.gh.aheadBy(run.base, branch);
      if (ahead === 0) {
        set('pr', 'skipped', `„${branch}“ ist bereits in „${run.base}“ enthalten`);
        set('merge', 'skipped', 'Nichts zu mergen');
      } else {
        let pr = await run.gh.findOpen(run.base, branch);
        const reused = !!pr;
        if (!pr) pr = await run.gh.create(run.base, branch, title, `Automatisch angelegt von DevDeck („Ausrollen“) durch ${userLabel}.\n\nBranch \`${branch}\` → \`${run.base}\` (${ahead} Commit(s)).`);
        prNumber = pr.number;
        db.run('UPDATE rollouts SET pr_number = ?, pr_url = ? WHERE id = ?', pr.number, pr.html_url, id);
        set('pr', 'done', `${reused ? 'Offenen Pull Request wiederverwendet' : 'Pull Request angelegt'}: #${pr.number} (${ahead} Commit(s))`);

        // 3) Merge
        current = 'merge';
        set('merge', 'running');
        const deadline = Date.now() + (run.opts.waitForChecks ? rolloutTuning.checksTimeoutMs : 0);
        let updated = false;
        for (;;) {
          const cur = await run.gh.get(pr.number);
          if (cur.merged) { set('merge', 'done', `#${pr.number} ist gemergt`); break; }
          if (cur.state !== 'open') throw new AppError('CONFLICT', `Der Pull Request #${pr.number} wurde geschlossen, ohne zu mergen`);
          const outcome = await run.gh.merge(pr.number, title);
          if (outcome === 'merged') { set('merge', 'done', `#${pr.number} gemergt`); break; }
          if (outcome === 'behind' && !updated) { await run.gh.updateBranch(pr.number); updated = true; }
          if (Date.now() >= deadline) {
            throw new AppError('CONFLICT', run.opts.waitForChecks
              ? `Der Pull Request #${pr.number} ist nach ${Math.round(rolloutTuning.checksTimeoutMs / 60_000)} Minuten noch nicht mergebar (Prüfungen/Freigabe fehlen). Er bleibt offen – später erneut ausrollen.`
              : `Der Pull Request #${pr.number} ist noch nicht mergebar (Prüfungen laufen oder Freigabe fehlt). „Auf grüne Prüfungen warten“ einschalten oder später erneut ausrollen.`);
          }
          set('merge', 'running', `Warte auf Prüfungen/Freigabe für #${pr.number} …`);
          await sleep(rolloutTuning.checksPollMs);
        }
      }
    }

    // 4) Server
    current = 'deploy';
    set('deploy', 'running');
    if (run.opts.deploy) {
      const out = await waitForCommand(db, queue(run.target, 'workspace.deploy', { branch: run.base }));
      set('deploy', 'done', out.up_to_date ? `Kein neuer Code – Dienste neu gestartet (${run.base})` : `${run.base}: ${out.from ?? '?'} → ${out.to ?? '?'}, Dienste neu gestartet`);
    } else {
      await waitForCommand(db, queue(run.target, 'workspace.sync', {}));
      set('deploy', 'done', 'Server-Workspace synchronisiert (ohne Dienste neu zu starten)');
    }
    db.run(`UPDATE rollouts SET status = 'done', finished_at = ? WHERE id = ?`, new Date().toISOString(), id);
    audit(db, { actor_type: 'user', actor_id: userId, actor_label: userLabel, action: 'rollout.finish', project_id: run.source.project_id, target_type: 'rollout', target_id: id, result: 'success', detail: { branch, base: run.base, pr: prNumber } });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    set(current, 'failed', message.slice(0, 1000));
    save();
    db.run(`UPDATE rollouts SET status = 'failed', error = ?, finished_at = ? WHERE id = ?`, message.slice(0, 1000), new Date().toISOString(), id);
    audit(db, { actor_type: 'user', actor_id: userId, actor_label: userLabel, action: 'rollout.finish', project_id: run.source.project_id, target_type: 'rollout', target_id: id, result: 'failure', detail: { step: current, error: message.slice(0, 300), branch, pr: prNumber } });
  }
}
