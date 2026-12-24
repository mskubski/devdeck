import nodemailer from 'nodemailer';
import { AppError } from '@devdeck/shared';
import type { AppContext } from '../../context.js';

/** Zustellwege der Alarme. Zugangsdaten (Bot-Token, SMTP-Passwort) liegen verschlüsselt im Vault und verlassen den Server nur zum jeweiligen Dienst. */

export type AlertSeverity = 'error' | 'warn';

export interface TelegramConfig {
  chat_id: string;
}

export interface EmailConfig {
  host: string;
  port: number;
  /** ssl = TLS ab Verbindungsaufbau (465), starttls = TLS erzwungen (587), none = Klartext */
  security: 'ssl' | 'starttls' | 'none';
  user: string | null;
  from: string;
  to: string;
}

export interface ChannelRow {
  id: string;
  name: string;
  type: 'telegram' | 'email';
  enabled: number;
  min_severity: AlertSeverity;
  config_json: string;
  secret_ref: string | null;
  last_sent_at: string | null;
  last_error: string | null;
  last_error_at: string | null;
  created_at: string;
  updated_at: string;
}

export const channelAad = (id: string): string => `alert-channel:${id}`;
export const TELEGRAM_TOKEN = /^\d{5,20}:[A-Za-z0-9_-]{20,100}$/;
const CHAT_ID = /^(-?\d{1,20}|@[A-Za-z0-9_]{4,64})$/;
const EMAIL = /^[^\s@<>,;"']+@[^\s@<>,;"']+$/;

const text = (v: unknown, label: string, max = 300): string => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) throw new AppError('VALIDATION', `${label} fehlt`);
  if (s.length > max || /[\r\n\0]/.test(s)) throw new AppError('VALIDATION', `${label} ist ungültig`);
  return s;
};

export function validateConfig(type: ChannelRow['type'], raw: unknown): TelegramConfig | EmailConfig {
  const c = (raw ?? {}) as Record<string, unknown>;
  if (type === 'telegram') {
    const chat = text(typeof c.chat_id === 'number' ? String(c.chat_id) : c.chat_id, 'Chat-ID', 80);
    if (!CHAT_ID.test(chat)) throw new AppError('VALIDATION', 'Die Chat-ID ist eine Zahl (Gruppen beginnen mit „-“) oder ein @Kanalname');
    return { chat_id: chat };
  }
  const host = text(c.host, 'SMTP-Server', 253);
  if (!/^[A-Za-z0-9.:[\]-]+$/.test(host)) throw new AppError('VALIDATION', 'SMTP-Server ist ungültig (nur der Hostname, ohne https://)');
  const port = Number(c.port);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new AppError('VALIDATION', 'Port muss zwischen 1 und 65535 liegen');
  if (c.security !== 'ssl' && c.security !== 'starttls' && c.security !== 'none') throw new AppError('VALIDATION', 'Verschlüsselung ist ungültig');
  const from = text(c.from, 'Absender');
  const recipients = text(c.to, 'Empfänger', 1000).split(/[,;]/).map((x) => x.trim()).filter(Boolean);
  if (!EMAIL.test(from)) throw new AppError('VALIDATION', 'Der Absender ist keine gültige E-Mail-Adresse');
  if (!recipients.length || recipients.length > 20 || !recipients.every((r) => EMAIL.test(r))) throw new AppError('VALIDATION', 'Empfänger: eine oder mehrere E-Mail-Adressen, mit Komma getrennt');
  const user = typeof c.user === 'string' && c.user.trim() ? text(c.user, 'Benutzername') : null;
  return { host, port, security: c.security, user, from, to: recipients.join(', ') };
}

/** Aufruf der Telegram-Bot-API. Fehlertexte enthalten nie den Token (er steht in der URL). */
async function telegram(ctx: AppContext, token: string, method: string, body: Record<string, unknown>): Promise<unknown> {
  if (!TELEGRAM_TOKEN.test(token)) throw new AppError('VALIDATION', 'Der Bot-Token hat nicht das Format von Telegram (123456789:AA…)');
  let res: Response;
  try {
    res = await (ctx.fetch ?? fetch)(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
      redirect: 'error',
    });
  } catch {
    throw new AppError('INTERNAL', 'Telegram ist nicht erreichbar (Internetverbindung des Servers prüfen)');
  }
  const answer = (await res.json().catch(() => null)) as { ok?: boolean; description?: string; result?: unknown } | null;
  if (res.ok && answer?.ok) return answer.result;
  const reason = String(answer?.description ?? `HTTP ${res.status}`).replaceAll(token, '…').slice(0, 200);
  const hint = res.status === 401 || res.status === 404 ? ' – Bot-Token prüfen' : /chat not found/i.test(reason) ? ' – Chat-ID prüfen und dem Bot zuerst eine Nachricht schreiben' : '';
  throw new AppError('VALIDATION', `Telegram lehnt ab: ${reason}${hint}`);
}

/** Chats, die dem Bot zuletzt geschrieben haben (erspart das Suchen der Chat-ID). */
export async function telegramChats(ctx: AppContext, token: string): Promise<Array<{ id: string; name: string }>> {
  const updates = (await telegram(ctx, token, 'getUpdates', { limit: 100, timeout: 0 })) as Array<Record<string, { chat?: Record<string, unknown> }>>;
  const chats = new Map<string, string>();
  for (const u of Array.isArray(updates) ? updates : []) {
    const chat = (u.message ?? u.channel_post ?? u.my_chat_member)?.chat;
    if (typeof chat?.id !== 'number') continue;
    const name = [chat.title, [chat.first_name, chat.last_name].filter(Boolean).join(' '), chat.username].find((x) => typeof x === 'string' && x) ?? 'Chat';
    chats.set(String(chat.id), String(name).slice(0, 100));
  }
  return [...chats].map(([id, name]) => ({ id, name }));
}

async function smtp(config: EmailConfig, password: string | null, mail: { subject: string; text: string }): Promise<void> {
  const transport = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.security === 'ssl',
    requireTLS: config.security === 'starttls',
    ignoreTLS: config.security === 'none',
    ...(config.user ? { auth: { user: config.user, pass: password ?? '' } } : {}),
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  try {
    await transport.sendMail({ from: config.from, to: config.to, subject: mail.subject, text: mail.text });
  } catch (err) {
    const e = err as { code?: string; response?: string; message?: string };
    const reason = e.code === 'EAUTH' ? 'Anmeldung abgelehnt – Benutzername und Passwort prüfen' : (e.response ?? e.message ?? 'unbekannter Fehler');
    throw new AppError('VALIDATION', `E-Mail-Versand fehlgeschlagen: ${(password ? reason.replaceAll(password, '…') : reason).slice(0, 250)}`);
  } finally {
    transport.close();
  }
}

export function channelSecret(ctx: AppContext, row: Pick<ChannelRow, 'secret_ref'>): string | null {
  if (!row.secret_ref) return null;
  if (!ctx.vault) throw new AppError('VAULT_ERROR', 'Vault ist nicht verfügbar');
  return ctx.vault.getString(row.secret_ref);
}

/** Nachricht über einen Kanal senden; wirft mit verständlicher Meldung. */
export async function sendToChannel(ctx: AppContext, row: ChannelRow, message: { subject: string; text: string }): Promise<void> {
  const secret = channelSecret(ctx, row);
  if (row.type === 'telegram') {
    const { chat_id } = JSON.parse(row.config_json) as TelegramConfig;
    const full = `${message.subject}\n\n${message.text}`;
    await telegram(ctx, secret ?? '', 'sendMessage', { chat_id, text: full.length > 4000 ? `${full.slice(0, 3990)}\n…` : full, disable_web_page_preview: true });
    return;
  }
  await (ctx.sendMail ?? smtp)(JSON.parse(row.config_json) as EmailConfig, secret, message);
}
