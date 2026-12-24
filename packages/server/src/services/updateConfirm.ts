import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { AppContext } from '../context.js';
import { pendingFile, readJson, reportFile, type GuardReport, type PendingUpdate } from '../bootGuard.js';
import { audit } from './audit.js';
import { queueAgentUpdates, recordResult } from './selfUpdate.js';
import { setSetting } from './settings.js';

const SYSTEM = { id: null, label: 'startwächter', type: 'system' as const };

/** Neustart nach einem Update, der noch nicht als gelungen gilt? */
export const updatePending = (ctx: AppContext): boolean => fs.existsSync(pendingFile(ctx.config.dataDir));

/** Der neue Stand läuft: Merker entfernen und jetzt erst die Agents beauftragen. */
export function confirmUpdate(ctx: AppContext): boolean {
  const pending = readJson<PendingUpdate>(pendingFile(ctx.config.dataDir));
  if (!pending) return false;
  fs.rmSync(pendingFile(ctx.config.dataDir), { force: true });
  setSetting(ctx.db, 'update_broken_commit', '');
  audit(ctx.db, { actor_type: 'system', actor_label: SYSTEM.label, action: 'system.update.confirm', target_type: 'system', result: 'success', detail: { to: pending.to_hash.slice(0, 7) } });
  if (pending.agents) queueAgentUpdates(ctx, pending.actor);
  return true;
}

/** Bericht des Startwächters (zurückgesetzt oder aufgegeben) in „Letztes Update“ übernehmen; daraus entsteht auch der Alarm. */
export function takeGuardReport(ctx: AppContext): boolean {
  const file = reportFile(ctx.config.dataDir);
  const report = readJson<GuardReport>(file);
  if (!report) return false;
  recordResult(ctx, SYSTEM, 'failed', report.error);
  setSetting(ctx.db, 'update_broken_commit', report.to_hash);
  audit(ctx.db, { actor_type: 'system', actor_label: SYSTEM.label, action: 'system.update.rollback', target_type: 'system', result: report.rolled_back ? 'success' : 'failure', detail: { error: report.error } });
  fs.rmSync(file, { force: true });
  return true;
}

/** Nach dem Start: eine Minute stabil und über das Netz ansprechbar → bestätigt. Sonst beenden, damit der Startwächter den Versuch zählt. */
export function watchUpdateConfirmation(ctx: AppContext, server: Server, delayMs = 60_000): NodeJS.Timeout | undefined {
  try {
    takeGuardReport(ctx);
  } catch (err) {
    console.error('[DevDeck] Bericht des Startwächters nicht lesbar:', err);
  }
  if (!updatePending(ctx)) return undefined;
  const timer = setTimeout(() => {
    void (async () => {
      const { address, port, family } = server.address() as AddressInfo;
      const host = address === '0.0.0.0' ? '127.0.0.1' : address === '::' ? '[::1]' : family === 'IPv6' ? `[${address}]` : address;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        try {
          if ((await fetch(`http://${host}:${port}/api/health`, { signal: AbortSignal.timeout(10_000) })).ok) {
            confirmUpdate(ctx);
            return;
          }
        } catch {
          /* erneut versuchen */
        }
        await new Promise((r) => setTimeout(r, 3000));
      }
      console.error('[DevDeck] Der neue Stand antwortet nicht – Neustart.');
      process.exit(1);
    })().catch((err) => console.error('[DevDeck] Update-Bestätigung fehlgeschlagen:', err));
  }, delayMs);
  timer.unref();
  return timer;
}
