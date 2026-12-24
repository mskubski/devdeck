import fs from 'node:fs';
import path from 'node:path';
import type { ServerClient } from './client.js';
import { claudeDir } from './sessionScanner.js';
import { log } from './logger.js';

type Report = 'working' | 'waiting' | 'ready' | 'ended';
const STATE: Record<string, Report> = { SessionStart: 'ready', UserPromptSubmit: 'working', Notification: 'waiting', Stop: 'ready', SessionEnd: 'ended' };
const ID = /^[A-Za-z0-9_-]{1,100}$/;

/**
 * Ereignisse der Claude-Hooks an den Server weitergeben. Nach einer erteilten Freigabe meldet Claude nichts;
 * dass es weitergeht, zeigt das wieder wachsende Transcript (nur Änderungszeit und Größe, nie der Inhalt).
 */
export class LiveSessions {
  readonly #waiting = new Map<string, { workspaceId: string; file: string; signature: string | null }>();
  readonly #timer: NodeJS.Timeout;
  #queue: Promise<void> = Promise.resolve();

  constructor(private readonly client: Pick<ServerClient, 'request'>, private readonly dir = claudeDir(), intervalMs = 5_000) {
    this.#timer = setInterval(() => this.check(), intervalMs);
    this.#timer.unref();
  }

  /** false, wenn das Ereignis nicht verwertbar ist. */
  handle(body: Record<string, unknown>): boolean {
    const state = STATE[String(body.event)];
    const { workspace_id: workspaceId, session_id: sessionId, transcript_path: transcript } = body;
    if (!state || typeof workspaceId !== 'string' || !ID.test(workspaceId) || typeof sessionId !== 'string' || !ID.test(sessionId)) return false;
    this.#waiting.delete(sessionId);
    if (state === 'waiting' && typeof transcript === 'string') {
      const file = path.resolve(transcript);
      const rel = path.relative(path.join(this.dir, 'projects'), file);
      // Basis ist erst die nächste Prüfung: Die Nachricht, die auf Freigabe wartet, wird evtl. noch geschrieben
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) this.#waiting.set(sessionId, { workspaceId, file, signature: null });
    }
    this.#send(workspaceId, sessionId, state);
    return true;
  }

  check(): void {
    for (const [sessionId, w] of this.#waiting) {
      let signature: string;
      try {
        const st = fs.statSync(w.file);
        signature = `${st.mtimeMs}:${st.size}`;
      } catch {
        continue;
      }
      if (w.signature === null) w.signature = signature;
      else if (w.signature !== signature) {
        this.#waiting.delete(sessionId);
        this.#send(w.workspaceId, sessionId, 'working');
      }
    }
  }

  /** Nacheinander senden, damit die Reihenfolge stimmt; ein Fehlschlag ist unkritisch (der nächste Zustand kommt bestimmt). */
  #send(workspaceId: string, sessionId: string, state: Report): void {
    this.#queue = this.#queue.then(async () => {
      try {
        const res = await this.client.request('POST', '/api/agent/sessions/live', { body: { workspace_id: workspaceId, external_id: sessionId, state }, timeoutMs: 10_000 });
        if (res.status >= 400 && res.status !== 404) log.warn(`Live-Status nicht angenommen: HTTP ${res.status}`);
      } catch (err) {
        log.warn(`Live-Status nicht gemeldet: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
  }

  /** Für Tests: alles Eingereihte ist gesendet. */
  idle(): Promise<void> {
    return this.#queue;
  }

  stop(): void {
    clearInterval(this.#timer);
  }
}
