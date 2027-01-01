import fs from 'node:fs';
import path from 'node:path';
import { AppError, MAX_SYNC_PROBLEMS, isReplicableBundleName, isSafeTransferPath, type SyncResult, type TransferFile } from '@devdeck/shared';
import type { AppContext } from '../context.js';
import type { MachineRecord } from '../auth/middleware.js';
import { stagingInvalidate, stagingRoot, verifyStaged } from './backupReplicas.js';
import { finishSyncRun, releasedPaths, type JobRow } from './projectBackups.js';
import { enqueueCommand } from './provisioning.js';

/**
 * Backup-Lauf mit Ziel auf einer anderen Maschine: Quelle → Zwischenspeicher des Servers → Ziel (Agenten verbinden sich nur ausgehend).
 *   Versionen: send → store (das Ergebnis meldet der Ziel-Agent wie jeden Lauf)
 *   Sync:      index → (send → store)*, bis die Quelle nichts mehr zu schicken hat
 * Jeder Schritt wird vom Abschluss des vorigen angestoßen; hängt einer, greift der Wächter für Läufe ohne Lebenszeichen.
 */
type Phase = 'index' | 'send' | 'store';

export interface TransferRow {
  run_id: string;
  job_id: string;
  phase: Phase;
  bundle: string | null;
  cursor: string | null;
  stats_json: string | null;
}

const EMPTY: SyncResult = { files: 0, bytes: 0, copied: 0, copied_bytes: 0, links: 0, problem_count: 0, problems: [] };
const TTL_SECONDS = 20 * 60;
/** Einziger Name je Schritt, den ein Agent hochladen darf (Versionen: Dateien des Backups). */
const SYNC_FILES: Record<Phase, string[]> = { index: ['index.json'], send: ['data.bin', 'list.json'], store: [] };

const RUN_PREFIX = 'run-';
const runDir = (ctx: AppContext, runId: string): string => path.join(stagingRoot(ctx), `${RUN_PREFIX}${runId}`);
const boxDir = (ctx: AppContext, runId: string, box: 'index' | 'data'): string => path.join(runDir(ctx, runId), box);
const listFile = (ctx: AppContext, runId: string, box: 'index' | 'data'): string => path.join(runDir(ctx, runId), `${box}.files.json`);

const targetMachineId = (job: JobRow): string => job.target_machine_id ?? job.machine_id;

function clearBox(ctx: AppContext, runId: string, box?: 'index' | 'data'): void {
  stagingInvalidate();
  if (!box) fs.rmSync(runDir(ctx, runId), { recursive: true, force: true });
  else {
    fs.rmSync(boxDir(ctx, runId, box), { recursive: true, force: true });
    fs.rmSync(listFile(ctx, runId, box), { force: true });
  }
}

/** Übertragung beenden (Erfolg, Fehler oder hängender Lauf): Zwischenspeicher leeren. */
export function endTransfer(ctx: AppContext, runId: string): void {
  const r = ctx.db.run('DELETE FROM backup_transfers WHERE run_id = ?', runId);
  if (r.changes > 0) clearBox(ctx, runId);
}

/** Übertragungen aufräumen, deren Lauf nicht mehr aktiv ist, und verwaiste Ordner löschen. */
export function sweepTransfers(ctx: AppContext): void {
  for (const r of ctx.db.all<{ run_id: string }>(
    `SELECT t.run_id FROM backup_transfers t JOIN project_backups b ON b.id = t.run_id WHERE b.status NOT IN ('queued','running')`,
  )) endTransfer(ctx, r.run_id);
  let names: string[];
  try {
    names = fs.readdirSync(stagingRoot(ctx));
  } catch {
    return;
  }
  for (const n of names) {
    if (!n.startsWith(RUN_PREFIX)) continue;
    const id = n.slice(RUN_PREFIX.length);
    if (!ctx.db.get('SELECT 1 AS x FROM backup_transfers WHERE run_id = ?', id)) clearBox(ctx, id);
  }
}

function enqueueStep(ctx: AppContext, job: JobRow, row: Pick<TransferRow, 'run_id' | 'phase' | 'bundle' | 'cursor'>, requestedBy: string | null, trigger = 'manual'): void {
  const send = row.phase === 'send';
  const payload = {
    job_id: job.id, run_id: row.run_id, mode: job.mode, trigger, cursor: row.cursor,
    retention: JSON.parse(job.retention_json) as unknown,
    ...(send
      ? { transfer: true, sources: JSON.parse(job.sources_json) as unknown, released_paths: releasedPaths(ctx, job.machine_id) }
      : { step: row.phase, target_dir: job.target_dir, target_known: job.target_used === 1, bundle: row.bundle }),
  };
  enqueueCommand(ctx.db, {
    machineId: send ? job.machine_id : targetMachineId(job),
    action: send ? 'backup.run' : 'backup.receive',
    payload, requestedBy, ttlSeconds: TTL_SECONDS,
  });
}

/** Ersten Schritt eines Laufs anstoßen. Die Zeile in `project_backups` gibt es schon. */
export function startTransfer(ctx: AppContext, job: JobRow, runId: string, requestedBy: string | null, trigger: string): void {
  const phase: Phase = job.mode === 'sync' ? 'index' : 'send';
  ctx.db.run('INSERT INTO backup_transfers (run_id, job_id, phase, created_at) VALUES (?, ?, ?, ?)', runId, job.id, phase, new Date().toISOString());
  enqueueStep(ctx, job, { run_id: runId, phase, bundle: null, cursor: null }, requestedBy, trigger);
}

export interface TransferAccess {
  row: TransferRow;
  job: JobRow;
}

/** Zugriff nur für die Maschine, die im laufenden Schritt an der Reihe ist. */
export function transferFor(ctx: AppContext, machine: MachineRecord, runId: string): TransferAccess {
  const row = ctx.db.get<TransferRow>(
    `SELECT t.* FROM backup_transfers t JOIN project_backups b ON b.id = t.run_id
     WHERE t.run_id = ? AND b.status IN ('queued','running') AND b.project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)`,
    runId,
  );
  const job = row ? ctx.db.get<JobRow>('SELECT * FROM backup_jobs WHERE id = ?', row.job_id) : undefined;
  if (!row || !job) throw new AppError('NOT_FOUND', 'Diese Übertragung läuft nicht (mehr)');
  const expected = row.phase === 'send' ? job.machine_id : targetMachineId(job);
  if (expected !== machine.id) throw new AppError('FORBIDDEN', 'Keine Berechtigung für diese Übertragung');
  return { row, job };
}

const touch = (ctx: AppContext, runId: string): void => {
  ctx.db.run(`UPDATE project_backups SET status = 'running', updated_at = ? WHERE id = ? AND status IN ('queued','running')`, new Date().toISOString(), runId);
};

/** Wohin der Agent im laufenden Schritt hochlädt. */
export function uploadPath(ctx: AppContext, { row, job }: TransferAccess, rel: unknown): string {
  if (row.phase === 'store') throw new AppError('CONFLICT', 'In diesem Schritt wird nichts hochgeladen');
  if (!isSafeTransferPath(rel) || (job.mode === 'sync' && !SYNC_FILES[row.phase].includes(rel))) throw new AppError('VALIDATION', 'Ungültiger Dateipfad');
  touch(ctx, row.run_id);
  return path.join(boxDir(ctx, row.run_id, row.phase === 'index' ? 'index' : 'data'), ...rel.split('/'));
}

/** Was der Agent im laufenden Schritt abholen darf. */
export function downloadList(ctx: AppContext, { row }: TransferAccess): { dir: string; files: TransferFile[] } {
  const box = row.phase === 'send' ? 'index' : 'data';
  if (row.phase === 'index') throw new AppError('CONFLICT', 'In diesem Schritt gibt es nichts abzuholen');
  touch(ctx, row.run_id);
  let files: TransferFile[] = [];
  try {
    files = JSON.parse(fs.readFileSync(listFile(ctx, row.run_id, box), 'utf8')) as TransferFile[];
  } catch {
    /* leer: unten abgelehnt */
  }
  if (files.length === 0) throw new AppError('NOT_FOUND', 'Die Übertragung liegt nicht im Zwischenspeicher');
  return { dir: boxDir(ctx, row.run_id, box), files };
}

const count = (v: unknown): number => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.floor(Number(v)) : 0);
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.slice(0, MAX_SYNC_PROBLEMS).map((x) => String(x).slice(0, 300)) : []);

/** Schritt abschließen und den nächsten anstoßen. */
export async function completeStep(ctx: AppContext, { row, job }: TransferAccess, body: unknown): Promise<void> {
  const b = (body ?? {}) as Record<string, unknown>;
  const { phase } = row;
  // Agents wiederholen den Abschluss, wenn die Antwort ausblieb: Gehört er zu einem schon erledigten Schritt, darf er nichts mehr bewirken
  if (b.step !== undefined && (b.step !== phase || (b.cursor ?? null) !== row.cursor)) throw new AppError('CONFLICT', 'Dieser Schritt ist schon abgeschlossen');
  if (phase === 'store' && job.mode !== 'sync') throw new AppError('CONFLICT', 'Das Ergebnis dieses Schritts wird als Lauf gemeldet');

  const box = phase === 'index' ? 'index' : 'data';
  let files: TransferFile[] = [];
  if (phase !== 'store') {
    const nothingToSend = phase === 'send' && job.mode === 'sync' && Array.isArray(b.files) && b.files.length === 0;
    files = nothingToSend ? [] : await verifyStaged(b.files, (rel) => path.join(boxDir(ctx, row.run_id, box), ...rel.split('/')));
    if (job.mode === 'sync' && files.length > 0 && SYNC_FILES[phase].some((n) => !files.some((f) => f.path === n))) throw new AppError('VALIDATION', 'Die Übertragung ist unvollständig');
    if (files.length > 0) fs.writeFileSync(listFile(ctx, row.run_id, box), JSON.stringify(files), { mode: 0o600 });
  }

  const stats = { ...EMPTY, ...(row.stats_json ? (JSON.parse(row.stats_json) as SyncResult) : {}) };
  stats.problem_count += count(b.problem_count);
  stats.problems = [...stats.problems, ...texts(b.problems)].slice(0, MAX_SYNC_PROBLEMS);
  let next: Phase | null;
  let { bundle, cursor } = row;
  if (phase === 'index') next = 'send';
  else if (phase === 'send') {
    if (job.mode === 'versions') {
      if (typeof b.bundle !== 'string' || !isReplicableBundleName(b.bundle)) throw new AppError('VALIDATION', 'Ungültiger Backup-Name');
      bundle = b.bundle;
    } else {
      const total = (b.total ?? {}) as Record<string, unknown>;
      stats.files = count(total.files);
      stats.bytes = count(total.bytes);
      stats.links = count(total.links);
      const after = typeof b.next === 'string' && b.next.length <= 4000 ? b.next : null;
      if (after !== null && cursor !== null && after <= cursor) throw new AppError('VALIDATION', 'Die Übertragung kommt nicht voran');
      cursor = after;
    }
    next = job.mode === 'sync' && files.length === 0 ? null : 'store';
  } else {
    stats.copied += count(b.stored);
    stats.copied_bytes += count(b.bytes);
    clearBox(ctx, row.run_id, 'data');
    next = cursor === null ? null : 'send';
  }

  // Ein doppelter Abschluss desselben Schritts darf den nächsten nicht zweimal starten
  const moved = ctx.db.run(
    'UPDATE backup_transfers SET phase = ?, bundle = ?, cursor = ?, stats_json = ? WHERE run_id = ? AND phase = ? AND cursor IS ?',
    next ?? phase, bundle, cursor, JSON.stringify(stats), row.run_id, phase, row.cursor,
  );
  if (moved.changes === 0) return;
  touch(ctx, row.run_id);
  if (next === null) finishSyncRun(ctx, job, row.run_id, stats);
  else enqueueStep(ctx, job, { run_id: row.run_id, phase: next, bundle, cursor }, null);
}
