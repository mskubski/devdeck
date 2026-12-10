import type { Database } from '../db/database.js';
import { getSetting } from './settings.js';

/** Aufbewahrung (Audit P2-1): verhindert unbegrenztes Wachstum von agent_commands, audit_log und git_metadata. */
export const DEFAULT_COMMAND_RETENTION_DAYS = 14;
export const DEFAULT_AUDIT_RETENTION_DAYS = 365;
const BATCH = 5000;

export interface RetentionResult {
  commands: number;
  audit: number;
  git_metadata: number;
}

/** Tage aus Einstellung `key` (Tabelle settings), sonst Umgebungsvariable, sonst Vorgabe. Ungültig/<1 → Vorgabe. */
function days(db: Database, key: string, env: string, fallback: number): number {
  const raw = getSetting(db, key) ?? process.env[env];
  const n = Number(raw);
  return raw !== null && raw !== undefined && Number.isFinite(n) && n >= 1 ? Math.floor(n) : fallback;
}

/** In Blöcken löschen, damit die SQLite-Schreibsperre nie lange gehalten wird. */
function deleteBatched(db: Database, sql: string, ...params: unknown[]): number {
  let total = 0;
  for (;;) {
    const n = db.run(sql, ...params, BATCH).changes;
    total += n;
    if (n < BATCH) return total;
  }
}

export function runRetention(db: Database, now = Date.now()): RetentionResult {
  const cmdCutoff = new Date(now - days(db, 'retention_commands_days', 'DEVDECK_RETENTION_COMMANDS_DAYS', DEFAULT_COMMAND_RETENTION_DAYS) * 86_400_000).toISOString();
  const auditCutoff = new Date(now - days(db, 'retention_audit_days', 'DEVDECK_RETENTION_AUDIT_DAYS', DEFAULT_AUDIT_RETENTION_DAYS) * 86_400_000).toISOString();

  const commands = deleteBatched(
    db,
    `DELETE FROM agent_commands WHERE id IN (
       SELECT id FROM agent_commands
       WHERE status IN ('done', 'failed', 'expired') AND COALESCE(finished_at, created_at) < ? LIMIT ?)`,
    cmdCutoff,
  );
  const audit = deleteBatched(
    db,
    `DELETE FROM audit_log WHERE id IN (SELECT id FROM audit_log WHERE created_at < ? LIMIT ?)`,
    auditCutoff,
  );
  // je (Projekt, Workspace, Commit) nur die jüngste Zeile behalten
  const git_metadata = deleteBatched(
    db,
    `DELETE FROM git_metadata WHERE id IN (
       SELECT id FROM (
         SELECT id, ROW_NUMBER() OVER (PARTITION BY project_id, COALESCE(workspace_id, ''), commit_sha ORDER BY created_at DESC, rowid DESC) AS rn
         FROM git_metadata)
       WHERE rn > 1 LIMIT ?)`,
  );
  return { commands, audit, git_metadata };
}
