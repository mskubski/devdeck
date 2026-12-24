import { createHash } from 'node:crypto';
import { agentSupportsAction, type WatchdogConfig } from '@devdeck/shared';
import type { AppContext } from '../../context.js';
import type { Database } from '../../db/database.js';
import { getSetting } from '../settings.js';
import { channelSecret, type ChannelRow, type TelegramConfig } from './channels.js';

/**
 * Server-Wächter: Der Agent einer anderen Maschine prüft den DevDeck-Server und meldet einen Ausfall selbst per Telegram.
 * Die Zugangsdaten bekommt nur diese eine Maschine, über ihren angemeldeten Heartbeat (nie als Auftrag, der in der Datenbank stünde).
 */
export interface WatchdogSettings {
  machine_id: string;
  channel_id: string;
  minutes: number;
}

export function watchdogSettings(db: Database): WatchdogSettings | null {
  const raw = getSetting(db, 'alert_watchdog');
  return raw ? (JSON.parse(raw) as WatchdogSettings | null) : null;
}

function buildConfig(ctx: AppContext, s: WatchdogSettings): WatchdogConfig | null {
  const channel = ctx.db.get<ChannelRow>(`SELECT * FROM alert_channels WHERE id = ? AND type = 'telegram'`, s.channel_id);
  if (!channel) return null;
  const bot_token = channelSecret(ctx, channel);
  if (!bot_token) return null;
  const chat_id = (JSON.parse(channel.config_json) as TelegramConfig).chat_id;
  const revision = createHash('sha256').update(JSON.stringify([bot_token, chat_id, s.minutes])).digest('hex').slice(0, 24);
  return { revision, bot_token, chat_id, minutes: s.minutes };
}

/**
 * Wächter-Teil der Heartbeat-Antwort. Zugangsdaten gehen nur mit, wenn die Maschine sie noch nicht (oder veraltet) hat;
 * eine Maschine, die nicht mehr Wächter ist, bekommt `null` und löscht ihre Kopie.
 */
export function watchdogForHeartbeat(ctx: AppContext, machine: { id: string; agent_version: string | null }, reported: unknown): { watchdog?: WatchdogConfig | { revision: string } | null } {
  const has = typeof reported === 'string' && /^[0-9a-f]{24}$/.test(reported) ? reported : null;
  ctx.db.run('UPDATE machines SET watchdog_revision = ? WHERE id = ? AND watchdog_revision IS NOT ?', has, machine.id, has);
  if (!agentSupportsAction(machine.agent_version, 'watchdog')) return {};
  const s = watchdogSettings(ctx.db);
  if (s?.machine_id !== machine.id) return { watchdog: null };
  try {
    const config = buildConfig(ctx, s);
    if (!config) return { watchdog: null };
    return { watchdog: config.revision === has ? { revision: has } : config };
  } catch (err) {
    console.error('[DevDeck] Wächter-Konfiguration nicht lesbar:', err instanceof Error ? err.message : err);
    return {}; // Vault-Problem: bestehende Konfiguration der Maschine nicht anfassen
  }
}

/** Hat die gewählte Maschine die aktuelle Konfiguration übernommen? */
export function watchdogActive(ctx: AppContext): boolean {
  const s = watchdogSettings(ctx.db);
  if (!s) return false;
  const m = ctx.db.get<{ watchdog_revision: string | null; agent_status: string }>('SELECT watchdog_revision, agent_status FROM machines WHERE id = ?', s.machine_id);
  return m?.agent_status === 'online' && m.watchdog_revision !== null && m.watchdog_revision === buildConfig(ctx, s)?.revision;
}
