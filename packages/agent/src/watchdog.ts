import fs from 'node:fs';
import path from 'node:path';
import type { WatchdogConfig } from '@devdeck/shared';
import { activeConfigFile, type AgentConfig } from './config.js';
import { log } from './logger.js';

/**
 * Server-Wächter: prüft jede Minute, ob der DevDeck-Server antwortet, und meldet einen Ausfall (und die Rückkehr) selbst per Telegram.
 * Die Konfiguration kommt über den Heartbeat und liegt neben agent.json (nur für den Benutzer lesbar), damit sie einen Neustart übersteht,
 * während der Server weg ist.
 */

export const watchdogFile = (): string => path.join(path.dirname(activeConfigFile()), 'watchdog.json');

interface Stored extends WatchdogConfig {
  /** Beginn eines gemeldeten Ausfalls: nach einem Agent-Neustart wird weder doppelt gemeldet noch die Entwarnung vergessen */
  reported_since?: string | null;
}

function parseConfig(raw: unknown): WatchdogConfig | null {
  const c = (raw ?? {}) as Partial<WatchdogConfig>;
  if (typeof c.revision !== 'string' || typeof c.bot_token !== 'string' || typeof c.chat_id !== 'string') return null;
  if (!/^\d{5,20}:[A-Za-z0-9_-]{20,100}$/.test(c.bot_token)) return null; // steht später in der URL
  const minutes = Number(c.minutes);
  if (!Number.isFinite(minutes) || minutes < 1) return null;
  return { revision: c.revision, bot_token: c.bot_token, chat_id: c.chat_id, minutes };
}

export interface Watchdog {
  revision(): string | null;
  update(answer: unknown): void;
  /** Eine Prüfung (sonst minütlich per Timer). */
  tick(now?: number): Promise<void>;
  stop(): void;
}

export function startWatchdog(config: AgentConfig, options: { intervalMs?: number; fetchImpl?: typeof fetch; file?: string } = {}): Watchdog {
  const intervalMs = options.intervalMs ?? 60_000;
  const doFetch = options.fetchImpl ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const file = options.file ?? watchdogFile();
  let current: Stored | null = null;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Stored;
    const parsed = parseConfig(raw);
    current = parsed && { ...parsed, reported_since: typeof raw.reported_since === 'string' ? raw.reported_since : null };
  } catch {
    /* kein Wächter */
  }

  const save = (): void => {
    try {
      if (!current) {
        fs.rmSync(file, { force: true });
        return;
      }
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(current), { mode: 0o600 });
      fs.chmodSync(file, 0o600);
    } catch (err) {
      log.warn(`Wächter-Konfiguration nicht speicherbar: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const serverUp = async (): Promise<boolean> => {
    try {
      const res = await doFetch(`${config.serverUrl}/api/health`, { signal: AbortSignal.timeout(10_000) });
      const body = (await res.json()) as { data?: { name?: string } };
      return res.ok && body?.data?.name === 'devdeck';
    } catch {
      return false;
    }
  };

  /** false, wenn die Nachricht nicht zugestellt wurde (dann beim nächsten Lauf erneut). */
  const send = async (text: string): Promise<boolean> => {
    if (!current) return false;
    try {
      const res = await doFetch(`https://api.telegram.org/bot${current.bot_token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: current.chat_id, text }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) log.warn(`Wächter: Telegram antwortet mit HTTP ${res.status}`);
      return res.ok;
    } catch {
      log.warn('Wächter: Telegram nicht erreichbar'); // vermutlich ist diese Maschine selbst ohne Netz
      return false;
    }
  };

  let failingSince: number | null = null;
  let lastTick = 0;
  let running = false;
  const clock = (ms: number | string): string => new Date(ms).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });

  const tick = async (now = Date.now()): Promise<void> => {
    if (!current || running) return;
    running = true;
    try {
      // Lücke zwischen zwei Prüfungen (Ruhezustand): die Zeit davor zählt nicht als Ausfall
      if (lastTick && now - lastTick > intervalMs * 3) failingSince = null;
      lastTick = now;
      if (await serverUp()) {
        failingSince = null;
        if (current?.reported_since && (await send(`🟢 DevDeck-Server ist wieder erreichbar\n${config.serverUrl}\nAusfall seit ${clock(current.reported_since)}`)) && current) {
          current.reported_since = null;
          save();
        }
        return;
      }
      failingSince ??= now;
      if (!current || current.reported_since || now - failingSince < current.minutes * 60_000) return;
      const since = new Date(failingSince).toISOString();
      if ((await send(`🔴 DevDeck-Server antwortet nicht\n${config.serverUrl}\nseit ${clock(failingSince)}. Solange er aus ist, kommen keine anderen Alarme.`)) && current) {
        current.reported_since = since;
        save();
      }
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();

  return {
    revision: () => current?.revision ?? null,
    update(answer) {
      if (answer === undefined) return; // älterer Server oder vorübergehendes Problem: nichts ändern
      if (answer === null) {
        if (!current) return;
        current = null;
        save();
        log.info('Server-Wächter ausgeschaltet');
        return;
      }
      const next = parseConfig(answer);
      if (!next) return; // nur Bestätigung des aktuellen Stands
      current = { ...next, reported_since: current?.reported_since ?? null };
      save();
      log.info(`Server-Wächter eingeschaltet (Meldung nach ${next.minutes} Minuten ohne Antwort)`);
    },
    tick,
    stop: () => clearInterval(timer),
  };
}
