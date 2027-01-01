import fs from 'node:fs';
import path from 'node:path';
import {
  AppError,
  normalizeBackupRetention,
  normalizeBackupSources,
  type BackupBundleInfo,
} from '@devdeck/shared';
import { registerAction } from './index.js';
import { resolveWorkspacePath } from './workspaceStatus.js';
import { collectFacts } from '../facts.js';
import { scanBundles, verifyBundleDir } from '../backup/bundle.js';
import { safeJoin } from '../backup/fsutil.js';
import { claimJob, releaseJob, Reporter, runBackupJob } from '../backup/run.js';
import { withReleasedPaths } from '../backup/paths.js';
import { assertKnownTarget, checkTargetDir } from '../backup/target.js';
import { runRestoreJob } from '../backup/restore.js';
import { receiveStep, sendStep, type TransferPayload } from '../backup/transfer.js';
import { exportBundle, importBundle, pruneReplica } from '../backup/replica.js';
import { log } from '../logger.js';

const str = (v: unknown, field: string): string => {
  if (typeof v !== 'string' || v === '') throw new AppError('VALIDATION', `${field} ist erforderlich`);
  return v;
};

/** Ordner, die typischerweise Nutzdaten enthalten (Uploads, Medien, …). */
const DATA_DIRS = ['uploads', 'upload', 'storage', 'media', 'files', 'attachments', 'data', 'public/uploads', 'static/uploads'];
const SECRET_FILE = /^(\.env(\..*)?|.*\.key|agent\.json|.*\.pem|id_(rsa|ed25519|ecdsa).*)$/i;
const SKIP = new Set(['node_modules', '.git', 'venv', '.venv', '__pycache__']);

/** Größe/Dateizahl begrenzt zählen und prüfen, ob der Ordner Zugangsdaten enthält. */
function inspectDir(dir: string): { bytes: number; files: number; truncated: boolean; hasSecrets: boolean } {
  let bytes = 0;
  let files = 0;
  let hasSecrets = false;
  let truncated = false;
  const walk = (current: string, depth: number): void => {
    if (truncated) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (!SKIP.has(e.name) && depth < 8) walk(path.join(current, e.name), depth + 1);
      } else if (e.isFile()) {
        if (depth <= 2 && SECRET_FILE.test(e.name)) hasSecrets = true;
        files += 1;
        try {
          bytes += fs.statSync(path.join(current, e.name)).size;
        } catch {
          /* Datei verschwunden */
        }
        if (files >= 50_000) {
          truncated = true;
          return;
        }
      }
    }
  };
  walk(dir, 0);
  return { bytes, files, truncated, hasSecrets };
}

/** Backup-Ordner in der Umgebung eines Workspaces (z. B. „peefinder-backups“ neben dem Projekt) mit erkennbaren Backups. */
function findBackupDirs(workspacePath: string): Array<{ path: string; bundles: number; newest: string | null }> {
  const out: Array<{ path: string; bundles: number; newest: string | null }> = [];
  for (const base of [workspacePath, path.dirname(workspacePath)]) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(base, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isDirectory() || !/backup/i.test(e.name)) continue;
      const dir = path.join(base, e.name);
      const bundles = scanBundles(dir);
      if (bundles.length > 0) out.push({ path: dir, bundles: bundles.length, newest: bundles[0]!.created_at });
    }
  }
  return out;
}

/** backup.detect – was im Workspace sicherungswürdig ist (nur lesend). */
registerAction('backup.detect', async (ctx) => {
  const workspacePath = resolveWorkspacePath(ctx, ctx.payload.local_path);
  const dirs = DATA_DIRS.flatMap((rel) => {
    const full = path.join(workspacePath, ...rel.split('/'));
    try {
      if (!fs.statSync(full).isDirectory()) return [];
    } catch {
      return [];
    }
    const info = inspectDir(full);
    return info.files === 0 ? [] : [{ path: full, rel, ...info }];
  });
  const sqlite = collectFacts(workspacePath).databases.map((d) => ({ path: path.join(workspacePath, ...d.path.split('/')), bytes: d.bytes }));
  return { workspace: workspacePath, dirs, sqlite, backup_dirs: findBackupDirs(workspacePath) };
});

/** backup.scan – Backup-Ordner einlesen (vorhandene Backups erkennen), optional ein Backup prüfen; meldet das Ergebnis an den Server. */
registerAction('backup.scan', async (ctx) => {
  const jobId = str(ctx.payload.job_id, 'job_id');
  const targetDir = checkTargetDir(str(ctx.payload.target_dir, 'target_dir'));
  // Nicht eingebundenes Laufwerk: Fehler melden statt „keine Backups“, sonst verschwänden die Einträge aus der Liste
  if (ctx.payload.target_known === true) assertKnownTarget(targetDir);
  const bundles: BackupBundleInfo[] = scanBundles(targetDir);
  const verifyName = typeof ctx.payload.verify_bundle === 'string' ? ctx.payload.verify_bundle : null;
  if (verifyName) {
    const bundle = bundles.find((b) => b.name === verifyName);
    if (!bundle) throw new AppError('NOT_FOUND', `Backup ${verifyName} nicht gefunden`);
    bundle.verify = await verifyBundleDir(safeJoin(targetDir, verifyName));
  }
  const reporter = new Reporter(ctx.client, { job_id: jobId, kind: 'scan' });
  await reporter.send({ bundles, target_dir: String(ctx.payload.target_dir) });
  return { bundles: bundles.length, target_dir: targetDir };
});

const transferPayload = (p: Record<string, unknown>, jobId: string, runId: string, mode: 'versions' | 'sync'): TransferPayload => ({
  jobId, runId, mode,
  targetDir: typeof p.target_dir === 'string' ? p.target_dir : '',
  trigger: typeof p.trigger === 'string' ? p.trigger : 'manual',
  cursor: typeof p.cursor === 'string' ? p.cursor : null,
  bundle: typeof p.bundle === 'string' ? p.bundle : null,
  retention: normalizeBackupRetention(p.retention),
  targetKnown: p.target_known === true,
});

/** Lauf im Hintergrund; Ergebnis und Fehler meldet er selbst. */
function background(jobId: string, work: Promise<void>): void {
  void work
    .catch((err) => log.error(`Backup-Übertragung abgebrochen: ${err instanceof Error ? err.message : String(err)}`))
    .finally(() => releaseJob(jobId));
}

/** backup.receive – Ziel-Maschine: Bestand melden (`index`) bzw. übertragene Dateien ablegen (`store`). */
registerAction('backup.receive', async (ctx) => {
  const jobId = str(ctx.payload.job_id, 'job_id');
  const runId = str(ctx.payload.run_id, 'run_id');
  const step = ctx.payload.step === 'index' ? 'index' : 'store';
  const p = transferPayload(ctx.payload, jobId, runId, ctx.payload.mode === 'sync' ? 'sync' : 'versions');
  str(p.targetDir, 'target_dir');
  claimJob(jobId);
  background(jobId, receiveStep(ctx.client, step, p));
  return { started: true };
});

/** backup.run – Backup im Hintergrund starten (blockiert die Auftragsschlange nicht); Fortschritt/Ergebnis kommen per Meldung. */
registerAction('backup.run', async (ctx) => {
  const jobId = str(ctx.payload.job_id, 'job_id');
  const runId = str(ctx.payload.run_id, 'run_id');
  const targetDir = ctx.payload.transfer === true ? '' : str(ctx.payload.target_dir, 'target_dir');
  const sources = withReleasedPaths(normalizeBackupSources(ctx.payload.sources), ctx.payload.released_paths);
  const retention = normalizeBackupRetention(ctx.payload.retention);
  const mode = ctx.payload.mode === 'sync' ? 'sync' : 'versions';
  claimJob(jobId);
  // Ziel auf einer anderen Maschine: nur einsammeln und an den Server übergeben
  if (ctx.payload.transfer === true) {
    background(jobId, sendStep(ctx.client, ctx.config, { ...transferPayload(ctx.payload, jobId, runId, mode), sources }));
    return { started: true };
  }
  void runBackupJob({
    client: ctx.client, config: ctx.config, jobId, runId, targetDir, sources, retention, mode, targetKnown: ctx.payload.target_known === true,
    trigger: typeof ctx.payload.trigger === 'string' ? ctx.payload.trigger : 'manual',
  }).catch((err) => {
    releaseJob(jobId);
    log.error(`Backup-Lauf abgebrochen: ${err instanceof Error ? err.message : String(err)}`);
  });
  return { started: true };
});

/** backup.restore – nur mit vom Server geprüfter Bestätigung; der Agent prüft den Bestätigungstext erneut. */
registerAction('backup.restore', async (ctx) => {
  const jobId = str(ctx.payload.job_id, 'job_id');
  const confirmation = (ctx.payload.confirmation ?? {}) as { phrase?: unknown; by?: unknown; at?: unknown };
  const options = {
    client: ctx.client,
    config: ctx.config,
    jobId,
    restoreId: str(ctx.payload.restore_id, 'restore_id'),
    safetyRunId: str(ctx.payload.safety_run_id, 'safety_run_id'),
    targetDir: str(ctx.payload.target_dir, 'target_dir'),
    bundleName: str(ctx.payload.bundle_name, 'bundle_name'),
    sources: normalizeBackupSources(ctx.payload.sources),
    retention: normalizeBackupRetention(ctx.payload.retention),
    sourceIds: Array.isArray(ctx.payload.source_ids) ? ctx.payload.source_ids.filter((x): x is string => typeof x === 'string') : [],
    confirmation: { phrase: String(confirmation.phrase ?? ''), by: String(confirmation.by ?? ''), at: String(confirmation.at ?? '') },
  };
  claimJob(jobId);
  void runRestoreJob(options).catch((err) => {
    releaseJob(jobId);
    log.error(`Restore abgebrochen: ${err instanceof Error ? err.message : String(err)}`);
  });
  return { started: true };
});

/** backup.prune – Replik prüfen und die Aufbewahrung spiegeln: löscht Backups, die es beim Primären nicht mehr gibt; meldet, was vorhanden ist. */
registerAction('backup.prune', async (ctx) => {
  const keep = Array.isArray(ctx.payload.keep) ? ctx.payload.keep.filter((x): x is string => typeof x === 'string') : [];
  // Server ab Agent 0.20.2: nennt die zu löschenden Backups einzeln – alles andere im Ordner bleibt liegen
  const only = Array.isArray(ctx.payload.delete_only) ? ctx.payload.delete_only.filter((x): x is string => typeof x === 'string') : undefined;
  const result = pruneReplica(str(ctx.payload.target_dir, 'target_dir'), keep, ctx.payload.delete === true, only);
  if (result.deleted.length) log.info(`Replik: ${result.deleted.length} Backup(s) gelöscht (Aufbewahrung des Primären gespiegelt)`);
  return { ...result };
});

/** backup.export – Quell-Maschine: ein Backup in den Zwischenspeicher des Servers übergeben. */
registerAction('backup.export', async (ctx) => {
  const r = await exportBundle(ctx.client, { replicaId: str(ctx.payload.replica_id, 'replica_id'), targetDir: str(ctx.payload.target_dir, 'target_dir'), bundle: str(ctx.payload.bundle, 'bundle') });
  log.info(`Replik: Backup ${String(ctx.payload.bundle)} übergeben (${r.files} Dateien, ${r.bytes} Bytes)`);
  return { ...r };
});

/** backup.import – Ziel-Maschine: ein Backup vom Server holen, prüfen und im Zielordner ablegen. */
registerAction('backup.import', async (ctx) => {
  const r = await importBundle(ctx.client, { replicaId: str(ctx.payload.replica_id, 'replica_id'), targetDir: str(ctx.payload.target_dir, 'target_dir'), bundle: str(ctx.payload.bundle, 'bundle') });
  if (!r.skipped) log.info(`Replik: Backup ${String(ctx.payload.bundle)} abgelegt (${r.files} Dateien, ${r.bytes} Bytes)`);
  return { ...r };
});
