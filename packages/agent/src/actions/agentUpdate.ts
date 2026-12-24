import { execFile, spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { AppError, compareVersions } from '@devdeck/shared';
import { registerAction } from './index.js';
import { git } from '../git.js';
import { changedTrackedFiles, fastForwardToTarget, rollbackMove, updateBranch } from '../updateGit.js';
import { log } from '../logger.js';
import { planUpdate } from '../updatePlan.js';
import { AGENT_VERSION } from '../config.js';
import { getRunningHead, setRunningHead } from '../runtimeInfo.js';
import { installEnv, sanitizedEnv } from '../commandPolicy.js';
import { installRoot, readInstallInfo, updatePackage } from '../packageInstall.js';
import { activeJobLabels, markRestarting, waitForIdle } from '../jobs.js';

const exec = promisify(execFile);

/** So lange wartet ein Update auf laufende Backups, Kopien und Befehle (ein Befehl darf höchstens 30 Minuten laufen). */
const IDLE_WAIT_MS = 35 * 60_000;

/** Repo-Root der laufenden Agent-Installation (packages/agent/dist/actions → Repo). */
function repoRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
}

async function npm(cwd: string, args: string[]): Promise<void> {
  // Feste Argumente, keine Nutzereingaben; unter Windows ist npm eine .cmd-Datei.
  // Umgebung ohne Tokens/Secrets (Agent-Token, Admin-Passwort …); Installationen laufen ohne Lifecycle-Skripte der Abhängigkeiten
  // (der Build ist reines `tsc -b`, kein Paket braucht ein Install-Skript – nur das optionale macOS-`fsevents`).
  const isInstall = args[0] === 'ci' || args[0] === 'install';
  await exec('npm', isInstall ? [...args, '--ignore-scripts'] : args, {
    cwd,
    env: isInstall ? installEnv() : sanitizedEnv(),
    timeout: 10 * 60_000,
    windowsHide: true,
    shell: process.platform === 'win32',
    maxBuffer: 20 * 1024 * 1024,
  });
}

/**
 * Prüft den frisch gebauten Code, bevor der laufende Agent ersetzt wird: `index.js status` muss starten und die
 * erwartete Version melden. So bricht ein defektes Update VOR dem Neustart ab (der alte Agent läuft weiter) und
 * die Fehlermeldung nennt Node-Version und Ausgabe.
 */
async function smokeTest(root: string): Promise<{ version: string; node: string }> {
  const entry = path.join(root, 'packages', 'agent', 'dist', 'index.js');
  try {
    const { stdout } = await exec(process.execPath, [entry, 'status'], { cwd: root, timeout: 30_000, windowsHide: true });
    const info = JSON.parse(stdout) as { agent_version?: string; node?: string };
    if (!info.agent_version) throw new Error('Status-Ausgabe ohne agent_version');
    return { version: info.agent_version, node: info.node ?? process.version };
  } catch (err) {
    const e = err as { stderr?: string; message?: string };
    throw new AppError(
      'INTERNAL',
      `Der neu gebaute Agent startet nicht (Node ${process.version}, ${entry}): ${(e.stderr || e.message || 'unbekannter Fehler').trim().split('\n').slice(-4).join(' | ').slice(0, 400)} – ` +
        'Update abgebrochen, der bisherige Agent läuft weiter.',
    );
  }
}

/** Beim Agent-Start aufrufen: merkt sich den Commit, aus dem der laufende Code stammt. */
export async function recordRunningHead(): Promise<void> {
  const info = readInstallInfo();
  if (info) {
    setRunningHead(info.commit);
    return;
  }
  try {
    const r = await git(repoRoot(), ['rev-parse', '--short', 'HEAD']);
    if (r.code === 0) setRunningHead(r.stdout.trim());
  } catch {
    setRunningHead(null);
  }
}

/** Nach dem Ergebnis-Report neu starten (systemd startet bei Exit-Code ≠ 0, sonst Selbst-Respawn). */
export function scheduleRestart(): NodeJS.Timeout {
  markRestarting();
  // Kein unref: Ab hier holt der Worker nichts mehr ab. Hielte der Timer den Prozess nicht offen, endete er mit Code 0,
  // bevor er den Nachfolger startet – und der Agent bliebe offline.
  return setTimeout(() => {
    log.info('Neustart nach Update …');
    if (process.env.INVOCATION_ID) {
      process.exit(75);
    }
    const child = spawn(process.execPath, process.argv.slice(1), {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, DEVDECK_START_DELAY_MS: '3000' },
    });
    child.unref();
    process.exit(0);
  }, 1500);
}

/**
 * agent.update – aktualisiert die Agent-Installation: nur Fast-Forward-Pull
 * (nie reset/stash), npm install, Build, danach Neustart. Wartet vorher auf laufende Backups, Kopien und Befehle
 * (währenddessen nimmt der Worker nichts Neues an), damit der Neustart sie nicht abbricht.
 */
registerAction('agent.update', async (ctx) => {
  const busy = activeJobLabels();
  if (busy.length > 0) log.info(`Update wartet, bis fertig ist: ${busy.join(', ')}`);
  await waitForIdle(IDLE_WAIT_MS);
  if (readInstallInfo()) {
    // Installation per Setup.exe/.pkg: kein Git-Repository, Updates kommen als geprüftes Paket aus den GitHub Releases
    const done = await updatePackage({ root: installRoot(), current: AGENT_VERSION });
    if (!done) {
      const wanted = ctx.payload.server_version;
      if (typeof wanted === 'string' && compareVersions(wanted, AGENT_VERSION) > 0) {
        throw new AppError('CONFLICT', `Das Paket für Agent ${wanted} ist noch nicht veröffentlicht (GitHub baut es nach jeder neuen Version, das dauert etwa 10 Minuten). Bitte später erneut versuchen.`);
      }
      return { from: AGENT_VERSION, to: AGENT_VERSION, restarting: false, up_to_date: true };
    }
    log.info(`Update ${AGENT_VERSION} -> ${done.version} (Paket) abgeschlossen, Neustart`);
    scheduleRestart();
    return { from: AGENT_VERSION, to: done.version, restarting: true, new_version: done.version, running_version: AGENT_VERSION, node: process.version, entry: process.argv[1] ?? '', restart_mode: 'Neustart als neuer Prozess' };
  }
  const root = repoRoot();
  let changed = await changedTrackedFiles(root);
  // package-lock.json wird von npm gelegentlich umgeschrieben und ist nie von Hand geändert → zurücksetzen statt blockieren
  if (changed.length > 0 && changed.every((f) => f === 'package-lock.json')) {
    await git(root, ['checkout', '--', 'package-lock.json']);
    changed = await changedTrackedFiles(root);
  }
  if (changed.length > 0) {
    throw new AppError(
      'GIT_DIRTY',
      `Agent-Installation (${root}) hat lokale Änderungen an versionierten Dateien – Update gestoppt: ${changed.slice(0, 5).join(', ')}${changed.length > 5 ? ' …' : ''}`,
      { files: changed.slice(0, 20) },
    );
  }
  const move = await fastForwardToTarget(root);
  const { before, after } = move;
  if (move.switched) log.info(`Branch gewechselt: ${move.beforeBranch} -> ${updateBranch()}`);
  const plan = planUpdate(before, after, getRunningHead());
  const undo = async (): Promise<void> => {
    // Defektes Update nicht auf der Platte stehen lassen: zurück auf den alten Stand und neu bauen (best effort)
    try {
      await rollbackMove(root, move);
      await npm(root, ['ci', '--no-audit', '--no-fund']).catch(() => npm(root, ['install', '--no-audit', '--no-fund']));
      await npm(root, ['run', 'build']);
      log.info(`Update zurückgenommen: wieder auf ${move.before}`);
    } catch (e) {
      log.error(`Rücknahme fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  try {
    // `npm ci` statt `npm install`: verändert die package-lock.json nicht (sonst gilt der Ordner als „geändert“)
    if (plan.install) {
      try {
        await npm(root, ['ci', '--no-audit', '--no-fund']);
      } catch {
        // `npm ci` löscht node_modules zuerst; bei einem Fehler (z. B. Dateisperre unter Windows) reparieren
        await npm(root, ['install', '--no-audit', '--no-fund']);
      }
    }
    if (plan.build) await npm(root, ['run', 'build']);
  } catch (err) {
    await undo();
    throw new AppError(
      'INTERNAL',
      `Build fehlgeschlagen, Stand ${move.before} wiederhergestellt (Agent läuft unverändert weiter): ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!plan.restart) {
    log.info(`Agent ist bereits auf dem neuesten Stand (${after})`);
    return { from: before, to: after, restarting: false, up_to_date: true };
  }
  log.info(`Update ${before} -> ${after}: Build fertig, prüfe neuen Code …`);
  const fresh = await smokeTest(root).catch(async (err) => {
    await undo();
    throw err;
  });
  const mode = process.env.INVOCATION_ID ? 'systemd (Exit-Code 75)' : 'Neustart als neuer Prozess';
  log.info(`Update ${before} -> ${after} abgeschlossen: neue Version ${fresh.version}, Node ${process.version}, Neustart: ${mode}`);
  scheduleRestart();
  return {
    from: before, to: after, restarting: true,
    new_version: fresh.version, running_version: AGENT_VERSION, node: process.version,
    entry: process.argv[1] ?? '', restart_mode: mode,
  };
});
