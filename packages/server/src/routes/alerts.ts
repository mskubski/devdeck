import { randomUUID } from 'node:crypto';
import os from 'node:os';
import { Router, type Request } from 'express';
import { AppError, agentSupportsAction } from '@devdeck/shared';
import type { AppContext } from '../context.js';
import { requireSystemRole, requireUser } from '../auth/middleware.js';
import { asyncHandler, clientIp, optionalString, param, requireConfirmation, requireString } from '../http.js';
import { audit } from '../services/audit.js';
import { getSetting, setSetting } from '../services/settings.js';
import { TELEGRAM_TOKEN, channelAad, channelSecret, sendToChannel, telegramChats, validateConfig, type ChannelRow } from '../services/alerts/channels.js';
import type { EventRow } from '../services/alerts/engine.js';
import { offlineAlertEnabled } from '../services/alerts/problems.js';
import { watchdogActive, watchdogSettings } from '../services/alerts/watchdog.js';

/** Alarme (nur Admin): Kanäle, offene Alarme, Verlauf, Server-Wächter. Zugangsdaten werden nie zurückgegeben. */
export function alertRoutes(ctx: AppContext): Router {
  const { db } = ctx;
  const router = Router();
  router.use(requireUser(db), requireSystemRole('admin'));

  const load = (req: Request): ChannelRow => {
    const row = db.get<ChannelRow>('SELECT * FROM alert_channels WHERE id = ?', param(req, 'id')!);
    if (!row) throw new AppError('NOT_FOUND', 'Kanal nicht gefunden');
    return row;
  };
  const dto = (c: ChannelRow) => ({
    id: c.id, name: c.name, type: c.type, enabled: c.enabled === 1, min_severity: c.min_severity, config: JSON.parse(c.config_json) as unknown,
    has_credential: c.secret_ref !== null, last_sent_at: c.last_sent_at, last_error: c.last_error, last_error_at: c.last_error_at,
  });
  const record = (req: Request, action: string, id: string | null, detail: Record<string, unknown>): void => {
    audit(db, {
      actor_type: 'user', actor_id: req.user!.id, actor_label: req.user!.email, action, target_type: 'alert_channel', target_id: id,
      result: 'success', detail, ip: clientIp(req),
    });
  };
  const credential = (req: Request, type: ChannelRow['type']): string | null => {
    const value = optionalString(req.body, 'credential', 500)?.trim() || null;
    if (value && type === 'telegram' && !TELEGRAM_TOKEN.test(value)) throw new AppError('VALIDATION', 'Der Bot-Token hat nicht das Format von Telegram (123456789:AA…)');
    return value;
  };
  const severity = (v: unknown): 'error' | 'warn' => {
    if (v !== 'error' && v !== 'warn') throw new AppError('VALIDATION', 'min_severity muss „error“ oder „warn“ sein');
    return v;
  };
  const vault = () => {
    if (!ctx.vault) throw new AppError('VAULT_ERROR', 'Vault ist nicht verfügbar');
    return ctx.vault;
  };

  router.get('/', (_req, res) => {
    const s = watchdogSettings(db);
    const machines = db.all<{ id: string; name: string; platform: string; agent_status: string; agent_version: string | null; alert_offline: number | null; hostname: string | null }>(
      `SELECT id, name, platform, agent_status, agent_version, alert_offline, json_extract(inventory_json, '$.hostname') AS hostname FROM machines WHERE revoked_at IS NULL ORDER BY name`,
    );
    res.json({
      data: {
        channels: db.all<ChannelRow>('SELECT * FROM alert_channels ORDER BY created_at').map(dto),
        active: db.all<EventRow>(`SELECT * FROM alert_events WHERE resolved_at IS NULL ORDER BY severity = 'error' DESC, first_seen_at DESC`),
        history: db.all<EventRow>('SELECT * FROM alert_events WHERE resolved_at IS NOT NULL ORDER BY resolved_at DESC LIMIT 50'),
        base_url: getSetting(db, 'alert_base_url'),
        watchdog: s ? { ...s, active: watchdogActive(ctx) } : null,
        machines: machines.map((m) => ({
          id: m.id, name: m.name, platform: m.platform, online: m.agent_status === 'online',
          alert_offline: offlineAlertEnabled(m),
          can_watch: agentSupportsAction(m.agent_version, 'watchdog'),
          is_server: m.hostname !== null && m.hostname.toLowerCase() === os.hostname().toLowerCase(),
        })),
      },
    });
  });

  router.post(
    '/channels',
    asyncHandler(async (req, res) => {
      const type = requireString(req.body, 'type');
      if (type !== 'telegram' && type !== 'email') throw new AppError('VALIDATION', 'Unbekannter Kanaltyp');
      const name = requireString(req.body, 'name').trim().slice(0, 100);
      const config = validateConfig(type, req.body.config);
      const secret = credential(req, type);
      if (type === 'telegram' && !secret) throw new AppError('VALIDATION', 'Bot-Token fehlt');
      const min = severity(req.body.min_severity ?? 'warn');
      const id = randomUUID();
      const now = new Date().toISOString();
      const ref = secret ? vault().put(secret, channelAad(id)) : null;
      db.run(
        `INSERT INTO alert_channels (id, name, type, enabled, min_severity, config_json, secret_ref, created_by, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`,
        id, name, type, min, JSON.stringify(config), ref, req.user!.id, now, now,
      );
      record(req, 'alert.channel.create', id, { name, type });
      res.status(201).json({ data: dto(db.get<ChannelRow>('SELECT * FROM alert_channels WHERE id = ?', id)!) });
    }),
  );

  router.patch(
    '/channels/:id',
    asyncHandler(async (req, res) => {
      const row = load(req);
      const name = optionalString(req.body, 'name', 100)?.trim() || row.name;
      const config = req.body?.config === undefined ? row.config_json : JSON.stringify(validateConfig(row.type, req.body.config));
      const min = req.body?.min_severity === undefined ? row.min_severity : severity(req.body.min_severity);
      const enabled = typeof req.body?.enabled === 'boolean' ? req.body.enabled : row.enabled === 1;
      const secret = credential(req, row.type);
      // Gespeichertes SMTP-Passwort nie an einen anderen Server schicken: Bei geändertem Ziel muss es neu eingegeben werden
      if (row.type === 'email' && row.secret_ref && !secret) {
        const [a, b] = [JSON.parse(row.config_json), JSON.parse(config)] as Array<Record<string, unknown>>;
        if (a!.host !== b!.host || a!.port !== b!.port || a!.security !== b!.security || a!.user !== b!.user) {
          throw new AppError('VALIDATION', 'Server oder Benutzername geändert – bitte das Passwort neu eingeben');
        }
      }
      const ref = secret ? vault().put(secret, channelAad(row.id)) : row.secret_ref;
      db.run(
        `UPDATE alert_channels SET name = ?, config_json = ?, min_severity = ?, enabled = ?, secret_ref = ?, last_error = NULL, last_error_at = NULL, updated_at = ? WHERE id = ?`,
        name, config, min, enabled ? 1 : 0, ref, new Date().toISOString(), row.id,
      );
      if (secret && row.secret_ref && vault().has(row.secret_ref)) vault().delete(row.secret_ref);
      record(req, 'alert.channel.update', row.id, { name, enabled, min_severity: min, credential_changed: Boolean(secret) });
      res.json({ data: dto(db.get<ChannelRow>('SELECT * FROM alert_channels WHERE id = ?', row.id)!) });
    }),
  );

  router.delete(
    '/channels/:id',
    asyncHandler(async (req, res) => {
      const row = load(req);
      requireConfirmation(req.body);
      if (watchdogSettings(db)?.channel_id === row.id) throw new AppError('CONFLICT', 'Dieser Kanal wird vom Server-Wächter benutzt – zuerst den Wächter ausschalten oder umstellen');
      db.run('DELETE FROM alert_channels WHERE id = ?', row.id);
      if (row.secret_ref && ctx.vault?.has(row.secret_ref)) ctx.vault.delete(row.secret_ref);
      record(req, 'alert.channel.delete', row.id, { name: row.name });
      res.json({ data: { ok: true } });
    }),
  );

  router.post(
    '/channels/:id/test',
    asyncHandler(async (req, res) => {
      const row = load(req);
      const now = new Date().toISOString();
      try {
        await sendToChannel(ctx, row, { subject: '✅ DevDeck: Testnachricht', text: `Der Kanal „${row.name}“ funktioniert. Alarme kommen ab jetzt hier an.` });
      } catch (err) {
        db.run('UPDATE alert_channels SET last_error = ?, last_error_at = ? WHERE id = ?', (err instanceof Error ? err.message : String(err)).slice(0, 300), now, row.id);
        throw err;
      }
      db.run('UPDATE alert_channels SET last_sent_at = ?, last_error = NULL, last_error_at = NULL WHERE id = ?', now, row.id);
      record(req, 'alert.channel.test', row.id, { name: row.name });
      res.json({ data: { ok: true } });
    }),
  );

  // Chats auflisten, die dem Bot geschrieben haben: mit einem neuen Token oder dem gespeicherten eines Kanals
  router.post(
    '/telegram-chats',
    asyncHandler(async (req, res) => {
      const typed = credential(req, 'telegram');
      const channelId = optionalString(req.body, 'channel_id', 60);
      const row = channelId ? db.get<ChannelRow>(`SELECT * FROM alert_channels WHERE id = ? AND type = 'telegram'`, channelId) : undefined;
      const token = typed ?? (row ? channelSecret(ctx, row) : null);
      if (!token) throw new AppError('VALIDATION', 'Bitte zuerst den Bot-Token eingeben');
      res.json({ data: await telegramChats(ctx, token) });
    }),
  );

  router.put(
    '/settings',
    asyncHandler(async (req, res) => {
      const raw = requireString(req.body, 'base_url').trim();
      let url: URL;
      try {
        url = new URL(raw);
      } catch {
        throw new AppError('VALIDATION', 'Adresse ist ungültig (Beispiel: http://192.168.1.10:8080)');
      }
      if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new AppError('VALIDATION', 'Adresse muss mit http:// oder https:// beginnen und darf keine Zugangsdaten enthalten');
      setSetting(db, 'alert_base_url', url.origin);
      record(req, 'alert.settings.update', null, { base_url: url.origin });
      res.json({ data: { base_url: url.origin } });
    }),
  );

  router.put(
    '/watchdog',
    asyncHandler(async (req, res) => {
      if (req.body?.enabled !== true) {
        setSetting(db, 'alert_watchdog', 'null');
        record(req, 'alert.watchdog.update', null, { enabled: false });
        res.json({ data: null });
        return;
      }
      const machineId = requireString(req.body, 'machine_id');
      const channelId = requireString(req.body, 'channel_id');
      const minutes = Number(req.body.minutes ?? 5);
      if (!Number.isInteger(minutes) || minutes < 3 || minutes > 120) throw new AppError('VALIDATION', 'Die Wartezeit muss zwischen 3 und 120 Minuten liegen');
      const machine = db.get<{ name: string; agent_version: string | null }>('SELECT name, agent_version FROM machines WHERE id = ? AND revoked_at IS NULL', machineId);
      if (!machine) throw new AppError('NOT_FOUND', 'Maschine nicht gefunden');
      if (!agentSupportsAction(machine.agent_version, 'watchdog')) throw new AppError('VALIDATION', `Der Agent auf „${machine.name}“ ist zu alt – bitte zuerst aktualisieren`);
      if (!db.get(`SELECT 1 FROM alert_channels WHERE id = ? AND type = 'telegram'`, channelId)) throw new AppError('VALIDATION', 'Der Wächter braucht einen Telegram-Kanal');
      const s = { machine_id: machineId, channel_id: channelId, minutes };
      setSetting(db, 'alert_watchdog', JSON.stringify(s));
      record(req, 'alert.watchdog.update', null, { enabled: true, machine: machine.name, minutes });
      res.json({ data: { ...s, active: watchdogActive(ctx) } });
    }),
  );

  router.patch(
    '/machines/:id',
    asyncHandler(async (req, res) => {
      if (typeof req.body?.alert_offline !== 'boolean') throw new AppError('VALIDATION', 'alert_offline muss true oder false sein');
      const r = db.run('UPDATE machines SET alert_offline = ? WHERE id = ? AND revoked_at IS NULL', req.body.alert_offline ? 1 : 0, param(req, 'id')!);
      if (!r.changes) throw new AppError('NOT_FOUND', 'Maschine nicht gefunden');
      record(req, 'alert.machine.update', null, { machine_id: param(req, 'id'), alert_offline: req.body.alert_offline });
      res.json({ data: { ok: true } });
    }),
  );

  return router;
}
