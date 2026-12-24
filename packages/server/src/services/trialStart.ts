import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { AppError } from '@devdeck/shared';
import type { AppContext } from '../context.js';

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });

/**
 * Probestart des frisch gebauten Stands, während der laufende Server weiterarbeitet: eigener Prozess auf einem freien lokalen Port,
 * mit einer Kopie der Datenbank (so wird auch deren Umbau ausprobiert) und einem leeren Vault. Im Probebetrieb (DEVDECK_TRIAL=1)
 * laufen keine Hintergrundaufgaben, es gehen also keine Alarme, Backups oder Aufträge hinaus.
 */
export async function trialStart(ctx: AppContext, env: NodeJS.ProcessEnv, timeoutMs = 90_000): Promise<void> {
  const dir = path.join(ctx.config.dataDir, 'update-trial');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  let output = '';
  let child: ReturnType<typeof spawn> | null = null;
  try {
    ctx.db.snapshotTo(path.join(dir, 'devdeck.db'));
    const port = await freePort();
    child = spawn(process.execPath, [path.join(ctx.config.repoRoot, 'packages', 'server', 'dist', 'index.js')], {
      cwd: ctx.config.repoRoot,
      env: { ...env, DEVDECK_TRIAL: '1', DEVDECK_DATA_DIR: dir, DEVDECK_BACKUP_TARGET: path.join(dir, 'backups'), DEVDECK_HOST: '127.0.0.1', DEVDECK_PORT: String(port), DEVDECK_REPO_ROOT: ctx.config.repoRoot },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let exited: string | null = null;
    child.once('error', (err) => { exited = err.message; });
    child.once('exit', (code, signal) => { exited ??= `beendet mit ${signal ?? `Code ${code}`}`; });
    const collect = (chunk: Buffer): void => { output = (output + chunk.toString('utf8')).slice(-4000); };
    child.stdout!.on('data', collect);
    child.stderr!.on('data', collect);

    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (exited) {
        const line = output.split('\n').find((l) => /error|fehler/i.test(l))?.trim();
        throw new AppError('INTERNAL', `Neuer Stand startet nicht (${exited})${line ? `: ${line.slice(0, 250)}` : ''}`);
      }
      try {
        const health = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(5000) });
        const page = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(5000) });
        if (health.ok && page.ok) return;
      } catch {
        /* noch nicht bereit */
      }
      if (Date.now() > deadline) throw new AppError('INTERNAL', `Neuer Stand antwortet nach ${Math.round(timeoutMs / 1000)} Sekunden nicht`);
      await new Promise((r) => setTimeout(r, 300));
    }
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      const gone = new Promise((r) => child!.once('exit', r));
      child.kill('SIGKILL');
      await Promise.race([gone, new Promise((r) => setTimeout(r, 5000))]);
    }
    // Kopie der Datenbank nie liegen lassen (Windows gibt Dateien nach dem Prozessende verzögert frei)
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}
