import { AppError } from '@devdeck/shared';
import type { AppContext } from '../context.js';
import { getConnector, listConnectors, type ConnectorCheckResult } from './connectors/index.js';

const REFRESH_MS = 15 * 60_000;

/** Konnektor mit dem Token aus dem Vault prüfen und das Ergebnis samt Live-Daten speichern. */
export async function checkConnector(ctx: AppContext, id: string): Promise<ConnectorCheckResult> {
  const { db } = ctx;
  const row = db.get<{ type: string; config_json: string; vault_reference: string | null }>(
    'SELECT c.type, c.config_json, s.vault_reference FROM project_connectors c LEFT JOIN secrets s ON s.id = c.secret_id WHERE c.id = ?', id,
  );
  if (!row) throw new AppError('NOT_FOUND', 'Konnektor nicht gefunden');
  const connector = getConnector(row.type);
  if (!connector) throw new AppError('INTERNAL', `Konnektor-Typ nicht mehr verfügbar: ${row.type}`);
  if (!ctx.vault) throw new AppError('VAULT_ERROR', 'Vault ist nicht initialisiert');
  if (!row.vault_reference || !ctx.vault.has(row.vault_reference)) {
    throw new AppError('SECRET_UNAVAILABLE', 'Für diesen Konnektor ist kein Credential-Wert im Vault hinterlegt');
  }
  const result = await connector.check({
    config: JSON.parse(row.config_json) as Record<string, string>,
    credential: ctx.vault.getString(row.vault_reference),
    fetch: ctx.fetch ?? fetch,
  });
  save(ctx, id, result);
  return result;
}

function save(ctx: AppContext, id: string, result: ConnectorCheckResult): void {
  ctx.db.run(
    'UPDATE project_connectors SET last_check_at = ?, last_check_ok = ?, last_check_message = ?, live_json = ? WHERE id = ?',
    new Date().toISOString(), result.ok ? 1 : 0, result.message, result.live ? JSON.stringify(result.live) : null, id,
  );
}

let running = false;

/** Live-Daten (Vercel, Supabase) auffrischen, die älter als 15 Minuten sind; nacheinander, damit die Anbieter-Limits nie ein Thema werden. */
export async function refreshConnectors(ctx: AppContext, now = Date.now()): Promise<number> {
  if (running) return 0;
  running = true;
  try {
    const types = listConnectors().filter((c) => c.arch).map((c) => c.type);
    const due = ctx.db.all<{ id: string }>(
      `SELECT c.id FROM project_connectors c JOIN projects p ON p.id = c.project_id
       WHERE p.deleted_at IS NULL AND p.archived_at IS NULL AND c.type IN (${types.map(() => '?').join(',')}) AND (c.last_check_at IS NULL OR c.last_check_at <= ?)`,
      ...types, new Date(now - REFRESH_MS).toISOString(),
    );
    for (const { id } of due) {
      try {
        await checkConnector(ctx, id);
      } catch (err) {
        save(ctx, id, { ok: false, message: err instanceof AppError ? err.message : 'Prüfung fehlgeschlagen' });
      }
    }
    return due.length;
  } finally {
    running = false;
  }
}
