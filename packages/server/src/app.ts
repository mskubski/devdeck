import { createRequire } from 'node:module';
import path from 'node:path';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { AppError } from '@devdeck/shared';
import type { AppContext } from './context.js';
import { handleError, sendError } from './http.js';
import { apiRoutes } from './routes/index.js';

export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "connect-src 'self' ws: wss:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

/** Komponiert die komplette DevDeck-Server-App (testbar ohne listen()). */
export function createApp(ctx: AppContext): Express {
  const { config } = ctx;
  const app = express();
  // AAD der Vault-Einträge beim Entschlüsseln gegen die DB-Zeile prüfen (Zeilentausch in vault.db erkennen)
  ctx.vault?.bindToDatabase(ctx.db);

  app.set('trust proxy', config.trustProxy);
  app.disable('x-powered-by');

  app.use(express.json({ limit: '2mb' }));

  // Einfache Security-Header (ohne externe Dependency)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    // Web UI: nur eigene Skripte (kein Inline-Script); Inline-Styles werden von der UI genutzt; ws/wss für noVNC-Relay
    res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
    // API-Antworten (Tokens, Secrets-Metadaten, Inventar) nie zwischenspeichern
    if (req.path === '/api' || req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.get('/api/health', (_req, res) => {
    try {
      ctx.db.get('SELECT COUNT(*) AS n FROM settings');
    } catch (err) {
      console.error('[DevDeck] Datenbank antwortet nicht:', err);
      res.status(503).json({ error: { code: 'INTERNAL', message: 'Datenbank antwortet nicht' } });
      return;
    }
    res.json({ data: { status: 'ok', name: 'devdeck', time: new Date().toISOString() } });
  });

  app.use('/api', apiRoutes(ctx));

  // Unbekannte API-Routen sauber 404
  app.use('/api', (_req, res) => {
    sendError(res, 404, 'NOT_FOUND', 'API-Endpunkt nicht gefunden');
  });

  // noVNC (VNC-Client im Browser, MPL-2.0) aus dem npm-Paket ausliefern
  try {
    const entry = createRequire(import.meta.url).resolve('@novnc/novnc'); // …/core/rfb.js
    app.use('/vendor/novnc', express.static(path.dirname(path.dirname(entry)), { maxAge: '1h' }));
  } catch {
    /* Paket fehlt: Fernzugriff im Browser nicht verfügbar */
  }

  // Statische Web UI
  // Immer beim Server nachfragen (ETag): nach einem Update sehen alle sofort die neue Oberfläche statt einer zwischengespeicherten
  app.use(express.static(config.webuiDir, { index: 'index.html', extensions: ['html'], setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') }));

  // Zentraler Fehlerhandler (AppError → Envelope, sonst 500 ohne Stack)
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      handleError(res, err);
      return;
    }
    // JSON-Parse-Fehler etc.
    const anyErr = err as { type?: string; status?: number; message?: string };
    if (anyErr?.type === 'entity.parse.failed') {
      sendError(res, 400, 'BAD_REQUEST', 'Ungültiges JSON');
      return;
    }
    handleError(res, err);
  });

  return app;
}
