import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import {
  AppError,
  BACKUP_MODES,
  BACKUP_TARGET_MISSING,
  RESTORE_CONFIRM_PHRASE,
  agentSupportsAction,
  backupReleaseProblem,
  backupSourceProblem,
  isLockedPath,
  isBackupDue,
  isPathWithin,
  nextScheduledRun,
  normalizeBackupRetention,
  normalizeBackupSchedule,
  normalizeBackupSources,
  syncRootName,
  syncTargetProblem,
  type BackupBundleInfo,
  type BackupMode,
  type BackupReport,
  type BackupRetention,
  type BackupSchedule,
  type BackupSource,
  type ProjectKind,
  type SyncResult,
} from '@devdeck/shared';
import type { AppContext } from '../context.js';
import type { MachineRecord } from '../auth/middleware.js';
import { audit } from './audit.js';
import { enqueueCommand } from './provisioning.js';
import { assertFolderFree, folderKey, folderUsers } from './backupFolders.js';
import { endTransfer, startTransfer, sweepTransfers } from './backupTransfers.js';
import { assertMachineBindable, assertMachineOwned, assertSafeBackupDir, assertSourcePathsAllowed } from './machineBinding.js';
import { getReplica, replicaDto, requestReplicaSync } from './backupReplicas.js';

export interface JobRow {
  id: string;
  project_id: string;
  name: string;
  /** Maschine, die sichert (liest die Quellen) */
  machine_id: string;
  /** Maschine mit dem Zielordner; NULL = dieselbe */
  target_machine_id: string | null;
  mode: BackupMode;
  target_dir: string;
  sources_json: string;
  schedule_json: string;
  retention_json: string;
  enabled: number;
  last_triggered_at: string | null;
  /** 1 = im Zielordner liegen Backups dieses Jobs; fehlen sie später, ist das Laufwerk nicht eingebunden */
  target_used: number;
  /** Fälliger Lauf wartet, z. B. auf eine ausgeschaltete Maschine */
  waiting_since: string | null;
  waiting_reason: string | null;
  /** Wiederholungen seit dem letzten planmäßigen Lauf */
  retry_count: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface BackupRow {
  id: string;
  job_id: string;
  project_id: string;
  bundle_name: string | null;
  status: string;
  trigger_kind: string;
  origin: string;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
  size_bytes: number | null;
  summary_json: string | null;
  progress: string | null;
  error: string | null;
  verified_at: string | null;
  verify_json: string | null;
}

interface RestoreRow {
  id: string;
  job_id: string;
  bundle_name: string;
  status: string;
  requested_by: string | null;
  started_at: string;
  updated_at: string;
  finished_at: string | null;
  progress: string | null;
  summary_json: string | null;
  error: string | null;
}

interface Actor {
  id: string | null;
  label: string;
  type: 'user' | 'system';
}

const parse = <T>(v: string | null | undefined, fallback: T): T => {
  try {
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
};

/** Pfadlogik der Ziel-Maschine (der Server kann ein anderes Betriebssystem haben als der Agent). */
const pathFor = (platform: string): typeof path.posix => (platform === 'win32' ? path.win32 : path.posix);

export function getJob(ctx: AppContext, projectId: string, jobId: string): JobRow {
  const job = ctx.db.get<JobRow>('SELECT * FROM backup_jobs WHERE id = ? AND project_id = ?', jobId, projectId);
  if (!job) throw new AppError('NOT_FOUND', 'Backup-Job nicht gefunden');
  return job;
}

function loadMachine(ctx: AppContext, machineId: string): MachineRecord {
  const m = ctx.db.get<MachineRecord>('SELECT * FROM machines WHERE id = ?', machineId);
  if (!m || m.revoked_at) throw new AppError('NOT_FOUND', 'Maschine nicht gefunden oder widerrufen');
  return m;
}

/** Die Maschine muss online sein und ein Agent-Release mit Backup-Funktionen haben. */
function assertMachineReady(machine: MachineRecord, action: 'backup.run' | 'backup.scan' | 'backup.restore' | 'backup.detect' | 'backup.receive' | 'backup.released_paths', needOnline: boolean): void {
  if (!agentSupportsAction(machine.agent_version, action)) {
    throw new AppError(
      'VALIDATION',
      `Der Agent auf „${machine.name}“ (Version ${machine.agent_version ?? 'unbekannt'}) kennt ${action === 'backup.receive' ? 'diese Art von Backup' : action === 'backup.released_paths' ? 'Backups aus Programm- und freigegebenen Ordnern' : 'die Backup-Funktionen'} noch nicht. ` +
        'Bitte zuerst aktualisieren: System → „Server aktualisieren“ (mit „Agents mit aktualisieren“) oder Maschinen → „Agent updaten“.',
    );
  }
  if (needOnline && machine.agent_status !== 'online') {
    throw new AppError('AGENT_OFFLINE', `Maschine „${machine.name}“ ist nicht online`);
  }
}

/** Freigegebene Systemordner einer Maschine (nur als Quelle in „Nur Backup“-Projekten). */
export const releasedPaths = (ctx: AppContext, machineId: string): string[] =>
  parse<string[]>(ctx.db.get<{ j: string | null }>('SELECT backup_released_json AS j FROM machines WHERE id = ?', machineId)?.j ?? null, []);

/** Liste der Freigaben prüfen und vereinheitlichen. */
export function normalizeReleasedPaths(platform: string, input: unknown): string[] {
  if (!Array.isArray(input) || input.length > 30) throw new AppError('VALIDATION', 'paths muss eine Liste mit höchstens 30 Ordnern sein');
  const out = new Map<string, string>();
  for (const raw of input) {
    if (typeof raw !== 'string' || raw.length > 500) throw new AppError('VALIDATION', 'Ungültiger Ordner');
    const dir = raw.trim();
    if (!dir) continue;
    const problem = backupReleaseProblem(platform, dir);
    if (problem) throw new AppError('VALIDATION', problem);
    out.set(folderKey(platform, dir), pathFor(platform).resolve(dir));
  }
  return [...out.values()];
}

/** Ältere Agents sperren Programm- und Systemordner noch fest. */
function assertLockedSourcesSupported(machine: MachineRecord, sources: BackupSource[]): void {
  if (sources.some((s) => s.kind === 'path' && isLockedPath(machine.platform, String(s.config.path)))) assertMachineReady(machine, 'backup.released_paths', false);
}

function validateTargetDir(machine: MachineRecord, dir: unknown): string {
  if (typeof dir !== 'string' || dir.trim() === '' || dir.length > 500) throw new AppError('VALIDATION', 'Backup-Ordner fehlt');
  const p = pathFor(machine.platform);
  if (!p.isAbsolute(dir)) throw new AppError('VALIDATION', `Der Backup-Ordner muss ein absoluter Pfad auf „${machine.name}“ sein`);
  const resolved = p.resolve(dir);
  if (p.dirname(resolved) === resolved) throw new AppError('VALIDATION', 'Das Wurzelverzeichnis ist als Backup-Ordner nicht zulässig');
  assertSafeBackupDir(machine.platform, resolved);
  return resolved;
}

export interface JobInput {
  name?: unknown;
  machine_id?: unknown;
  /** leer = Ziel auf derselben Maschine (nur „Nur Backup“-Projekte) */
  target_machine_id?: unknown;
  mode?: unknown;
  target_dir?: unknown;
  sources?: unknown;
  /** Zielordner neu beginnen lassen, obwohl die bisherigen Backups fehlen */
  reset_target?: unknown;
  schedule?: unknown;
  retention?: unknown;
  enabled?: unknown;
}

function jobName(v: unknown): string {
  if (typeof v !== 'string' || v.trim() === '' || v.length > 120) throw new AppError('VALIDATION', 'Name fehlt oder ist zu lang');
  return v.trim();
}

/** Maschine, auf der die Backups eines Jobs liegen. */
const storageMachineId = (job: JobRow): string => job.target_machine_id ?? job.machine_id;

export const projectKind = (ctx: AppContext, projectId: string): ProjectKind =>
  ctx.db.get<{ kind: ProjectKind }>('SELECT kind FROM projects WHERE id = ?', projectId)?.kind ?? 'coding';

const targetMachineInput = (v: unknown, sourceId: string): string | null => (typeof v !== 'string' || v === '' || v === sourceId ? null : v);

interface JobPlan {
  mode: BackupMode;
  machine: MachineRecord;
  storage: MachineRecord;
  targetDir: string;
  sources: BackupSource[];
  retention: BackupRetention;
}

/** Regeln, die von der Projektart abhängen: „Nur Backup“ sichert beliebige Pfade, Coding-Projekte wie bisher Datenquellen des Projekts. */
function assertPlanAllowed(ctx: AppContext, projectId: string, plan: JobPlan, actor: Actor): void {
  const { machine, storage, sources } = plan;
  if (projectKind(ctx, projectId) !== 'backup') {
    if (plan.mode !== 'versions' || storage.id !== machine.id) throw new AppError('VALIDATION', 'Sync und ein Ziel auf einer anderen Maschine gibt es nur in „Nur Backup“-Projekten');
    if (sources.some((s) => s.kind === 'path')) throw new AppError('VALIDATION', 'Beliebige Dateien und Ordner lassen sich nur in „Nur Backup“-Projekten sichern');
    assertSourcePathsAllowed(ctx, projectId, machine, sources);
    // Ältere Agents lehnen „nur nach Anzahl“ ab
    if (plan.retention.keep_days === 0) assertMachineReady(machine, 'backup.receive', false);
    return;
  }
  assertMachineOwned(ctx, machine.id, actor);
  assertMachineOwned(ctx, storage.id, actor);
  assertMachineReady(machine, 'backup.receive', false);
  assertMachineReady(storage, 'backup.receive', false);
  const released = releasedPaths(ctx, machine.id);
  const names = new Set<string>();
  for (const s of sources) {
    if (s.kind !== 'path') throw new AppError('VALIDATION', '„Nur Backup“-Projekte sichern Dateien und Ordner – andere Quellen gehören in ein Coding-Projekt');
    const file = String(s.config.path);
    const problem = backupSourceProblem(machine.platform, file, released);
    if (problem) throw new AppError('VALIDATION', problem);
    if (storage.id === machine.id && (isPathWithin(machine.platform, file, plan.targetDir) || (plan.mode === 'sync' && isPathWithin(machine.platform, plan.targetDir, file)))) {
      throw new AppError('VALIDATION', `Quelle „${file}“ und Zielordner liegen ineinander – bitte einen anderen Zielordner wählen`);
    }
    const root = syncRootName(machine.platform, file).toLowerCase();
    if (plan.mode === 'sync' && names.has(root)) throw new AppError('VALIDATION', `Zwei Quellen heißen „${root}“ – bei Sync bitte ein eigenes Backup je Quelle anlegen`);
    names.add(root);
  }
  assertLockedSourcesSupported(machine, sources);
  const target = plan.mode === 'sync' ? syncTargetProblem(storage.platform, plan.targetDir) : null;
  if (target) throw new AppError('VALIDATION', target);
}

/**
 * Pfad-Quellen bekommen ihre Kennung aus dem Pfad: Die Archive heißen danach, und ein geänderter Pfad darf nie das Archiv
 * eines anderen Ordners beim Restore treffen.
 */
function readSources(machine: MachineRecord, input: unknown): BackupSource[] {
  const sources = normalizeBackupSources(input).map((s) => {
    if (s.kind !== 'path') return s;
    const key = folderKey(machine.platform, String(s.config.path));
    return { ...s, id: `p-${createHash('sha256').update(key).digest('hex').slice(0, 16)}`, label: (syncRootName(machine.platform, String(s.config.path)) || 'Pfad').slice(0, 120) };
  });
  if (new Set(sources.map((s) => s.id)).size < sources.length) throw new AppError('VALIDATION', 'Eine Datei oder ein Ordner steht doppelt in der Liste');
  return sources;
}

function jobMode(v: unknown): BackupMode {
  if (!(BACKUP_MODES as readonly unknown[]).includes(v)) throw new AppError('VALIDATION', 'Modus muss versions oder sync sein');
  return v as BackupMode;
}

export function createJob(ctx: AppContext, projectId: string, input: JobInput, actor: Actor): JobRow {
  const machine = loadMachine(ctx, String(input.machine_id ?? ''));
  assertMachineBindable(ctx, machine.id, projectId, actor);
  const targetMachineId = targetMachineInput(input.target_machine_id, machine.id);
  const storage = targetMachineId ? loadMachine(ctx, targetMachineId) : machine;
  const mode = jobMode(input.mode ?? 'versions');
  const name = jobName(input.name ?? 'Standard');
  const sources = readSources(machine, input.sources);
  const schedule = normalizeBackupSchedule(input.schedule);
  const retention = normalizeBackupRetention(input.retention);
  const targetDir = validateTargetDir(storage, input.target_dir);
  assertPlanAllowed(ctx, projectId, { mode, machine, storage, targetDir, sources, retention }, actor);
  if (ctx.db.get('SELECT 1 FROM backup_jobs WHERE project_id = ? AND name = ?', projectId, name)) {
    throw new AppError('CONFLICT', 'Ein Job mit diesem Namen existiert bereits');
  }
  assertFolderFree(ctx, storage, targetDir, { type: 'job', key: '' });
  const id = randomUUID();
  const now = new Date().toISOString();
  // Ein neuer Job löst nicht sofort einen geplanten Lauf aus: der Zeitplan beginnt jetzt.
  ctx.db.run(
    `INSERT INTO backup_jobs (id, project_id, name, machine_id, target_machine_id, mode, target_dir, sources_json, schedule_json, retention_json,
                              enabled, last_triggered_at, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
    id, projectId, name, machine.id, targetMachineId, mode, targetDir, JSON.stringify(sources), JSON.stringify(schedule), JSON.stringify(retention), now, actor.id, now, now,
  );
  audit(ctx.db, { actor_type: actor.type, actor_id: actor.id, actor_label: actor.label, action: 'project.backup.job.create', project_id: projectId, machine_id: machine.id, target_type: 'backup_job', target_id: id, result: 'success', detail: { name, mode, target_dir: targetDir, ...(targetMachineId ? { target_machine: storage.name } : {}), sources: sources.map((s) => (s.kind === 'path' ? String(s.config.path) : s.kind)) } });
  return getJob(ctx, projectId, id);
}

export function updateJob(ctx: AppContext, projectId: string, jobId: string, input: JobInput, actor: Actor): JobRow {
  const job = getJob(ctx, projectId, jobId);
  const machine = loadMachine(ctx, input.machine_id === undefined ? job.machine_id : String(input.machine_id));
  if (machine.id !== job.machine_id) assertMachineBindable(ctx, machine.id, projectId, actor);
  const name = input.name === undefined ? job.name : jobName(input.name);
  const sources = input.sources === undefined ? parse<BackupSource[]>(job.sources_json, []) : readSources(machine, input.sources);
  const schedule = input.schedule === undefined ? parse<BackupSchedule>(job.schedule_json, normalizeBackupSchedule({ mode: 'off' })) : normalizeBackupSchedule(input.schedule);
  const retention = input.retention === undefined ? parse<BackupRetention>(job.retention_json, normalizeBackupRetention({})) : normalizeBackupRetention(input.retention);
  const targetMachineId = targetMachineInput(input.target_machine_id === undefined ? job.target_machine_id : input.target_machine_id, machine.id);
  const storage = targetMachineId ? loadMachine(ctx, targetMachineId) : machine;
  const mode = input.mode === undefined ? job.mode : jobMode(input.mode);
  const targetDir = input.target_dir === undefined && storage.id === storageMachineId(job) ? job.target_dir : validateTargetDir(storage, input.target_dir ?? job.target_dir);
  const moved = storage.id !== storageMachineId(job) || folderKey(storage.platform, targetDir) !== folderKey(storage.platform, job.target_dir);
  if (input.sources !== undefined || input.retention !== undefined || machine.id !== job.machine_id || moved || mode !== job.mode) {
    assertPlanAllowed(ctx, projectId, { mode, machine, storage, targetDir, sources, retention }, actor);
  }
  if (moved) assertFolderFree(ctx, storage, targetDir, { type: 'job', key: jobId });
  if (mode !== job.mode && !moved) throw new AppError('VALIDATION', 'Beim Wechsel zwischen Versionen und Sync bitte einen neuen Zielordner angeben');
  if ((moved || mode !== job.mode || machine.id !== job.machine_id) && activeRun(ctx, jobId)) throw new AppError('CONFLICT', 'Gerade läuft ein Backup – bitte warten, bis es fertig ist');
  const replica = getReplica(ctx, 'job', jobId);
  if (replica && (mode === 'sync' || replica.machine_id === storage.id)) {
    throw new AppError('CONFLICT', mode === 'sync' ? 'Dieses Backup hat eine Replik. Sie gibt es nur mit Versionen – bitte zuerst die Replik entfernen' : 'Auf dieser Maschine liegt schon die Replik dieses Backups – bitte zuerst die Replik entfernen');
  }
  if (name !== job.name && ctx.db.get('SELECT 1 FROM backup_jobs WHERE project_id = ? AND name = ? AND id <> ?', projectId, name, jobId)) {
    throw new AppError('CONFLICT', 'Ein Job mit diesem Namen existiert bereits');
  }
  const targetUsed = moved || mode !== job.mode || input.reset_target === true ? 0 : job.target_used;
  const enabled = input.enabled === undefined ? job.enabled : input.enabled === false || input.enabled === 0 ? 0 : 1;
  ctx.db.run(
    `UPDATE backup_jobs SET name = ?, machine_id = ?, target_machine_id = ?, mode = ?, target_dir = ?, sources_json = ?, schedule_json = ?, retention_json = ?, enabled = ?, updated_at = ?,
       target_used = ?, waiting_since = NULL, waiting_reason = NULL, retry_count = 0
     WHERE id = ?`,
    name, machine.id, targetMachineId, mode, targetDir, JSON.stringify(sources), JSON.stringify(schedule), JSON.stringify(retention), enabled, new Date().toISOString(), targetUsed, jobId,
  );
  audit(ctx.db, { actor_type: actor.type, actor_id: actor.id, actor_label: actor.label, action: 'project.backup.job.update', project_id: projectId, machine_id: machine.id, target_type: 'backup_job', target_id: jobId, result: 'success', detail: { name, mode, target_dir: targetDir, ...(sources.some((s) => s.kind === 'path') ? { sources: sources.map((s) => String(s.config.path)) } : {}) } });
  return getJob(ctx, projectId, jobId);
}

/** Löscht nur den Job und die Verzeichniseinträge in DevDeck – Backup-Dateien auf der Maschine bleiben unangetastet. */
export function deleteJob(ctx: AppContext, projectId: string, jobId: string, actor: Actor): void {
  const job = getJob(ctx, projectId, jobId);
  ctx.db.run('DELETE FROM backup_jobs WHERE id = ?', jobId);
  audit(ctx.db, { actor_type: actor.type, actor_id: actor.id, actor_label: actor.label, action: 'project.backup.job.delete', project_id: projectId, machine_id: job.machine_id, target_type: 'backup_job', target_id: jobId, result: 'success', detail: { name: job.name, files_kept_in: job.target_dir } });
}

function activeRun(ctx: AppContext, jobId: string): boolean {
  return Boolean(
    ctx.db.get(`SELECT 1 FROM project_backups WHERE job_id = ? AND status IN ('queued','running')`, jobId) ||
      ctx.db.get(`SELECT 1 FROM backup_restores WHERE job_id = ? AND status = 'running'`, jobId),
  );
}

/** Backup anstoßen (Agent führt aus). `retry`: Wiederholung eines fehlgeschlagenen geplanten Laufs. Liefert die Lauf-ID. */
export function startRun(ctx: AppContext, job: JobRow, trigger: 'manual' | 'schedule', actor: Actor, retry = false): string {
  const machine = loadMachine(ctx, job.machine_id);
  const plain = job.mode === 'versions' && !job.target_machine_id && !parse<BackupSource[]>(job.sources_json, []).some((s) => s.kind === 'path');
  assertMachineReady(machine, plain ? 'backup.run' : 'backup.receive', true);
  assertLockedSourcesSupported(machine, parse<BackupSource[]>(job.sources_json, []));
  if (job.target_machine_id) assertMachineReady(loadMachine(ctx, job.target_machine_id), 'backup.receive', true);
  if (activeRun(ctx, job.id)) throw new AppError('CONFLICT', 'Für diesen Job läuft bereits ein Backup oder Restore');
  const runId = randomUUID();
  const now = new Date().toISOString();
  ctx.db.transaction(() => {
    ctx.db.run(
      `INSERT INTO project_backups (id, job_id, project_id, status, trigger_kind, origin, created_at, updated_at, progress)
       VALUES (?, ?, ?, 'queued', ?, 'devdeck', ?, ?, 'Wartet auf den Agenten …')`,
      runId, job.id, job.project_id, trigger, now, now,
    );
    // Eine Wiederholung verschiebt den Zeitplan nicht
    if (retry) ctx.db.run('UPDATE backup_jobs SET retry_count = retry_count + 1 WHERE id = ?', job.id);
    else ctx.db.run('UPDATE backup_jobs SET last_triggered_at = ?, waiting_since = NULL, waiting_reason = NULL, retry_count = 0 WHERE id = ?', now, job.id);
  });
  if (job.target_machine_id) startTransfer(ctx, job, runId, actor.id, trigger);
  else enqueueCommand(ctx.db, {
    machineId: machine.id,
    action: 'backup.run',
    payload: {
      job_id: job.id,
      run_id: runId,
      target_dir: job.target_dir,
      target_known: job.target_used === 1,
      sources: parse(job.sources_json, []),
      released_paths: releasedPaths(ctx, machine.id),
      retention: parse(job.retention_json, {}),
      ...(job.mode === 'sync' ? { mode: job.mode } : {}),
      trigger,
    },
    requestedBy: actor.id,
    ttlSeconds: 30 * 60,
  });
  audit(ctx.db, { actor_type: actor.type, actor_id: actor.id, actor_label: actor.label, action: 'project.backup.run', project_id: job.project_id, machine_id: machine.id, target_type: 'backup_job', target_id: job.id, result: 'success', detail: { trigger, run_id: runId } });
  return runId;
}

/** Backup-Ordner auf der Maschine einlesen (vorhandene Backups erkennen) und optional ein Backup prüfen. */
export function requestScan(ctx: AppContext, job: JobRow, requestedBy: string | null, verifyBundle?: string): string {
  if (job.mode === 'sync') throw new AppError('CONFLICT', 'Bei Sync gibt es keine einzelnen Backups zum Einlesen oder Prüfen');
  const machine = loadMachine(ctx, storageMachineId(job));
  assertMachineReady(machine, 'backup.scan', false);
  return enqueueCommand(ctx.db, {
    machineId: machine.id,
    action: 'backup.scan',
    payload: { job_id: job.id, target_dir: job.target_dir, target_known: job.target_used === 1, ...(verifyBundle ? { verify_bundle: verifyBundle } : {}) },
    requestedBy,
    ttlSeconds: 7 * 86_400, // wird nachgeholt, sobald eine Offline-Maschine wieder da ist
  });
}

export interface RestoreRequest {
  job: JobRow;
  backup: BackupRow;
  sourceIds: string[];
  user: { id: string; email: string };
}

/**
 * Restore anstoßen. Der Aufrufer (Route) hat bereits geprüft: Browser-Sitzung, Projekt-Owner, Bestätigungstext.
 * Hier wird der Bestätigungsnachweis ins Kommando geschrieben, damit der Agent ihn erneut prüft.
 */
export function startRestore(ctx: AppContext, req: RestoreRequest): string {
  const { job, backup, user } = req;
  if (backup.status !== 'success' || !backup.bundle_name) throw new AppError('CONFLICT', 'Nur erfolgreiche Backups lassen sich wiederherstellen');
  if (job.target_machine_id) throw new AppError('CONFLICT', 'Dieses Backup liegt auf einer anderen Maschine – bitte die Dateien von dort zurückkopieren');
  const machine = loadMachine(ctx, job.machine_id);
  assertMachineReady(machine, 'backup.restore', true);
  if (activeRun(ctx, job.id)) throw new AppError('CONFLICT', 'Für diesen Job läuft bereits ein Backup oder Restore');
  const sources = parse<BackupSource[]>(job.sources_json, []);
  // Freigaben gelten nur zum Lesen: In Systemordner schreibt DevDeck nie zurück
  const readOnly = sources.find((s) => s.kind === 'path' && req.sourceIds.includes(s.id) && backupSourceProblem(machine.platform, String(s.config.path)));
  if (readOnly) throw new AppError('CONFLICT', `„${String(readOnly.config.path)}“ ist ein Systemordner – bitte die Dateien von Hand aus dem Backup zurückkopieren`);
  const known = new Set(sources.map((s) => s.id));
  for (const id of req.sourceIds) if (!known.has(id)) throw new AppError('VALIDATION', `Unbekannte Quelle: ${id}`);

  const restoreId = randomUUID();
  const safetyRunId = randomUUID();
  const now = new Date().toISOString();
  ctx.db.transaction(() => {
    ctx.db.run(
      `INSERT INTO backup_restores (id, job_id, project_id, bundle_name, status, requested_by, started_at, updated_at, progress)
       VALUES (?, ?, ?, ?, 'running', ?, ?, ?, 'Wartet auf den Agenten …')`,
      restoreId, job.id, job.project_id, backup.bundle_name, user.id, now, now,
    );
    ctx.db.run(
      `INSERT INTO project_backups (id, job_id, project_id, status, trigger_kind, origin, created_at, updated_at, progress)
       VALUES (?, ?, ?, 'queued', 'restore-safety', 'devdeck', ?, ?, 'Sicherheits-Backup vor dem Restore')`,
      safetyRunId, job.id, job.project_id, now, now,
    );
  });
  enqueueCommand(ctx.db, {
    machineId: machine.id,
    action: 'backup.restore',
    payload: {
      job_id: job.id,
      restore_id: restoreId,
      safety_run_id: safetyRunId,
      target_dir: job.target_dir,
      bundle_name: backup.bundle_name,
      sources,
      retention: parse(job.retention_json, {}),
      source_ids: req.sourceIds,
      confirmation: { phrase: RESTORE_CONFIRM_PHRASE, by: user.email, at: now },
    },
    requestedBy: user.id,
    ttlSeconds: 15 * 60,
  });
  audit(ctx.db, { actor_type: 'user', actor_id: user.id, actor_label: user.email, action: 'project.backup.restore', project_id: job.project_id, machine_id: machine.id, target_type: 'backup_job', target_id: job.id, result: 'success', detail: { bundle: backup.bundle_name, sources: req.sourceIds, restore_id: restoreId } });
  return restoreId;
}

function str(v: unknown, max: number): string | null {
  return typeof v === 'string' ? v.slice(0, max) : null;
}

function int(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

function cleanBundles(v: unknown): BackupBundleInfo[] {
  if (!Array.isArray(v)) return [];
  const out: BackupBundleInfo[] = [];
  for (const raw of v.slice(0, 2000)) {
    const b = (raw ?? {}) as Record<string, unknown>;
    const name = str(b.name, 40);
    const created = str(b.created_at, 40);
    if (!name || !/^\d{4}-\d{2}-\d{2}_\d{6}$/.test(name) || !created || Number.isNaN(Date.parse(created))) continue;
    const verify = (b.verify ?? null) as { ok?: unknown; problems?: unknown } | null;
    out.push({
      name,
      created_at: new Date(created).toISOString(),
      size_bytes: int(b.size_bytes) ?? 0,
      format: b.format === 'devdeck' ? 'devdeck' : 'legacy',
      summary: b.summary && typeof b.summary === 'object' ? (b.summary as Record<string, unknown>) : {},
      ...(verify ? { verify: { ok: verify.ok === true, problems: Array.isArray(verify.problems) ? verify.problems.map((p) => String(p).slice(0, 300)).slice(0, 20) : [] } } : {}),
    });
  }
  return out;
}

function cleanSync(raw: unknown): SyncResult {
  const s = (raw ?? null) as Record<string, unknown> | null;
  if (!s || typeof s !== 'object') throw new AppError('VALIDATION', 'Ergebnis ohne Angaben zum Sync');
  return {
    files: int(s.files) ?? 0, bytes: int(s.bytes) ?? 0, copied: int(s.copied) ?? 0, copied_bytes: int(s.copied_bytes) ?? 0, links: int(s.links) ?? 0,
    problem_count: int(s.problem_count) ?? 0, problems: Array.isArray(s.problems) ? s.problems.slice(0, 20).map((p) => String(p).slice(0, 300)) : [],
  };
}

const markTargetUsed = (ctx: AppContext, jobId: string): void => void ctx.db.run('UPDATE backup_jobs SET target_used = 1 WHERE id = ? AND target_used = 0', jobId);

/** Bei Sync ersetzt jeder Lauf den vorigen – im Verlauf bleiben die letzten Läufe und immer der letzte erfolgreiche. */
const SYNC_HISTORY = 30;

/** Sync-Lauf abschließen. Konnten einzelne Dateien nicht gesichert werden, gilt er als fehlgeschlagen – die übrigen Dateien sind trotzdem aktuell. */
export function finishSyncRun(ctx: AppContext, job: JobRow, runId: string, s: SyncResult): void {
  const now = new Date().toISOString();
  const { db } = ctx;
  const ok = s.problem_count === 0;
  const { problems, ...numbers } = s;
  markTargetUsed(ctx, job.id);
  const error = ok ? null : `${s.problem_count} ${s.problem_count === 1 ? 'Datei' : 'Dateien'} nicht gesichert, alle anderen sind aktuell. ${problems.slice(0, 5).join('; ')}${s.problem_count > 5 ? ' …' : ''}`.slice(0, 1000);
  db.transaction(() => {
    db.run(
      `UPDATE project_backups SET status = ?, size_bytes = ?, summary_json = ?, progress = NULL, error = ?, updated_at = ?, finished_at = ? WHERE id = ?`,
      ok ? 'success' : 'failed', s.bytes, JSON.stringify({ sync: { ...numbers, problems } }), error, now, now, runId,
    );
    db.run(
      `DELETE FROM project_backups WHERE job_id = ? AND status IN ('success','failed')
         AND rowid NOT IN (SELECT rowid FROM project_backups WHERE job_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?)
         AND rowid <> COALESCE((SELECT rowid FROM project_backups WHERE job_id = ? AND status = 'success' ORDER BY created_at DESC, rowid DESC LIMIT 1), -1)`,
      job.id, job.id, SYNC_HISTORY, job.id,
    );
  });
  endTransfer(ctx, runId);
  audit(db, { actor_type: 'agent', actor_id: job.machine_id, actor_label: 'backup', action: 'project.backup.finish', project_id: job.project_id, machine_id: job.machine_id, target_type: 'backup_job', target_id: job.id, result: ok ? 'success' : 'failure', detail: { run_id: runId, sync: numbers } });
}

/** Vorhandene Backups übernehmen/aktualisieren. `authoritative`: Einträge, die auf der Platte nicht mehr existieren, entfernen. */
function syncBundles(ctx: AppContext, job: JobRow, bundles: BackupBundleInfo[], authoritative: boolean): void {
  const now = new Date().toISOString();
  const { db } = ctx;
  db.transaction(() => {
    for (const b of bundles) {
      const existing = db.get<{ id: string }>('SELECT id FROM project_backups WHERE job_id = ? AND bundle_name = ?', job.id, b.name);
      const verifiedAt = b.verify?.ok ? now : null;
      if (existing) {
        db.run('UPDATE project_backups SET size_bytes = ?, summary_json = ?, updated_at = ? WHERE id = ?', b.size_bytes, JSON.stringify(b.summary), now, existing.id);
        if (b.verify) {
          db.run('UPDATE project_backups SET verify_json = ?, verified_at = ? WHERE id = ?', JSON.stringify(b.verify), verifiedAt, existing.id);
        }
      } else {
        db.run(
          `INSERT INTO project_backups (id, job_id, project_id, bundle_name, status, trigger_kind, origin, created_at, updated_at, finished_at,
                                        size_bytes, summary_json, verified_at, verify_json)
           VALUES (?, ?, ?, ?, 'success', 'discovered', 'discovered', ?, ?, ?, ?, ?, ?, ?)`,
          randomUUID(), job.id, job.project_id, b.name, b.created_at, now, b.created_at, b.size_bytes, JSON.stringify(b.summary),
          verifiedAt, b.verify ? JSON.stringify(b.verify) : null,
        );
      }
    }
    if (authoritative) {
      const keep = new Set(bundles.map((b) => b.name));
      const rows = db.all<{ id: string; bundle_name: string }>(
        `SELECT id, bundle_name FROM project_backups WHERE job_id = ? AND bundle_name IS NOT NULL AND status = 'success'`,
        job.id,
      );
      for (const r of rows) if (!keep.has(r.bundle_name)) db.run('DELETE FROM project_backups WHERE id = ?', r.id);
    }
  });
}

/** Meldung eines Agenten (Fortschritt/Ergebnis/Scan) verarbeiten. Nur der Agent der Job-Maschine darf melden. */
export function ingestReport(ctx: AppContext, machine: MachineRecord, raw: unknown): void {
  const r = (raw ?? {}) as Partial<BackupReport>;
  const jobId = str(r.job_id, 60);
  const job = jobId ? ctx.db.get<JobRow>('SELECT * FROM backup_jobs WHERE id = ? AND project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)', jobId) : undefined;
  if (!job) throw new AppError('NOT_FOUND', 'Backup-Job nicht gefunden');
  // Am Lauf sind Quelle und Ziel beteiligt; den Bestand kennt nur die Maschine mit dem Zielordner
  const involved = r.kind === 'run' ? [job.machine_id, storageMachineId(job)] : r.kind === 'scan' ? [storageMachineId(job)] : [job.machine_id];
  if (!involved.includes(machine.id)) throw new AppError('FORBIDDEN', 'Dieser Job gehört zu einer anderen Maschine');
  const now = new Date().toISOString();
  const status = r.status === 'running' || r.status === 'success' || r.status === 'failed' ? r.status : null;
  const { db } = ctx;

  if (r.kind === 'scan') {
    if (job.mode === 'sync') return;
    // Ein Auftrag von vor einem Wechsel des Zielordners sagt nichts über den neuen
    if (typeof r.target_dir === 'string' && r.target_dir !== job.target_dir) return;
    const bundles = cleanBundles(r.bundles);
    // Die Aufbewahrung lässt immer mindestens ein Backup übrig: Meldet ein benutzter Ordner nichts, ist er nicht erreichbar (ältere Agents prüfen das nicht)
    syncBundles(ctx, job, bundles, bundles.length > 0 || job.target_used === 0);
    if (bundles.length > 0) markTargetUsed(ctx, job.id);
    requestReplicaSync(ctx, 'job', job.id);
    return;
  }

  if (r.kind === 'run') {
    const runId = str(r.run_id, 60);
    const run = runId ? db.get<BackupRow>('SELECT * FROM project_backups WHERE id = ? AND job_id = ?', runId, job.id) : undefined;
    if (!run || !status) throw new AppError('NOT_FOUND', 'Lauf nicht gefunden');
    // Vom Wächter als „kein Lebenszeichen“ markiert? Dann ist eine späte Meldung des Agenten trotzdem gültig.
    const sweptRun = run.status === 'failed' && run.error === STUCK_MESSAGE;
    if (run.status === 'success' || (run.status === 'failed' && !sweptRun)) return; // späte Meldung eines bereits abgeschlossenen Laufs
    if (status === 'running') {
      // Ein als hängend markierter Lauf lebt wieder auf – aber nur, wenn inzwischen kein anderer Lauf desselben Jobs aktiv ist
      if (sweptRun && activeRun(ctx, job.id)) return;
      db.run(`UPDATE project_backups SET status = 'running', error = NULL, finished_at = NULL, progress = ?, updated_at = ? WHERE id = ?`, str(r.progress, 300), now, run.id);
      return;
    }
    if (status === 'failed' && sweptRun) return; // bleibt fehlgeschlagen
    // Bei einem Ziel auf einer anderen Maschine zählt nur deren Erfolgsmeldung; Sync schließt der Server selbst ab
    if (status === 'success' && job.target_machine_id && (job.mode === 'sync' || machine.id !== job.target_machine_id)) throw new AppError('FORBIDDEN', 'Den Abschluss meldet die Ziel-Maschine');
    if (job.target_machine_id) endTransfer(ctx, run.id);
    if (status === 'failed') {
      db.run(`UPDATE project_backups SET status = 'failed', error = ?, progress = NULL, updated_at = ?, finished_at = ? WHERE id = ?`, str(r.error, 1000) ?? 'Unbekannter Fehler', now, now, run.id);
      audit(db, { actor_type: 'agent', actor_id: machine.id, actor_label: machine.name, action: 'project.backup.finish', project_id: job.project_id, machine_id: machine.id, target_type: 'backup_job', target_id: job.id, result: 'failure', detail: { run_id: run.id, error: str(r.error, 300) } });
      return;
    }
    if (job.mode === 'sync') {
      finishSyncRun(ctx, job, run.id, cleanSync(r.sync));
      return;
    }
    const bundle = cleanBundles(r.bundles)[0];
    if (!bundle) throw new AppError('VALIDATION', 'Ergebnis ohne Backup-Angaben');
    markTargetUsed(ctx, job.id);
    db.transaction(() => {
      db.run('DELETE FROM project_backups WHERE job_id = ? AND bundle_name = ? AND id <> ?', job.id, bundle.name, run.id);
      db.run(
        `UPDATE project_backups SET status = 'success', bundle_name = ?, created_at = ?, size_bytes = ?, summary_json = ?, progress = NULL, error = NULL,
           updated_at = ?, finished_at = ? WHERE id = ?`,
        bundle.name, bundle.created_at, bundle.size_bytes, JSON.stringify(bundle.summary), now, now, run.id,
      );
      if (Array.isArray(r.deleted)) {
        for (const name of r.deleted.slice(0, 1000)) {
          if (typeof name === 'string') db.run('DELETE FROM project_backups WHERE job_id = ? AND bundle_name = ?', job.id, name);
        }
      }
    });
    requestReplicaSync(ctx, 'job', job.id);
    audit(db, { actor_type: 'agent', actor_id: machine.id, actor_label: machine.name, action: 'project.backup.finish', project_id: job.project_id, machine_id: machine.id, target_type: 'backup_job', target_id: job.id, result: 'success', detail: { run_id: run.id, bundle: bundle.name, bytes: bundle.size_bytes, deleted: Array.isArray(r.deleted) ? r.deleted.length : 0 } });
    return;
  }

  if (r.kind === 'restore') {
    const restoreId = str(r.restore_id, 60);
    const row = restoreId ? db.get<RestoreRow>('SELECT * FROM backup_restores WHERE id = ? AND job_id = ?', restoreId, job.id) : undefined;
    if (!row || !status) throw new AppError('NOT_FOUND', 'Restore nicht gefunden');
    const sweptRestore = row.status === 'failed' && row.error === STUCK_MESSAGE;
    if (row.status !== 'running' && !sweptRestore) return;
    if (status === 'running') {
      if (sweptRestore) {
        if (activeRun(ctx, job.id)) return;
        db.run(`UPDATE backup_restores SET status = 'running', error = NULL, finished_at = NULL, progress = ?, updated_at = ? WHERE id = ?`, str(r.progress, 300), now, row.id);
        return;
      }
      db.run('UPDATE backup_restores SET progress = ?, updated_at = ? WHERE id = ?', str(r.progress, 300), now, row.id);
      return;
    }
    db.run(
      'UPDATE backup_restores SET status = ?, summary_json = ?, error = ?, progress = NULL, updated_at = ?, finished_at = ? WHERE id = ?',
      status, r.summary ? JSON.stringify(r.summary) : null, str(r.error, 1000), now, now, row.id,
    );
    audit(db, { actor_type: 'agent', actor_id: machine.id, actor_label: machine.name, action: 'project.backup.restore.finish', project_id: job.project_id, machine_id: machine.id, target_type: 'backup_job', target_id: job.id, result: status === 'success' ? 'success' : 'failure', detail: { restore_id: row.id, bundle: row.bundle_name, error: str(r.error, 300) } });
    return;
  }
  throw new AppError('VALIDATION', 'Unbekannte Meldungsart');
}

/** Der Agent hat den Auftrag eines Laufs abgelehnt (z. B. unbekannter Pfad, schon beschäftigt): sofort anzeigen statt auf den Wächter zu warten. */
export function failRefusedRun(ctx: AppContext, machineId: string, payloadJson: string | null, message: string): void {
  const runId = parse<{ run_id?: unknown } | null>(payloadJson, null)?.run_id;
  if (typeof runId !== 'string') return;
  const run = ctx.db.get<{ id: string }>(
    `SELECT b.id FROM project_backups b JOIN backup_jobs j ON j.id = b.job_id WHERE b.id = ? AND b.status IN ('queued','running') AND ? IN (j.machine_id, j.target_machine_id)`,
    runId, machineId,
  );
  if (!run) return;
  const now = new Date().toISOString();
  ctx.db.run(`UPDATE project_backups SET status = 'failed', error = ?, progress = NULL, updated_at = ?, finished_at = ? WHERE id = ?`, message.slice(0, 1000) || 'Vom Agent abgelehnt', now, now, run.id);
  endTransfer(ctx, run.id);
}

const STUCK_MESSAGE = 'Kein Lebenszeichen vom Agenten (Prozess vermutlich beendet oder neu gestartet)';

/**
 * Hängende Läufe (Agent beendet/neu gestartet, ohne Ergebnis) nach 20 Minuten ohne Lebenszeichen als fehlgeschlagen markieren.
 * Gemessen wird ab der letzten Meldung (`updated_at`, wird bei jedem Fortschritt erneuert), nicht ab dem Start.
 * Eine spätere Erfolgs-/Fortschrittsmeldung des Agenten wird in `ingestReport` trotzdem akzeptiert.
 */
export function sweepStuckBackups(ctx: AppContext, now = Date.now()): number {
  const cutoff = new Date(now - 20 * 60_000).toISOString();
  const at = new Date(now).toISOString();
  const msg = STUCK_MESSAGE;
  const stuck = ctx.db.all<JobRow>(
    `SELECT DISTINCT j.* FROM backup_jobs j JOIN project_backups b ON b.job_id = j.id WHERE j.mode = 'versions' AND b.status IN ('queued','running') AND b.updated_at < ?`,
    cutoff,
  );
  const a = ctx.db.run(
    `UPDATE project_backups SET status = 'failed', error = ?, progress = NULL, finished_at = ? WHERE status IN ('queued','running') AND updated_at < ?`,
    msg, at, cutoff,
  );
  const b = ctx.db.run(
    `UPDATE backup_restores SET status = 'failed', error = ?, progress = NULL, finished_at = ? WHERE status = 'running' AND updated_at < ?`,
    msg, at, cutoff,
  );
  // Vielleicht ist das Backup fertig geworden und nur die Meldung fehlt: Ordner einlesen, sobald die Maschine wieder da ist
  for (const job of stuck) {
    try {
      const queued = ctx.db.get(
        `SELECT 1 FROM agent_commands WHERE machine_id = ? AND action = 'backup.scan' AND status IN ('queued','running') AND json_extract(payload_json, '$.job_id') = ?`,
        storageMachineId(job), job.id,
      );
      if (!queued) requestScan(ctx, job, null);
    } catch {
      /* Maschine entfernt oder Agent zu alt */
    }
  }
  return a.changes + b.changes;
}

/** Wartezeiten nach einem fehlgeschlagenen geplanten Lauf (Minuten), danach erst wieder nach Zeitplan. */
const RETRY_AFTER_MIN = [15, 60, 180];
const RETRY_WINDOW_MS = 24 * 3_600_000;

/** Wann ein fehlgeschlagener geplanter Lauf wiederholt wird; null = gar nicht. Ein Sync, bei dem nur einzelne Dateien fehlen, zählt nicht dazu. */
function nextRetry(job: JobRow, run: Pick<BackupRow, 'status' | 'trigger_kind' | 'finished_at' | 'summary_json'> | undefined, now: Date): Date | null {
  const wait = RETRY_AFTER_MIN[job.retry_count];
  if (wait === undefined || job.enabled !== 1 || !run?.finished_at || run.status !== 'failed' || run.trigger_kind !== 'schedule' || run.summary_json) return null;
  if (parse<BackupSchedule | null>(job.schedule_json, null)?.mode === 'off') return null;
  const failed = Date.parse(run.finished_at);
  return now.getTime() - failed > RETRY_WINDOW_MS ? null : new Date(failed + wait * 60_000);
}

/** Zeitplan-Tick (jede Minute): fällige Jobs starten; ist die Maschine aus, wartet der Job und wird nachgeholt. Fehlgeschlagene Läufe werden wiederholt. */
export function runBackupScheduleTick(ctx: AppContext, now = new Date()): string[] {
  sweepStuckBackups(ctx, now.getTime());
  sweepTransfers(ctx);
  const started: string[] = [];
  const jobs = ctx.db.all<JobRow>('SELECT * FROM backup_jobs WHERE enabled = 1 AND project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)');
  for (const job of jobs) {
    const schedule = parse<BackupSchedule | null>(job.schedule_json, null);
    const system: Actor = { id: null, label: 'zeitplan', type: 'system' };
    if (!schedule || !isBackupDue(schedule, job.last_triggered_at, now)) {
      if (job.waiting_since) ctx.db.run('UPDATE backup_jobs SET waiting_since = NULL, waiting_reason = NULL WHERE id = ?', job.id);
      const last = ctx.db.get<BackupRow>('SELECT * FROM project_backups WHERE job_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1', job.id);
      const at = nextRetry(job, last, now);
      if (!at || at > now) continue;
      try {
        startRun(ctx, job, 'schedule', system, true);
        started.push(job.id);
      } catch {
        /* Maschine gerade nicht erreichbar: nächster Tick */
      }
      continue;
    }
    try {
      startRun(ctx, job, 'schedule', system);
      started.push(job.id);
    } catch (err) {
      // Kein fehlgeschlagener Lauf, sondern „wartet“: Der nächste Tick versucht es erneut, Alarm gibt es erst nach einem Tag
      if (err instanceof AppError && err.code === 'CONFLICT') continue;
      ctx.db.run(
        'UPDATE backup_jobs SET waiting_since = COALESCE(waiting_since, ?), waiting_reason = ? WHERE id = ?',
        now.toISOString(), err instanceof AppError ? err.message : 'Unerwarteter Fehler beim Start', job.id,
      );
    }
  }
  return started;
}

/** Eine ausgeschaltete Maschine ist kein Fehler – erst wenn ein Lauf einen Tag lang nicht nachgeholt wurde. */
export const waitingTooLong = (since: string, now: Date): boolean => now.getTime() - Date.parse(since) > 24 * 3_600_000;

// ── Ausgabe für die Oberfläche ──

export function jobDto(ctx: AppContext, job: JobRow, now = new Date()): Record<string, unknown> {
  const machine = ctx.db.get<{ id: string; name: string; platform: string; agent_status: string; agent_version: string | null }>(
    'SELECT id, name, platform, agent_status, agent_version FROM machines WHERE id = ?',
    job.machine_id,
  );
  const backups = ctx.db.all<BackupRow>('SELECT * FROM project_backups WHERE job_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 200', job.id);
  const restores = ctx.db.all<RestoreRow & { requested_by_email: string | null }>(
    `SELECT r.*, u.email AS requested_by_email FROM backup_restores r LEFT JOIN users u ON u.id = r.requested_by
     WHERE r.job_id = ? ORDER BY r.started_at DESC LIMIT 5`,
    job.id,
  );
  const target = job.target_machine_id ? ctx.db.get<Record<string, unknown>>('SELECT id, name, platform, agent_status, agent_version FROM machines WHERE id = ?', job.target_machine_id) : null;
  const schedule = parse<BackupSchedule>(job.schedule_json, normalizeBackupSchedule({ mode: 'off' }));
  const ok = backups.filter((b) => b.status === 'success');
  return {
    id: job.id,
    project_id: job.project_id,
    name: job.name,
    mode: job.mode,
    machine,
    target_machine: target ?? null,
    target_dir: job.target_dir,
    sources: parse<BackupSource[]>(job.sources_json, []),
    schedule,
    retention: parse<BackupRetention>(job.retention_json, normalizeBackupRetention({})),
    enabled: job.enabled === 1,
    replica: replicaDto(ctx, getReplica(ctx, 'job', job.id)),
    last_triggered_at: job.last_triggered_at,
    next_run_at: job.enabled === 1 ? nextScheduledRun(schedule, job.last_triggered_at, now)?.toISOString() ?? null : null,
    waiting: job.enabled === 1 && job.waiting_since ? { since: job.waiting_since, reason: job.waiting_reason, overdue: waitingTooLong(job.waiting_since, now) } : null,
    retry_at: nextRetry(job, backups[0], now)?.toISOString() ?? null,
    target_missing: backups[0]?.status === 'failed' && (backups[0].error ?? '').startsWith(BACKUP_TARGET_MISSING),
    busy: backups.some((b) => b.status === 'queued' || b.status === 'running') || restores.some((r) => r.status === 'running'),
    stats: { count: ok.length, newest_success_at: ok[0]?.created_at ?? null, total_bytes: job.mode === 'sync' ? (ok[0]?.size_bytes ?? 0) : ok.reduce((n, b) => n + (b.size_bytes ?? 0), 0) },
    backups: backups.map((b) => ({
      id: b.id,
      bundle_name: b.bundle_name,
      status: b.status,
      trigger: b.trigger_kind,
      origin: b.origin,
      created_at: b.created_at,
      finished_at: b.finished_at,
      size_bytes: b.size_bytes,
      summary: parse(b.summary_json, {}),
      progress: b.progress,
      error: b.error,
      verified_at: b.verified_at,
      verify: parse(b.verify_json, null),
    })),
    restores: restores.map((r) => ({
      id: r.id,
      bundle_name: r.bundle_name,
      status: r.status,
      requested_by: r.requested_by_email,
      started_at: r.started_at,
      finished_at: r.finished_at,
      progress: r.progress,
      summary: parse(r.summary_json, null),
      error: r.error,
    })),
  };
}

export function getBackupRow(ctx: AppContext, jobId: string, backupId: string): BackupRow {
  const row = ctx.db.get<BackupRow>('SELECT * FROM project_backups WHERE id = ? AND job_id = ?', backupId, jobId);
  if (!row) throw new AppError('NOT_FOUND', 'Backup nicht gefunden');
  return row;
}

/** Belegte Ordner nicht vorschlagen: sonst `<ordner>-2`, `-3` … */
function freeFolder(ctx: AppContext, m: MachineRecord, dir: string): string {
  for (let i = 1; ; i += 1) {
    const candidate = i === 1 ? dir : `${dir}-${i}`;
    if (folderUsers(ctx, m.id, m.platform, candidate, { type: 'job', key: '' }).length === 0) return candidate;
  }
}

/** Maschinen, auf denen Backups liegen können: alle eingetragenen, mit Vorschlag für den Ordner. */
export function backupMachines(ctx: AppContext, projectId: string, slug: string, user?: { id: string }): Array<Record<string, unknown>> {
  const machines = ctx.db.all<MachineRecord & { owner_email: string | null }>(
    `SELECT m.*, u.email AS owner_email FROM machines m LEFT JOIN users u ON u.id = m.owner_user_id
     WHERE m.revoked_at IS NULL ORDER BY m.name`,
  );
  const pathsOnly = projectKind(ctx, projectId) === 'backup';
  const usable = user ? machines.filter((m) => { try { assertMachineBindable(ctx, m.id, projectId, user); if (pathsOnly) assertMachineOwned(ctx, m.id, user); return true; } catch { return false; } }) : machines;
  return usable.map((m) => {
    const p = pathFor(m.platform);
    const workspaces = ctx.db.all<{ id: string; local_path: string }>('SELECT id, local_path FROM workspaces WHERE project_id = ? AND machine_id = ?', projectId, m.id);
    return {
      id: m.id,
      name: m.name,
      platform: m.platform,
      agent_status: m.agent_status,
      agent_version: m.agent_version,
      owner: m.owner_email,
      supported: agentSupportsAction(m.agent_version, pathsOnly ? 'backup.receive' : 'backup.run'),
      workspaces,
      suggested_dir: m.workspace_root ? freeFolder(ctx, m, p.join(p.dirname(m.workspace_root), 'devdeck-backups', slug)) : null,
    };
  });
}

// ── Erkennung ──

export interface SourceCandidate {
  id: string;
  kind: 'supabase' | 'postgres' | 'sqlite' | 'files';
  label: string;
  reason: string;
  suggested: boolean;
  available: boolean;
  missing?: string;
  config: Record<string, unknown>;
}

const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'quelle';

async function awaitCommand(ctx: AppContext, id: string, timeoutMs: number): Promise<Record<string, unknown> | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const row = ctx.db.get<{ status: string; result_json: string | null }>('SELECT status, result_json FROM agent_commands WHERE id = ?', id);
    if (row?.status === 'done') return parse<Record<string, unknown> | null>(row.result_json, null);
    if (row?.status === 'failed' || row?.status === 'expired') return null;
    await new Promise((r) => setTimeout(r, 300));
  }
  return null;
}

/**
 * Erkennt automatisch, was zu sichern ist:
 *  – Vault-Secrets (Supabase-URL + Service-Key → Datenbank und Storage, DATABASE_URL → Postgres),
 *  – SQLite-Dateien aus dem Workspace-Scan,
 *  – Datenordner (uploads, media, …) per Agent-Aktion `backup.detect` auf der gewählten Maschine,
 *  – vorhandene Backup-Ordner in der Umgebung der Workspaces.
 */
export async function detectSources(ctx: AppContext, projectId: string, machineId: string, actor?: { id: string | null }): Promise<{
  candidates: SourceCandidate[];
  backup_dirs: Array<{ path: string; bundles: number; newest: string | null }>;
  notes: string[];
}> {
  const machine = loadMachine(ctx, machineId);
  if (actor) assertMachineBindable(ctx, machine.id, projectId, actor);
  const p = pathFor(machine.platform);
  const candidates: SourceCandidate[] = [];
  const notes: string[] = [];

  const secrets = ctx.db.all<{ name: string; environment: string }>(`SELECT name, environment FROM secrets WHERE project_id = ? AND kind = 'env'`, projectId);
  const envs = [...new Set(secrets.map((s) => s.environment))].sort((a, b) => (a === 'production' ? -1 : b === 'production' ? 1 : a.localeCompare(b)));
  const find = (env: string, re: RegExp): string | undefined => secrets.find((s) => s.environment === env && re.test(s.name))?.name;
  const URL_RE = /^(NEXT_PUBLIC_|VITE_|PUBLIC_|EXPO_PUBLIC_)?SUPABASE_URL$/;
  const KEY_RE = /^SUPABASE_(SERVICE_ROLE_KEY|SERVICE_KEY|SECRET_KEY)$/;
  const DB_RE = /^(DATABASE_URL|POSTGRES_URL|POSTGRES_URL_NON_POOLING|SUPABASE_DB_URL)$/;

  let supabaseFound = false;
  for (const env of envs) {
    const url = find(env, URL_RE);
    const key = find(env, KEY_RE);
    if (!key) continue;
    supabaseFound = true;
    candidates.push({
      id: 'supabase',
      kind: 'supabase',
      label: `Supabase (Datenbank + Storage, ${env})`,
      reason: `Secrets ${url ?? '(URL fehlt)'} und ${key} im Vault`,
      suggested: Boolean(url),
      available: Boolean(url),
      ...(url ? {} : { missing: 'Ein Secret mit der Supabase-URL (z. B. NEXT_PUBLIC_SUPABASE_URL) fehlt in diesem Projekt' }),
      config: { url_secret: url ?? 'SUPABASE_URL', key_secret: key, environment: env, buckets: [], schema: true },
    });
    break; // eine Supabase-Quelle je Job: bevorzugt production
  }
  for (const env of envs) {
    const name = find(env, DB_RE);
    if (!name) continue;
    candidates.push({
      id: 'postgres',
      kind: 'postgres',
      label: `PostgreSQL-Datenbank (${name}, ${env})`,
      reason: `Secret ${name} im Vault (benötigt pg_dump auf der Backup-Maschine)`,
      suggested: !supabaseFound,
      available: true,
      config: { url_secret: name, environment: env },
    });
    break;
  }

  const workspaces = ctx.db.all<{ id: string; local_path: string; facts_json: string | null }>(
    'SELECT id, local_path, facts_json FROM workspaces WHERE project_id = ? AND machine_id = ?',
    projectId, machine.id,
  );
  if (!supabaseFound) {
    const factEnv = workspaces.flatMap((w) => (parse<{ env?: Array<{ name: string }> }>(w.facts_json, {}).env ?? []).map((e) => e.name));
    if (factEnv.some((n) => /SUPABASE/.test(n))) notes.push('Der Workspace verwendet Supabase, aber im Vault fehlen die Zugangsdaten (Service-Role-Key und URL als Secrets anlegen), daher kann es nicht gesichert werden.');
  }

  const used = new Set(candidates.map((c) => c.id));
  const unique = (base: string): string => {
    let id = base;
    for (let i = 2; used.has(id); i += 1) id = `${base.slice(0, 36)}-${i}`;
    used.add(id);
    return id;
  };

  for (const w of workspaces) {
    const dbs = parse<{ databases?: Array<{ path: string; bytes: number }> }>(w.facts_json, {}).databases ?? [];
    for (const d of dbs) {
      const abs = p.join(w.local_path, ...d.path.split('/'));
      candidates.push({ id: unique(`sqlite-${slug(path.posix.basename(d.path))}`), kind: 'sqlite', label: `SQLite-Datenbank ${d.path}`, reason: 'Im Workspace gefunden', suggested: true, available: true, config: { path: abs } });
    }
  }

  const backupDirs: Array<{ path: string; bundles: number; newest: string | null }> = [];
  if (machine.agent_status === 'online' && agentSupportsAction(machine.agent_version, 'backup.detect')) {
    const pending = workspaces.slice(0, 3).map((w) => enqueueCommand(ctx.db, { machineId: machine.id, action: 'backup.detect', payload: { workspace_id: w.id, local_path: w.local_path }, ttlSeconds: 120 }));
    const results = await Promise.all(pending.map((id) => awaitCommand(ctx, id, 15_000)));
    for (const res of results) {
      if (!res) continue;
      const dirs = (res.dirs ?? []) as Array<{ path: string; rel: string; bytes: number; files: number; truncated: boolean; hasSecrets: boolean }>;
      for (const d of dirs) {
        const sizeMb = Math.round((d.bytes / 1024 / 1024) * 10) / 10;
        candidates.push({
          id: unique(`files-${slug(d.rel)}`),
          kind: 'files',
          label: `Ordner ${d.rel}`,
          reason: `${d.files}${d.truncated ? '+' : ''} Dateien, ${sizeMb} MB`,
          suggested: !d.hasSecrets,
          available: !d.hasSecrets,
          ...(d.hasSecrets ? { missing: 'Enthält Zugangsdaten (.env, Schlüssel) – nicht automatisch gesichert' } : {}),
          config: { path: d.path, exclude: [] },
        });
      }
      for (const b of (res.backup_dirs ?? []) as Array<{ path: string; bundles: number; newest: string | null }>) {
        if (!backupDirs.some((x) => x.path === b.path)) backupDirs.push(b);
      }
    }
    if (workspaces.length === 0) notes.push(`Auf „${machine.name}“ gibt es keinen Workspace dieses Projekts – Ordner und lokale Datenbanken können dort nicht erkannt werden (Datenbanken aus dem Vault schon).`);
  } else {
    notes.push(`„${machine.name}“ ist offline oder hat einen älteren Agenten: Ordner und vorhandene Backups wurden nicht gesucht.`);
  }
  return { candidates, backup_dirs: backupDirs, notes };
}

export interface BackupLogEntry {
  at: string;
  kind: 'backup' | 'restore' | 'agent';
  level: 'error' | 'info';
  job: string | null;
  machine: string | null;
  title: string;
  message: string | null;
}

/** Backup-Log eines Projekts: Läufe, Restores und fehlgeschlagene Agent-Aufträge (neueste zuerst). */
export function backupLog(ctx: AppContext, projectId: string, limit = 200): BackupLogEntry[] {
  const out: BackupLogEntry[] = [];
  const runs = ctx.db.all<{ at: string; status: string; trigger_kind: string; bundle_name: string | null; error: string | null; size_bytes: number | null; job: string; machine: string | null }>(
    `SELECT COALESCE(b.finished_at, b.created_at) AS at, b.status, b.trigger_kind, b.bundle_name, b.error, b.size_bytes, j.name AS job, m.name AS machine
     FROM project_backups b JOIN backup_jobs j ON j.id = b.job_id LEFT JOIN machines m ON m.id = j.machine_id
     WHERE b.project_id = ? AND b.origin = 'devdeck' AND b.status IN ('success','failed') ORDER BY at DESC LIMIT ?`,
    projectId, limit,
  );
  const label: Record<string, string> = { manual: 'manuell', schedule: 'Zeitplan', 'restore-safety': 'Sicherheits-Backup vor Restore' };
  for (const r of runs) {
    out.push({
      at: r.at, kind: 'backup', level: r.status === 'failed' ? 'error' : 'info', job: r.job, machine: r.machine,
      title: r.status === 'failed' ? `Backup fehlgeschlagen (${label[r.trigger_kind] ?? r.trigger_kind})` : `Backup erstellt (${label[r.trigger_kind] ?? r.trigger_kind})`,
      message: r.status === 'failed' ? r.error : [r.bundle_name, r.size_bytes != null ? `${r.size_bytes} Bytes` : null].filter(Boolean).join(', '),
    });
  }
  const restores = ctx.db.all<{ at: string; status: string; bundle_name: string; error: string | null; job: string; machine: string | null }>(
    `SELECT COALESCE(r.finished_at, r.started_at) AS at, r.status, r.bundle_name, r.error, j.name AS job, m.name AS machine
     FROM backup_restores r JOIN backup_jobs j ON j.id = r.job_id LEFT JOIN machines m ON m.id = j.machine_id
     WHERE r.project_id = ? AND r.status <> 'running' ORDER BY at DESC LIMIT ?`,
    projectId, limit,
  );
  for (const r of restores) {
    out.push({ at: r.at, kind: 'restore', level: r.status === 'failed' ? 'error' : 'info', job: r.job, machine: r.machine,
      title: r.status === 'failed' ? 'Restore fehlgeschlagen' : 'Restore abgeschlossen', message: r.error ?? r.bundle_name });
  }
  // Ohne json_extract-Join: Aufträge der Job-Maschinen einmal gefiltert holen (begrenzt) und im Speicher den Jobs zuordnen
  const jobs = ctx.db.all<JobRow & { machine: string | null }>('SELECT j.*, m.name AS machine FROM backup_jobs j LEFT JOIN machines m ON m.id = j.machine_id WHERE j.project_id = ?', projectId);
  for (const j of jobs) {
    if (!j.waiting_since || j.enabled !== 1) continue;
    out.push({ at: j.waiting_since, kind: 'backup', level: waitingTooLong(j.waiting_since, new Date()) ? 'error' : 'info', job: j.name, machine: j.machine, title: 'Geplantes Backup wartet', message: j.waiting_reason });
  }
  const jobById = new Map(jobs.map((j) => [j.id, j]));
  const machineIds = [...new Set(jobs.flatMap((j) => [j.machine_id, j.target_machine_id ?? j.machine_id]))];
  const cmds: Array<{ at: string; action: string; status: string; error: string | null; job: string | null; machine: string | null }> = [];
  if (jobs.length > 0) {
    const machineNames = new Map(ctx.db.all<{ id: string; name: string }>(`SELECT id, name FROM machines WHERE id IN (${machineIds.map(() => '?').join(',')})`, ...machineIds).map((m) => [m.id, m.name]));
    const rows = ctx.db.all<{ at: string; action: string; status: string; error: string | null; machine_id: string; payload_json: string | null }>(
      `SELECT COALESCE(c.finished_at, c.created_at) AS at, c.action, c.status, c.error, c.machine_id, c.payload_json
       FROM agent_commands c WHERE c.machine_id IN (${machineIds.map(() => '?').join(',')}) AND c.action LIKE 'backup.%' AND c.status IN ('failed','expired')
       ORDER BY at DESC LIMIT ?`,
      ...machineIds, limit * 5,
    );
    for (const c of rows) {
      const jobId = (parse<{ job_id?: unknown } | null>(c.payload_json, null))?.job_id;
      const job = typeof jobId === 'string' ? jobById.get(jobId) : undefined;
      if (!job) continue;
      cmds.push({ at: c.at, action: c.action, status: c.status, error: c.error, job: job.name, machine: machineNames.get(c.machine_id) ?? null });
    }
  }
  const names: Record<string, string> = { 'backup.run': 'Backup-Start', 'backup.receive': 'Ablegen im Ziel', 'backup.scan': 'Ordner einlesen/Prüfen', 'backup.restore': 'Restore-Start', 'backup.detect': 'Erkennung' };
  for (const c of cmds) {
    out.push({ at: c.at, kind: 'agent', level: 'error', job: c.job, machine: c.machine,
      title: `${names[c.action] ?? c.action} fehlgeschlagen`, message: c.status === 'expired' ? 'Der Agent hat den Auftrag nicht rechtzeitig abgeholt (Maschine offline?)' : c.error });
  }
  return out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, limit);
}
