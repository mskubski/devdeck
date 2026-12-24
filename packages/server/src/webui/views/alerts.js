import { get, post, put, patch, del } from '../lib/api.js';
import { $, $$, esc, badge, toast, confirmModal, formModal, fmtDate, timeAgo, refreshLater } from '../lib/ui.js';
import { icon } from '../lib/icons.js';

const TYPE = { telegram: 'Telegram', email: 'E-Mail' };
const PORTS = { ssl: 465, starttls: 587, none: 25 };

const eventRow = (e) => `
  <tr>
    <td>${badge(e.severity === 'error' ? 'Fehler' : 'Warnung', e.severity === 'error' ? 'bad' : 'warn')}</td>
    <td><a class="link" href="${esc(e.href)}">${esc(e.title)}</a><br><span class="muted text-sm">${esc(e.detail)}</span></td>
    <td class="muted text-sm">${e.resolved_at ? `${fmtDate(e.first_seen_at)}<br>bis ${fmtDate(e.resolved_at)}` : `seit ${fmtDate(e.first_seen_at)}`}</td>
  </tr>`;

const eventTable = (list, empty) => (list.length
  ? `<div class="table-wrap"><table><thead><tr><th>Art</th><th>Problem</th><th>Zeitraum</th></tr></thead><tbody>${list.map(eventRow).join('')}</tbody></table></div>`
  : `<p class="muted text-sm">${empty}</p>`);

function channelRow(c) {
  const target = c.type === 'telegram' ? `Chat ${c.config.chat_id}` : c.config.to;
  return `
    <tr>
      <td>${esc(c.name)}<br><span class="muted text-sm">${TYPE[c.type]} · ${esc(target)}</span></td>
      <td class="text-sm">${c.min_severity === 'error' ? 'nur Fehler' : 'Fehler und Warnungen'}</td>
      <td class="text-sm">${c.last_error ? `${badge('Fehler', 'bad')}<br><span class="muted">${esc(c.last_error)}</span>` : c.last_sent_at ? `${badge('ok', 'ok')} <span class="muted">zuletzt ${timeAgo(c.last_sent_at)}</span>` : '<span class="muted">noch nichts gesendet</span>'}</td>
      <td class="actions">
        <label class="toggle" title="Kanal ein- oder ausschalten"><input type="checkbox" role="switch" data-enable="${c.id}" ${c.enabled ? 'checked' : ''} aria-label="${esc(c.name)} aktiv"><span class="track"></span></label>
        <button class="btn ghost sm" type="button" data-test="${c.id}">${icon('play', { size: 16 })}<span>Testen</span></button>
        <button class="btn ghost sm" type="button" data-edit="${c.id}" title="Bearbeiten" aria-label="${esc(c.name)} bearbeiten">${icon('edit', { size: 16 })}</button>
        <button class="btn ghost sm" type="button" data-delete="${c.id}" title="Löschen" aria-label="${esc(c.name)} löschen">${icon('trash', { size: 16 })}</button>
      </td>
    </tr>`;
}

const severitySelect = (value) => `
  <label>Melden
    <select name="min_severity">
      <option value="warn" ${value !== 'error' ? 'selected' : ''}>Fehler und Warnungen</option>
      <option value="error" ${value === 'error' ? 'selected' : ''}>nur Fehler</option>
    </select>
  </label>`;

async function channelDialog(type, channel, done) {
  const c = channel?.config ?? {};
  const secretHint = channel?.has_credential ? 'leer lassen = unverändert' : '';
  const body = type === 'telegram'
    ? `
      <p class="muted text-sm">Einmalig: In Telegram <span class="mono">@BotFather</span> öffnen, <span class="mono">/newbot</span> senden und den Token hier einfügen. Danach deinem neuen Bot eine Nachricht schreiben und „Chat finden“ drücken.</p>
      <label>Name <input name="name" required maxlength="100" value="${esc(channel?.name ?? 'Telegram')}" /></label>
      <label>Bot-Token <input name="credential" type="password" autocomplete="new-password" placeholder="${secretHint}" ${channel ? '' : 'required'} /></label>
      <label>Chat-ID <input name="chat_id" required value="${esc(c.chat_id ?? '')}" /></label>
      <div><button class="btn ghost sm" type="button" id="find-chat">${icon('refresh', { size: 16 })}<span>Chat finden</span></button></div>
      <div id="chat-list" class="row"></div>`
    : `
      <label>Name <input name="name" required maxlength="100" value="${esc(channel?.name ?? 'E-Mail')}" /></label>
      <label>SMTP-Server <input name="host" required value="${esc(c.host ?? '')}" placeholder="smtp.example.de" /></label>
      <label>Verschlüsselung
        <select name="security">
          <option value="starttls" ${c.security === 'starttls' || !c.security ? 'selected' : ''}>STARTTLS (meist Port 587)</option>
          <option value="ssl" ${c.security === 'ssl' ? 'selected' : ''}>SSL/TLS (meist Port 465)</option>
          <option value="none" ${c.security === 'none' ? 'selected' : ''}>keine – Passwort geht im Klartext</option>
        </select>
      </label>
      <label>Port <input name="port" type="number" required min="1" max="65535" value="${esc(c.port ?? 587)}" /></label>
      <label>Benutzername <input name="user" autocomplete="off" value="${esc(c.user ?? '')}" /></label>
      <label>Passwort <input name="credential" type="password" autocomplete="new-password" placeholder="${secretHint}" /></label>
      <label>Absender <input name="from" type="email" required value="${esc(c.from ?? '')}" /></label>
      <label>Empfänger (mehrere mit Komma) <input name="to" required value="${esc(c.to ?? '')}" /></label>`;
  const opened = formModal({
    title: channel ? `${TYPE[type]}-Kanal bearbeiten` : `${TYPE[type]}-Kanal hinzufügen`,
    bodyHtml: body + severitySelect(channel?.min_severity),
    onSubmit: async ({ data }) => {
      const config = type === 'telegram'
        ? { chat_id: data.chat_id }
        : { host: data.host, port: Number(data.port), security: data.security, user: data.user, from: data.from, to: data.to };
      const payload = { type, name: data.name, min_severity: data.min_severity, config, ...(data.credential ? { credential: data.credential } : {}) };
      if (channel) await patch(`/api/alerts/channels/${channel.id}`, payload);
      else await post('/api/alerts/channels', payload);
      toast(channel ? 'Kanal gespeichert' : 'Kanal angelegt – am besten gleich testen', 'success');
      done();
    },
  });
  const form = $('#modal-form');
  form.elements.security?.addEventListener('change', (e) => { form.elements.port.value = PORTS[e.target.value]; });
  $('#find-chat')?.addEventListener('click', async (e) => {
    const box = $('#chat-list');
    e.currentTarget.disabled = true;
    try {
      const chats = await post('/api/alerts/telegram-chats', { credential: form.elements.credential.value, channel_id: channel?.id });
      box.innerHTML = chats.length
        ? chats.map((x) => `<button class="btn ghost sm" type="button" data-chat="${esc(x.id)}">${esc(x.name)}</button>`).join('')
        : '<span class="muted text-sm">Kein Chat gefunden. Schreibe deinem Bot in Telegram zuerst eine Nachricht und versuche es erneut.</span>';
      for (const b of $$('[data-chat]', box)) b.addEventListener('click', () => { form.elements.chat_id.value = b.dataset.chat; });
    } catch (err) {
      box.innerHTML = `<span class="error">${esc(err.message)}</span>`;
    } finally {
      const btn = $('#find-chat');
      if (btn) btn.disabled = false;
    }
  });
  await opened;
}

function watchdogHtml(d) {
  const telegram = d.channels.filter((c) => c.type === 'telegram');
  const w = d.watchdog;
  const machines = d.machines.filter((m) => !m.is_server || m.id === w?.machine_id);
  const status = !w ? badge('aus') : w.active ? badge('aktiv', 'ok') : badge('wartet auf die Maschine', 'warn');
  return `
    <div class="card" style="margin-top:var(--space-5)">
      <div class="card-head"><h2>Server-Wächter</h2>${status}</div>
      <p class="muted text-sm">Fällt der DevDeck-Server selbst aus, kann er dich nicht mehr warnen. Der Agent einer anderen Maschine prüft ihn deshalb jede Minute und schreibt dir direkt per Telegram.
        Wähle eine Maschine, die immer läuft und im selben Netz bleibt. Der Bot-Token wird dort lokal gespeichert.</p>
      ${!telegram.length ? '<p class="text-sm">Lege zuerst einen Telegram-Kanal an.</p>' : !machines.length ? '<p class="text-sm">Es gibt noch keine zweite Maschine mit DevDeck-Agent.</p>' : `
      <form id="wd-form" class="row" style="gap:var(--space-4);align-items:flex-end">
        <label class="toggle"><input type="checkbox" role="switch" name="enabled" ${w ? 'checked' : ''}><span class="track"></span>eingeschaltet</label>
        <label>Maschine <select name="machine_id">${machines.map((m) => `<option value="${esc(m.id)}" ${m.id === w?.machine_id ? 'selected' : ''} ${m.can_watch ? '' : 'disabled'}>${esc(m.name)}${m.can_watch ? '' : ' (Agent zu alt)'}${m.is_server ? ' (ist der Server!)' : ''}</option>`).join('')}</select></label>
        <label>Kanal <select name="channel_id">${telegram.map((c) => `<option value="${esc(c.id)}" ${c.id === w?.channel_id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
        <label>Melden nach Minuten <input name="minutes" type="number" min="3" max="120" value="${w?.minutes ?? 5}" /></label>
        <button class="btn" type="submit">Speichern</button>
      </form>`}
    </div>`;
}

export async function renderAlerts(el) {
  const d = await get('/api/alerts');
  const reload = () => renderAlerts(el);
  el.innerHTML = `
    <div class="page-head">
      <div>
        <h1>Alarme</h1>
        <p class="lede">DevDeck meldet sich per Telegram oder E-Mail, wenn etwas ausfällt, und gibt Entwarnung, wenn es wieder läuft. Weiter bestehende Fehler werden einmal am Tag wiederholt.</p>
      </div>
      <div class="page-actions">
        <button class="btn" type="button" data-add="telegram">${icon('plus')}Telegram</button>
        <button class="btn" type="button" data-add="email">${icon('plus')}E-Mail</button>
      </div>
    </div>
    <div class="card">
      <h2>Kanäle</h2>
      ${d.channels.length
        ? `<div class="table-wrap"><table><thead><tr><th>Kanal</th><th>Meldet</th><th>Zustellung</th><th></th></tr></thead><tbody>${d.channels.map(channelRow).join('')}</tbody></table></div>`
        : '<p class="muted text-sm">Noch kein Kanal eingerichtet – Probleme sind bisher nur im Dashboard sichtbar.</p>'}
      <form id="url-form" class="row" style="gap:var(--space-3);align-items:flex-end;margin-top:var(--space-4)">
        <label>Adresse für Links in den Nachrichten <input name="base_url" required value="${esc(d.base_url ?? location.origin)}" style="min-width:280px" /></label>
        <button class="btn ghost" type="submit">${d.base_url ? 'Speichern' : 'Links einschalten'}</button>
      </form>
    </div>
    <div class="card" style="margin-top:var(--space-5)">
      <h2>Offene Alarme</h2>
      ${eventTable(d.active, 'Alles in Ordnung.')}
    </div>
    ${watchdogHtml(d)}
    <div class="card" style="margin-top:var(--space-5)">
      <h2>Maschine offline melden</h2>
      <p class="muted text-sm">Für Server einschalten, für Laptops und PCs, die abends aus sind, besser nicht. Gemeldet wird nach fünf Minuten ohne Kontakt.</p>
      <div class="row" style="gap:var(--space-4)">
        ${d.machines.map((m) => `<label class="toggle"><input type="checkbox" role="switch" data-offline="${esc(m.id)}" ${m.alert_offline ? 'checked' : ''}><span class="track"></span>${esc(m.name)}</label>`).join('') || '<span class="muted text-sm">Keine Maschinen.</span>'}
      </div>
    </div>
    <div class="card" style="margin-top:var(--space-5)">
      <h2>Verlauf</h2>
      ${eventTable(d.history, 'Noch keine erledigten Alarme.')}
    </div>`;

  const channel = (id) => d.channels.find((c) => c.id === id);
  for (const b of $$('[data-add]', el)) b.addEventListener('click', () => channelDialog(b.dataset.add, null, reload));
  for (const b of $$('[data-edit]', el)) b.addEventListener('click', () => channelDialog(channel(b.dataset.edit).type, channel(b.dataset.edit), reload));
  for (const b of $$('[data-test]', el)) {
    b.addEventListener('click', async () => {
      b.disabled = true;
      try {
        await post(`/api/alerts/channels/${b.dataset.test}/test`);
        toast('Testnachricht gesendet', 'success');
      } catch (err) { toast(err.message, 'error'); }
      reload();
    });
  }
  for (const b of $$('[data-delete]', el)) {
    b.addEventListener('click', async () => {
      const ok = await confirmModal({ title: 'Kanal löschen', message: `„${channel(b.dataset.delete).name}“ löschen? Darüber kommen dann keine Alarme mehr.`, confirmLabel: 'Löschen' });
      if (!ok) return;
      try {
        await del(`/api/alerts/channels/${b.dataset.delete}`, { confirm: true });
        reload();
      } catch (err) { toast(err.message, 'error'); }
    });
  }
  const bindSwitch = (attr, send) => {
    for (const box of $$(`[data-${attr}]`, el)) {
      box.addEventListener('change', async () => {
        try {
          await send(box.dataset[attr], box.checked);
          toast('Gespeichert', 'success');
        } catch (err) {
          box.checked = !box.checked;
          toast(err.message, 'error');
        }
      });
    }
  };
  bindSwitch('enable', (id, on) => patch(`/api/alerts/channels/${id}`, { enabled: on }));
  bindSwitch('offline', (id, on) => patch(`/api/alerts/machines/${id}`, { alert_offline: on }));

  $('#url-form', el).addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await put('/api/alerts/settings', { base_url: new FormData(e.target).get('base_url') });
      toast('Gespeichert', 'success');
      reload();
    } catch (err) { toast(err.message, 'error'); }
  });
  $('#wd-form', el)?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      await put('/api/alerts/watchdog', { enabled: f.get('enabled') !== null, machine_id: f.get('machine_id'), channel_id: f.get('channel_id'), minutes: Number(f.get('minutes')) });
      toast('Gespeichert – die Maschine übernimmt es innerhalb einer Minute', 'success');
      reload();
    } catch (err) { toast(err.message, 'error'); }
  });
  if (d.watchdog && !d.watchdog.active && !el.contains(document.activeElement)) refreshLater(el, reload, 20_000);
}
