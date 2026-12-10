import { randomUUID } from 'node:crypto';
import { AppError } from '@devdeck/shared';
import type { AppContext } from '../context.js';
import { VaultService } from './vault.js';

/** Secret-Metadaten anlegen (Wert folgt über `setSecretValue`). Gleiche Struktur wie `POST …/secrets`. */
export function createSecretRow(
  ctx: AppContext,
  o: { projectId: string; name: string; environment: string; description: string | null; userId: string },
): string {
  const id = randomUUID();
  const now = new Date().toISOString();
  ctx.db.run(
    `INSERT INTO secrets (id, project_id, name, description, kind, environment,
     vault_reference, version, created_at, updated_at, created_by)
     VALUES (?, ?, ?, ?, 'env', ?, ?, 1, ?, ?, ?)`,
    id, o.projectId, o.name, o.description, o.environment, randomUUID(), now, now, o.userId,
  );
  ctx.db.run(
    `INSERT INTO secret_grants (id, secret_id, subject_type, subject_id, capability, created_at, created_by)
     VALUES (?, ?, 'user', ?, 'secret.update', ?, ?)`,
    randomUUID(), id, o.userId, now, o.userId,
  );
  return id;
}

/**
 * Wert verschlüsselt im Vault ablegen und die Version erhöhen.
 * Jede Version erhält eine eigene Vault-Zeile (`<secretId>.v<version>`): Die alte Zeile bleibt bis zum Commit der DB
 * unangetastet, ein Rollback der DB-Transaktion lässt also nie einen halben Stand zurück. Die abgelöste Zeile
 * wird erst danach per `retireVaultReference` gelöscht (bei Aufruf in einer Transaktion: nach dem Commit).
 */
export function setSecretValue(
  ctx: AppContext,
  o: { projectId: string; secretId: string; value: string },
): { version: number; previousReference: string | null; reference: string } {
  if (!ctx.vault) throw new AppError('VAULT_ERROR', 'Vault ist auf diesem Server nicht initialisiert');
  const secret = ctx.db.get<{ name: string; environment: string; version: number; vault_reference: string }>(
    'SELECT name, environment, version, vault_reference FROM secrets WHERE id = ? AND project_id = ?',
    o.secretId, o.projectId,
  );
  if (!secret) throw new AppError('NOT_FOUND', 'Secret nicht gefunden');
  const version = secret.version + 1;
  const aad = VaultService.aad(o.projectId, secret.name, secret.environment, version, o.secretId);
  const reference = ctx.vault.put(o.value, aad, vaultRowId(o.secretId, version));
  ctx.db.run(
    'UPDATE secrets SET vault_reference = ?, version = ?, updated_at = ? WHERE id = ?',
    reference, version, new Date().toISOString(), o.secretId,
  );
  return { version, previousReference: secret.vault_reference, reference };
}

/** Vault-Zeilen-ID einer Secret-Version. */
export function vaultRowId(secretId: string, version: number): string {
  return `${secretId}.v${version}`;
}

/** Abgelöste Vault-Zeile nach erfolgreichem DB-Commit entfernen (best effort; Platzhalter/fehlende Zeilen sind ok). */
export function retireVaultReference(ctx: AppContext, previous: string | null | undefined, current: string): void {
  if (!ctx.vault || !previous || previous === current) return;
  try {
    ctx.vault.delete(previous);
  } catch {
    /* Platzhalter-Referenz oder Zeile schon weg */
  }
}
