import type { IncomingMessage, Server } from 'node:http';

/** Dateien der Agents (Backups): Dauer unbegrenzt, abgebrochen wird nur bei Stillstand. */
const UPLOAD = /^\/api\/agent\/(replicas|backup-transfers)\//;

/**
 * Node bricht von sich aus jede Anfrage ab, deren Inhalt nach 5 Minuten nicht vollständig da ist – große Backups kämen so nie an.
 * Für alle übrigen Anfragen bleibt die Grenze bestehen.
 */
export function applyHttpTimeouts(server: Server, limits: { totalMs?: number; idleMs?: number } = {}): void {
  const { totalMs = 5 * 60_000, idleMs = 5 * 60_000 } = limits;
  server.requestTimeout = 0;
  server.on('request', (req: IncomingMessage) => {
    if (req.method === 'PUT' && UPLOAD.test(req.url ?? '')) {
      req.setTimeout(idleMs, () => void req.destroy());
      return;
    }
    if (req.method === 'GET' || req.method === 'HEAD') return;
    const timer = setTimeout(() => {
      if (!req.complete) req.destroy();
    }, totalMs);
    timer.unref();
    req.once('close', () => clearTimeout(timer));
  });
}
