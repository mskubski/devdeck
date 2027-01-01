import './bootGuard.js'; // muss der erste Import bleiben: fängt einen nach dem Update nicht startenden Stand ab
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Server } from 'node:http';
import { attachRemoteRelay } from './services/remoteRelay.js';
import { loadConfig, type Env, type ServerConfig } from './config.js';
import { Database } from './db/database.js';
import { migrate, SCHEMA_VERSION } from './db/schema.js';
import { createApp } from './app.js';
import type { AppContext } from './context.js';
import { hashPassword } from './auth/passwords.js';
import { audit } from './services/audit.js';
import { runAlertTick } from './services/alerts/engine.js';
import { runReplicaTick } from './services/backupReplicas.js';
import { runMonitorTick } from './services/monitoring.js';
import { runRetention } from './services/retention.js';
import { runSecretDeliveryTick } from './services/workspaceSecrets.js';
import { requestWorkspaceStatus, sweepExpiredCommands, sweepOfflineAgents } from './services/provisioning.js';
import type { UserRecord } from './auth/middleware.js';
import { runAutoUpdateTick, runCatchUpTick } from './services/autoUpdate.js';
import { watchUpdateConfirmation } from './services/updateConfirm.js';
import { runScheduledBackup } from './services/backups.js';
import { runBackupScheduleTick } from './services/projectBackups.js';
import { applyHttpTimeouts } from './httpTimeouts.js';
import { pruneMachineLogs } from './services/machineLogs.js';
import { refreshConnectors } from './services/connectorCheck.js';
import { runAllIssueSyncs } from './services/issueSync.js';
import { runAppAutoSync } from './services/projectApps.js';
import { VaultService } from './vault/vault.js';

export interface RunningServer {
  app: ReturnType<typeof createApp>;
  ctx: AppContext;
  db: Database;
  server: Server;
  close(): Promise<void>;
}

/** Erstellt beim allerersten Start einen Admin aus Env (niemals Default-Passwort). */
export function bootstrapAdmin(ctx: AppContext): UserRecord | null {
  const { db, config } = ctx;
  const count = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM users');
  if ((count?.n ?? 0) > 0) return null;
  if (!config.bootstrapAdminEmail || !config.bootstrapAdminPassword) {
    console.warn(
      '[DevDeck] Keine Benutzer vorhanden. Lege den initialen Admin an, indem ' +
        'DEVDECK_ADMIN_EMAIL und DEVDECK_ADMIN_PASSWORD gesetzt sind.',
    );
    return null;
  }
  const now = new Date().toISOString();
  const user: UserRecord = {
    id: randomUUID(),
    email: config.bootstrapAdminEmail.trim().toLowerCase(),
    password_hash: hashPassword(config.bootstrapAdminPassword),
    system_role: 'admin',
    display_name: 'Administrator',
    created_at: now,
    updated_at: now,
    disabled: 0,
  };
  db.run(
    `INSERT INTO users (id, email, password_hash, system_role, display_name, created_at, updated_at, disabled)
     VALUES (?, ?, ?, 'admin', ?, ?, ?, 0)`,
    user.id,
    user.email,
    user.password_hash,
    user.display_name,
    user.created_at,
    user.updated_at,
  );
  audit(db, {
    actor_type: 'system',
    actor_label: 'bootstrap',
    action: 'user.bootstrap_admin',
    target_type: 'user',
    target_id: user.id,
    result: 'success',
    detail: { email: user.email },
  });
  console.warn(`[DevDeck] Initialer Admin angelegt: ${user.email}`);
  return user;
}

/** Anwendungskontext + DB aufbauen (ohne listen – für Tests und Start). */
export function createServerContext(
  env: Env = process.env,
  overrides: Partial<ServerConfig> = {},
): AppContext {
  const config = loadConfig(env, overrides);
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(path.dirname(config.vaultKeyPath), { recursive: true });
  fs.mkdirSync(config.backupTarget, { recursive: true });
  const db = new Database(config.dbPath);
  migrate(db);
  const vault = new VaultService(config.vaultKeyPath, env.DEVDECK_VAULT_KEY ?? null);
  const ctx: AppContext = { db, config, vault };
  if (vault.keyCreated) {
    audit(db, {
      actor_type: 'system',
      actor_label: 'bootstrap',
      action: 'vault.key.create',
      result: 'success',
      detail: { key_id: vault.keyId, path: config.vaultKeyPath },
    });
    console.warn(
      `[DevDeck] Neuer Vault-Key erzeugt unter ${config.vaultKeyPath} (0600). ` +
        'Dieser Key ist unersetzlich – ohne ihn sind gespeicherte Secrets verloren. Sichern!',
    );
  }
  bootstrapAdmin(ctx);
  return ctx;
}

/** Server starten (Deploy-Betrieb). */
export async function startServer(
  env: Env = process.env,
  overrides: Partial<ServerConfig> = {},
): Promise<RunningServer> {
  const ctx = createServerContext(env, overrides);
  try {
    ctx.runningCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ctx.config.repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    /* kein Git-Checkout – Staleness-Erkennung entfällt */
  }
  const app = createApp(ctx);
  const { host, port } = ctx.config;
  const server = await new Promise<Server>((resolve, reject) => {
    const s = app.listen(port, host, () => resolve(s));
    s.on('error', reject);
  });
  applyHttpTimeouts(server);
  attachRemoteRelay(server, ctx); // Fernzugriff (WebSocket-Tunnel)
  // Probestart vor einem Update: nur antworten, keine Hintergrundaufgaben (die Datenbank ist eine Kopie der echten)
  if (env.DEVDECK_TRIAL === '1') {
    return { app, ctx, db: ctx.db, server, close: async () => { server.closeAllConnections(); server.close(); ctx.vault?.close(); ctx.db.close(); } };
  }
  const confirmTimer = watchUpdateConfirmation(ctx, server);
  // Hintergrund-Sweeper: offline-Maschinen + abgelaufene Commands
  const sweeper = setInterval(() => {
    try {
      sweepOfflineAgents(ctx.db);
      sweepExpiredCommands(ctx.db);
    } catch {
      /* Fehler nie den Betrieb stoppen */
    }
  }, 60_000);
  sweeper.unref();
  // Fehlerprotokolle der Maschinen: Aufbewahrung (30 Tage, Obergrenze je Maschine) beim Start und danach alle 6 Stunden durchsetzen
  const pruneLogs = (): void => {
    try {
      pruneMachineLogs(ctx.db);
    } catch (err) {
      console.error('[DevDeck] Log-Aufbewahrung fehlgeschlagen:', err);
    }
  };
  setTimeout(pruneLogs, 60_000).unref();
  // Aufbewahrung für Befehle, Audit-Log und Git-Metadaten: kurz nach dem Start und danach täglich
  const retention = (): void => {
    try {
      runRetention(ctx.db);
    } catch (err) {
      console.error('[DevDeck] Aufbewahrung (Retention) fehlgeschlagen:', err);
    }
  };
  setTimeout(retention, 120_000).unref();
  const retentionTimer = setInterval(retention, 24 * 3_600_000);
  retentionTimer.unref();
  const logTimer = setInterval(pruneLogs, 6 * 3_600_000);
  logTimer.unref();
  // Workspace-Status regelmäßig erneuern (alle 5 Minuten für Maschinen, die online sind und deren letzte Prüfung älter als 10 Minuten ist):
  // So zeigen „neue Commits auf dem Remote“ und der Git-Zustand den echten GitHub-Stand, nicht den der letzten manuellen Prüfung.
  const statusTimer = setInterval(() => {
    try {
      const stale = new Date(Date.now() - 10 * 60_000).toISOString();
      const list = ctx.db.all<{ id: string; machine_id: string | null; local_path: string }>(
        `SELECT w.id, w.machine_id, w.local_path FROM workspaces w JOIN machines m ON m.id = w.machine_id
         WHERE m.agent_status = 'online' AND m.revoked_at IS NULL AND (w.checked_at IS NULL OR w.checked_at < ?)
           AND w.project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)`,
        stale,
      );
      for (const w of list) requestWorkspaceStatus(ctx.db, w, null);
    } catch {
      /* Fehler nie den Betrieb stoppen */
    }
  }, 5 * 60_000);
  statusTimer.unref();
  // Monitoring: fällige Prüfungen alle 20 Sekunden
  const monitorTimer = setInterval(() => void runMonitorTick(ctx).catch((err) => console.error('[DevDeck] Monitoring-Lauf fehlgeschlagen:', err)), 20_000);
  monitorTimer.unref();
  // Alarme: jede Minute; erst nach einer Anlaufzeit, damit sich die Maschinen nach einem Neustart wieder melden können
  const alertsFrom = Date.now() + 3 * 60_000;
  const alertTimer = setInterval(() => {
    if (Date.now() < alertsFrom) return;
    runAlertTick(ctx).catch((err) => console.error('[DevDeck] Alarm-Lauf fehlgeschlagen:', err));
  }, 60_000);
  alertTimer.unref();
  // Replikation von Backups auf zweite Maschinen: alle 20 Sekunden jeden aktiven Abgleich einen Schritt weiterbringen
  const replicaTimer = setInterval(() => {
    try {
      runReplicaTick(ctx);
    } catch {
      /* Fehler nie den Betrieb stoppen */
    }
  }, 20_000);
  replicaTimer.unref();
  // Geänderte Secrets an die Maschinen verteilen, die sie nutzen dürfen: alle 30 Sekunden
  const secretTimer = setInterval(() => {
    try {
      runSecretDeliveryTick(ctx);
    } catch (err) {
      console.error('[DevDeck] Verteilen der Secrets fehlgeschlagen:', err instanceof Error ? err.message : err);
    }
  }, 30_000);
  secretTimer.unref();
  // GitHub-Issue-Abgleich (nur für Projekte mit aktiviertem Abgleich): alle 5 Minuten; lokale Änderungen stoßen ihn zusätzlich sofort an
  const issueSyncTimer = setInterval(() => void runAllIssueSyncs(ctx).catch((err) => console.error('[DevDeck] Issue-Abgleich fehlgeschlagen:', err)), 5 * 60_000);
  issueSyncTimer.unref();
  // Live-Daten von Vercel/Supabase: jede Minute nachsehen, was älter als 15 Minuten ist
  const connectorTimer = setInterval(() => void refreshConnectors(ctx).catch((err) => console.error('[DevDeck] Konnektor-Abfrage fehlgeschlagen:', err)), 60_000);
  connectorTimer.unref();
  // Automatischer Store-Abgleich der Apps (Google Play / App Store Connect): alle 15 Minuten fällige Apps abrufen
  const appSyncTimer = setInterval(() => void runAppAutoSync(ctx).catch((err) => console.error('[DevDeck] App-Abgleich fehlgeschlagen:', err)), 15 * 60_000);
  appSyncTimer.unref();
  // Backup-Scheduler: stündlich prüfen, ob das Intervall (Default 24 h) verstrichen ist
  const backupTimer = setInterval(() => {
    try {
      runScheduledBackup(ctx);
    } catch (err) {
      console.error('[DevDeck] Geplantes Backup fehlgeschlagen:', err);
    }
  }, 3_600_000);
  backupTimer.unref();
  // Projekt-Backups: jede Minute prüfen, ob ein Job nach seinem Zeitplan fällig ist (und hängende Läufe aufräumen)
  const projectBackupTimer = setInterval(() => {
    try {
      runBackupScheduleTick(ctx);
    } catch (err) {
      console.error('[DevDeck] Projekt-Backup-Zeitplan fehlgeschlagen:', err);
    }
  }, 60_000);
  projectBackupTimer.unref();
  // Automatisches Update (nur wenn in der System-Seite aktiviert): alle 10 Minuten prüfen
  const updateTimer = setInterval(() => {
    runAutoUpdateTick(ctx).catch((err) => console.error('[DevDeck] Auto-Update fehlgeschlagen:', err));
  }, 600_000);
  updateTimer.unref();
  // Liegt schon neuerer Code auf der Platte (der Agent hat im selben Ordner aktualisiert)? Dann den Server nachziehen
  const catchUpTimer = setInterval(() => {
    runCatchUpTick(ctx).catch((err) => console.error('[DevDeck] Neustart auf den neuen Stand fehlgeschlagen:', err));
  }, 60_000);
  catchUpTimer.unref();
  setTimeout(() => {
    try {
      runScheduledBackup(ctx);
    } catch (err) {
      console.error('[DevDeck] Geplantes Backup fehlgeschlagen:', err);
    }
  }, 30_000).unref();
  console.warn(`[DevDeck] Server läuft auf http://${host}:${port} (Schema v${SCHEMA_VERSION})`);
  const tlsWarning = plainHttpWarning(ctx.config);
  if (tlsWarning) console.warn(tlsWarning);
  let closing: Promise<void> | null = null;
  return {
    app,
    ctx,
    db: ctx.db,
    server,
    close: () => (closing ??= (async () => {
      clearInterval(sweeper);
      clearInterval(secretTimer);
      clearTimeout(confirmTimer);
      clearInterval(backupTimer);
      clearInterval(logTimer);
      clearInterval(issueSyncTimer);
      clearInterval(connectorTimer);
      clearInterval(appSyncTimer);
      clearInterval(statusTimer);
      clearInterval(replicaTimer);
      clearInterval(monitorTimer);
      clearInterval(alertTimer);
      clearInterval(updateTimer);
      clearInterval(catchUpTimer);
      clearInterval(projectBackupTimer);
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeIdleConnections();
        // offene Verbindungen (Long-Polls, WebSocket-Tunnel) nach kurzer Frist trennen, damit das Beenden nicht hängt
        setTimeout(() => server.closeAllConnections(), 3000).unref();
      });
      ctx.vault?.close();
      ctx.db.close();
    })()),
  };
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost', '[::1]']);

/** Warnt, wenn DevDeck im Netz per Klartext-HTTP erreichbar ist (Zugangsdaten, Tokens und Sitzungen wären mitlesbar). */
export function plainHttpWarning(config: Pick<ServerConfig, 'host' | 'trustProxy' | 'secureCookies'>): string | null {
  if (LOOPBACK_HOSTS.has(config.host) || config.trustProxy || config.secureCookies) return null;
  return (
    `[DevDeck] WARNUNG: Der Server lauscht auf ${config.host} ohne HTTPS-Hinweis – Anmeldung, Agent-Tokens und Secrets laufen im Klartext durchs Netz. ` +
    'Betreibe DevDeck hinter einem TLS-Reverse-Proxy (DEVDECK_TRUST_PROXY=1 bzw. DEVDECK_SECURE_COOKIES=1) oder binde ihn an 127.0.0.1.'
  );
}

/** Geordnetes Beenden bei SIGTERM/SIGINT (systemd stop, Strg+C): Timer stoppen, Verbindungen schließen, Datenbank sauber schließen. */
export function installShutdownHandlers(running: RunningServer): void {
  let started = false;
  const shutdown = (signal: string): void => {
    if (started) return;
    started = true;
    console.warn(`[DevDeck] ${signal} empfangen – Server wird beendet …`);
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref();
    running.close().then(
      () => process.exit(0),
      (err) => {
        console.error('[DevDeck] Fehler beim Beenden:', err);
        process.exit(1);
      },
    );
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  // Ein einzelner unbehandelter Fehler (Hintergrundjob, Netzwerkfehler) darf den Server nicht beenden: protokollieren und weiterlaufen
  process.on('unhandledRejection', (reason) => {
    console.error('[DevDeck] Unbehandelte Promise-Ablehnung:', reason);
  });
  process.on('uncaughtException', (err) => {
    console.error('[DevDeck] Unbehandelter Fehler:', err);
  });
  startServer().then(installShutdownHandlers).catch((err) => {
    console.error('[DevDeck] Startfehler:', err);
    process.exit(1);
  });
}
