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
import { runReplicaTick } from './services/backupReplicas.js';
import { runMonitorTick } from './services/monitoring.js';
import { requestWorkspaceStatus, sweepExpiredCommands, sweepOfflineAgents } from './services/provisioning.js';
import type { UserRecord } from './auth/middleware.js';
import { runAutoUpdateTick } from './services/autoUpdate.js';
import { runScheduledBackup } from './services/backups.js';
import { runBackupScheduleTick } from './services/projectBackups.js';
import { pruneMachineLogs } from './services/machineLogs.js';
import { runAllIssueSyncs } from './services/issueSync.js';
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
  attachRemoteRelay(server, ctx); // Fernzugriff (WebSocket-Tunnel)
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
  const monitorTimer = setInterval(() => void runMonitorTick(ctx).catch(() => undefined), 20_000);
  monitorTimer.unref();
  // Replikation von Backups auf zweite Maschinen: alle 20 Sekunden jeden aktiven Abgleich einen Schritt weiterbringen
  const replicaTimer = setInterval(() => {
    try {
      runReplicaTick(ctx);
    } catch {
      /* Fehler nie den Betrieb stoppen */
    }
  }, 20_000);
  replicaTimer.unref();
  // GitHub-Issue-Abgleich (nur für Projekte mit aktiviertem Abgleich): alle 5 Minuten; lokale Änderungen stoßen ihn zusätzlich sofort an
  const issueSyncTimer = setInterval(() => void runAllIssueSyncs(ctx), 5 * 60_000);
  issueSyncTimer.unref();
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
  setTimeout(() => {
    try {
      runScheduledBackup(ctx);
    } catch (err) {
      console.error('[DevDeck] Geplantes Backup fehlgeschlagen:', err);
    }
  }, 30_000).unref();
  console.warn(`[DevDeck] Server läuft auf http://${host}:${port} (Schema v${SCHEMA_VERSION})`);
  return {
    app,
    ctx,
    db: ctx.db,
    server,
    close: async () => {
      clearInterval(sweeper);
      clearInterval(backupTimer);
      clearInterval(logTimer);
      clearInterval(issueSyncTimer);
      clearInterval(statusTimer);
      clearInterval(replicaTimer);
      clearInterval(monitorTimer);
      clearInterval(updateTimer);
      clearInterval(projectBackupTimer);
      await new Promise<void>((resolve) => server.close(() => resolve()));
      ctx.vault?.close();
      ctx.db.close();
    },
  };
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
  startServer().catch((err) => {
    console.error('[DevDeck] Startfehler:', err);
    process.exit(1);
  });
}
