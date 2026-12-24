import { randomUUID } from 'node:crypto';
import type { AppContext } from '../../context.js';
import { getSetting } from '../settings.js';
import { sendToChannel, type AlertSeverity, type ChannelRow } from './channels.js';
import { collectProblems, type ProblemState } from './problems.js';

export interface EventRow {
  id: string;
  key: string;
  severity: AlertSeverity;
  title: string;
  detail: string;
  href: string;
  first_seen_at: string;
  last_seen_at: string;
  resolved_at: string | null;
}

/** Kurze Aussetzer nicht melden bzw. nicht sofort entwarnen. */
const SETTLE_MS = 2 * 60_000;
/** Nach einem Zustellfehler Pause bis zum nächsten Versuch. */
const RETRY_MS = 5 * 60_000;
/** Fehler, die weiter bestehen, einmal täglich wiederholen. */
const REMIND_MS = 24 * 3_600_000;
const KEEP_DAYS = 90;

const RANK: Record<AlertSeverity, number> = { warn: 0, error: 1 };

/** Ereignisse mit dem aktuellen Zustand abgleichen: neue anlegen, bestehende auffrischen, verschwundene nach kurzer Frist schließen. */
export function updateEvents(ctx: AppContext, state: ProblemState, now: Date): void {
  const { db } = ctx;
  const iso = now.toISOString();
  db.transaction(() => {
    const active = new Map(db.all<EventRow>('SELECT * FROM alert_events WHERE resolved_at IS NULL').map((e) => [e.key, e]));
    for (const p of state.problems) {
      const text = [p.title.slice(0, 300), p.detail.slice(0, 600), p.href.slice(0, 300)];
      const e = active.get(p.key);
      if (e) db.run('UPDATE alert_events SET severity = ?, title = ?, detail = ?, href = ?, last_seen_at = ? WHERE id = ?', p.severity, ...text, iso, e.id);
      else db.run('INSERT INTO alert_events (id, key, severity, title, detail, href, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', randomUUID(), p.key, p.severity, ...text, iso, iso);
      active.delete(p.key);
    }
    for (const e of active.values()) {
      if (state.undecided.has(e.key)) db.run('UPDATE alert_events SET last_seen_at = ? WHERE id = ?', iso, e.id);
      else if (now.getTime() - Date.parse(e.last_seen_at) >= SETTLE_MS) db.run('UPDATE alert_events SET resolved_at = ? WHERE id = ?', iso, e.id);
    }
    db.run('DELETE FROM alert_events WHERE resolved_at < ?', new Date(now.getTime() - KEEP_DAYS * 86_400_000).toISOString());
  });
}

interface Pending {
  problems: Array<EventRow & { again: boolean }>;
  resolved: EventRow[];
}

/** Was dieser Kanal noch nicht weiß. */
export function pendingFor(ctx: AppContext, channel: Pick<ChannelRow, 'id' | 'min_severity'>, now: Date): Pending {
  const rows = ctx.db.all<EventRow & { sent_severity: AlertSeverity | null; sent_at: string | null; resolved_sent_at: string | null }>(
    `SELECT e.*, d.severity AS sent_severity, d.sent_at, d.resolved_sent_at FROM alert_events e
     LEFT JOIN alert_deliveries d ON d.event_id = e.id AND d.channel_id = ?
     WHERE e.resolved_at IS NULL OR (e.resolved_at > ? AND d.event_id IS NOT NULL AND d.resolved_sent_at IS NULL)
     ORDER BY e.first_seen_at`,
    channel.id, new Date(now.getTime() - 86_400_000).toISOString(),
  );
  const out: Pending = { problems: [], resolved: [] };
  for (const e of rows) {
    if (e.resolved_at) {
      out.resolved.push(e);
      continue;
    }
    if (RANK[e.severity] < RANK[channel.min_severity]) continue;
    if (!e.sent_severity) {
      if (now.getTime() - Date.parse(e.first_seen_at) >= SETTLE_MS) out.problems.push({ ...e, again: false });
    } else if (RANK[e.severity] > RANK[e.sent_severity]) {
      out.problems.push({ ...e, again: false });
    } else if (e.severity === 'error' && now.getTime() - Date.parse(e.sent_at!) >= REMIND_MS) {
      out.problems.push({ ...e, again: true });
    }
  }
  return out;
}

export function composeMessage(p: Pending, baseUrl: string | null): { subject: string; text: string } {
  const errors = p.problems.filter((e) => e.severity === 'error').length;
  const warnings = p.problems.length - errors;
  const only = p.problems.length + p.resolved.length === 1 ? (p.problems[0] ?? p.resolved[0])! : null;
  const parts = [
    errors ? `${errors} Fehler` : '',
    warnings ? `${warnings} ${warnings === 1 ? 'Warnung' : 'Warnungen'}` : '',
    p.resolved.length ? `${p.resolved.length} behoben` : '',
  ].filter(Boolean).join(', ');
  const symbol = errors ? '🔴' : warnings ? '🟡' : '🟢';
  const line = (e: EventRow, mark: string, suffix = ''): string =>
    `${mark} ${e.title}${suffix}${e.detail ? `\n${e.detail}` : ''}${baseUrl ? `\n${baseUrl}/${e.href}` : ''}`;
  const blocks = [
    ...[...p.problems].sort((a, b) => RANK[b.severity] - RANK[a.severity]).map((e) => line(e, e.severity === 'error' ? '🔴' : '🟡', e.again ? ' (besteht weiter)' : '')),
    ...p.resolved.map((e) => `🟢 Behoben: ${e.title}\nBeginn ${new Date(e.first_seen_at).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })}`),
  ];
  return {
    subject: `${symbol} DevDeck: ${only ? `${only.resolved_at ? 'Behoben: ' : ''}${only.title}` : parts}`.replace(/[\r\n]+/g, ' ').slice(0, 200),
    text: blocks.join('\n\n'),
  };
}

let inFlight = false;

/** Minütlicher Lauf: Zustand abgleichen und jedem aktiven Kanal gesammelt schicken, was er noch nicht kennt. */
export async function runAlertTick(ctx: AppContext, now = new Date()): Promise<number> {
  if (inFlight) return 0;
  inFlight = true;
  try {
    updateEvents(ctx, collectProblems(ctx, now), now);
    const base = getSetting(ctx.db, 'alert_base_url');
    let sent = 0;
    for (const channel of ctx.db.all<ChannelRow>('SELECT * FROM alert_channels WHERE enabled = 1')) {
      if (channel.last_error_at && now.getTime() - Date.parse(channel.last_error_at) < RETRY_MS) continue;
      const pending = pendingFor(ctx, channel, now);
      if (!pending.problems.length && !pending.resolved.length) continue;
      const iso = now.toISOString();
      try {
        await sendToChannel(ctx, channel, composeMessage(pending, base));
      } catch (err) {
        ctx.db.run('UPDATE alert_channels SET last_error = ?, last_error_at = ? WHERE id = ?', (err instanceof Error ? err.message : String(err)).slice(0, 300), iso, channel.id);
        continue;
      }
      ctx.db.transaction(() => {
        // Der Kanal kann während des Sendens gelöscht worden sein
        if (!ctx.db.get('SELECT 1 FROM alert_channels WHERE id = ?', channel.id)) return;
        for (const e of pending.problems) {
          ctx.db.run(
            `INSERT INTO alert_deliveries (channel_id, event_id, severity, sent_at) VALUES (?, ?, ?, ?)
             ON CONFLICT(channel_id, event_id) DO UPDATE SET severity = excluded.severity, sent_at = excluded.sent_at`,
            channel.id, e.id, e.severity, iso,
          );
        }
        for (const e of pending.resolved) ctx.db.run('UPDATE alert_deliveries SET resolved_sent_at = ? WHERE channel_id = ? AND event_id = ?', iso, channel.id, e.id);
        ctx.db.run('UPDATE alert_channels SET last_sent_at = ?, last_error = NULL, last_error_at = NULL WHERE id = ?', iso, channel.id);
      });
      sent += 1;
    }
    return sent;
  } finally {
    inFlight = false;
  }
}
