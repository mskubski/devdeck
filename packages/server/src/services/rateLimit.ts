import type { Response } from 'express';

/**
 * Einfacher In-Memory-Backoff für unauthentifizierte Endpunkte (Login, Agent-Enrollment).
 * Zählt Fehlversuche je Schlüssel (IP bzw. Konto); mit dem `freeAttempts`-ten Fehlversuch Sperre mit exponentiell wachsender Dauer.
 */
interface Entry {
  fails: number;
  firstAt: number;
  lockedUntil: number;
  lastAuditAt: number;
  suppressed: number;
}

export interface BackoffOptions {
  freeAttempts: number;
  baseLockMs: number;
  maxLockMs: number;
  windowMs: number;
  maxKeys?: number;
}

export class Backoff {
  private readonly entries = new Map<string, Entry>();
  constructor(private readonly opts: BackoffOptions) {}

  private get(key: string, now: number): Entry | undefined {
    const e = this.entries.get(key);
    if (e && now - e.firstAt > this.opts.windowMs && e.lockedUntil <= now) {
      this.entries.delete(key);
      return undefined;
    }
    return e;
  }

  /** Verbleibende Sperrzeit in ms (0 = frei). */
  lockedForMs(key: string, now = Date.now()): number {
    const e = this.get(key, now);
    return e && e.lockedUntil > now ? e.lockedUntil - now : 0;
  }

  fail(key: string, now = Date.now()): void {
    let e = this.get(key, now);
    if (!e) {
      if (this.entries.size >= (this.opts.maxKeys ?? 10_000)) {
        // Speicher begrenzen: älteste Einträge verwerfen
        const first = this.entries.keys().next().value;
        if (first !== undefined) this.entries.delete(first);
      }
      e = { fails: 0, firstAt: now, lockedUntil: 0, lastAuditAt: 0, suppressed: 0 };
      this.entries.set(key, e);
    }
    e.fails += 1;
    if (e.fails >= this.opts.freeAttempts) {
      const over = e.fails - this.opts.freeAttempts;
      e.lockedUntil = now + Math.min(this.opts.maxLockMs, this.opts.baseLockMs * 2 ** Math.min(over, 20));
    }
  }

  success(key: string): void {
    this.entries.delete(key);
  }

  /**
   * Fehl-Audits aggregieren: höchstens eine Zeile je Schlüssel und Zeitfenster.
   * Gibt die Zahl der unterdrückten Versuche seit der letzten Zeile zurück, oder null, wenn nicht geschrieben werden soll.
   */
  auditSlot(key: string, intervalMs = 60_000, now = Date.now(), freeRows = 0): number | null {
    const e = this.entries.get(key);
    if (!e) return 0;
    if (e.fails <= freeRows) return 0; // die ersten Fehlversuche immer protokollieren
    if (e.lastAuditAt === 0 || now - e.lastAuditAt >= intervalMs) {
      const n = e.suppressed;
      e.lastAuditAt = now;
      e.suppressed = 0;
      return n;
    }
    e.suppressed += 1;
    return null;
  }
}

/** 429 mit Retry-After senden. */
export function sendRateLimited(res: Response, lockedMs: number): void {
  const seconds = Math.max(1, Math.ceil(lockedMs / 1000));
  res.setHeader('Retry-After', String(seconds));
  res.status(429).json({ error: { code: 'RATE_LIMITED', message: `Zu viele Versuche – bitte in ${seconds} s erneut versuchen` } });
}

/** Text für Audit-/Label-Felder begrenzen. */
export function clip(text: string, max = 200): string {
  return text.length > max ? text.slice(0, max) : text;
}
