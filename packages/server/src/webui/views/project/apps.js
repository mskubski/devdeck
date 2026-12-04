import { get, post, patch, del } from '../../lib/api.js';
import { $, $$, esc, fmtDate, timeAgo, toast, formModal, confirmModal, setModalError, closeModal } from '../../lib/ui.js';
import { roleAtLeast } from '../../lib/roles.js';
import { icon } from '../../lib/icons.js';

/** Tab „Apps“: Android-/iOS-Apps des Projekts mit allen Versionen, Builds, Status und Ablageorten. */

export const PLATFORM_LABEL = { android: 'Android (Google Play)', ios: 'iOS (App Store)' };
export const STATUS_LABEL = {
  development: 'In Entwicklung', internal: 'Intern', beta: 'Beta / TestFlight', review: 'In Prüfung',
  rollout: 'Rollout', released: 'Veröffentlicht', rejected: 'Abgelehnt', removed: 'Entfernt',
};
export const STATUS_CLASS = { development: '', internal: '', beta: 'accent', review: 'warn', rollout: 'accent', released: 'ok', rejected: 'bad', removed: '' };
const CHANNEL_LABEL = { production: 'Produktion', beta: 'Beta', internal: 'Intern', alpha: 'Alpha', testflight: 'TestFlight', dev: 'Entwicklung' };

const isHttp = (u) => /^https?:\/\//i.test(u || '');
const link = (url, label) => (isHttp(url) ? `<a class="link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>` : esc(label));

export function statusBadge(r) {
  if (!r) return '<span class="muted">–</span>';
  const pct = r.rollout_percent != null && r.status === 'rollout' ? ` ${r.rollout_percent}%` : '';
  return `<span class="badge ${STATUS_CLASS[r.status] ?? ''}">${esc(STATUS_LABEL[r.status] ?? r.status)}${pct}</span>`;
}

function releaseRows(app, canEdit) {
  if (!app.releases.length) return '<tr><td colspan="7"><div class="empty-state">Noch keine Versionen erfasst.</div></td></tr>';
  return app.releases.map((r) => `
    <tr>
      <td><strong class="mono">${esc(r.version)}</strong>${r.build_number ? `<div class="muted text-sm">Build ${esc(r.build_number)}</div>` : ''}</td>
      <td><span class="badge">${esc(CHANNEL_LABEL[r.channel] ?? r.channel)}</span></td>
      <td>${statusBadge(r)}</td>
      <td class="text-sm">${r.build_location ? link(r.build_location, r.build_location.length > 48 ? `${r.build_location.slice(0, 46)}…` : r.build_location) : '<span class="muted">–</span>'}
        ${r.store_url ? `<div>${link(r.store_url, 'Store-Eintrag')}</div>` : ''}</td>
      <td class="text-sm">${r.changelog
        ? `<a class="link" href="#/projects/${esc(app.project_id)}?tab=changelog" title="${esc(r.changelog.summary)}">${esc(r.changelog.version || r.changelog.summary.slice(0, 40))}</a>`
        : '<span class="muted">–</span>'}</td>
      <td class="text-sm muted">${r.released_at ? esc(fmtDate(r.released_at)) : esc(timeAgo(r.created_at))}${r.source === 'store' ? '<div>aus dem Store</div>' : ''}
        ${r.notes ? `<div title="${esc(r.notes)}">${esc(r.notes.length > 60 ? `${r.notes.slice(0, 58)}…` : r.notes)}</div>` : ''}</td>
      <td class="actions">${canEdit ? `<button class="btn ghost sm icon-only" data-edit-release="${esc(r.id)}" data-app="${esc(app.id)}" title="Bearbeiten" aria-label="Bearbeiten">${icon('edit', { size: 14 })}</button>
        <button class="btn ghost sm icon-only" data-del-release="${esc(r.id)}" data-app="${esc(app.id)}" title="Löschen" aria-label="Löschen">${icon('trash', { size: 14 })}</button>` : ''}</td>
    </tr>`).join('');
}

function appCard(app, canEdit) {
  const s = app.store;
  const sync = s.configured
    ? `<span class="text-sm ${s.last_ok === false ? 'error' : 'muted'}">${s.last_sync_at ? `Store-Abruf ${esc(timeAgo(s.last_sync_at))}: ${esc(s.last_message || '')}` : 'Store-Zugang hinterlegt – noch nicht abgerufen'}</span>
       <span class="badge ${s.auto_sync ? 'ok' : ''}" title="${s.auto_sync ? 'Wird automatisch alle 6 Stunden abgeglichen' : 'Automatischer Abgleich ist aus'}">${s.auto_sync ? 'Automatisch (alle 6 Std.)' : 'Automatik aus'}</span>`
    : '<span class="text-sm muted">Nur manuell gepflegt (kein Store-Zugang hinterlegt)</span>';
  return `
    <div class="card app-card" data-app-card="${esc(app.id)}">
      <div class="card-head">
        <h2>${icon(app.platform === 'ios' ? 'laptop' : 'package', { size: 18 })} ${esc(app.name)} <span class="badge">${esc(PLATFORM_LABEL[app.platform] ?? app.platform)}</span></h2>
        <div class="page-actions">
          ${canEdit ? `
            ${s.configured ? `<button class="btn subtle sm" data-sync="${esc(app.id)}">${icon('refresh', { size: 14 })}Aus Store abrufen</button>` : ''}
            <button class="btn sm" data-new-release="${esc(app.id)}">${icon('plus', { size: 14 })}Version</button>
            <button class="btn ghost sm icon-only" data-edit-app="${esc(app.id)}" title="App bearbeiten" aria-label="App bearbeiten">${icon('edit', { size: 14 })}</button>
            <button class="btn ghost sm icon-only" data-del-app="${esc(app.id)}" data-name="${esc(app.name)}" title="App entfernen" aria-label="App entfernen">${icon('trash', { size: 14 })}</button>` : ''}
        </div>
      </div>
      <div class="app-facts">
        <div><span class="label">Aktuell</span><strong class="mono">${app.current ? esc(app.current.version) : '–'}</strong> ${statusBadge(app.current)}${app.current?.build_number ? `<span class="muted text-sm"> Build ${esc(app.current.build_number)}</span>` : ''}</div>
        <div><span class="label">In Arbeit</span>${app.latest ? `<strong class="mono">${esc(app.latest.version)}</strong> ${statusBadge(app.latest)}${app.latest.build_number ? `<span class="muted text-sm"> Build ${esc(app.latest.build_number)}</span>` : ''}` : '<span class="muted">–</span>'}</div>
        <div><span class="label">Bundle-ID</span><span class="mono text-sm">${esc(app.bundle_id)}</span></div>
        <div><span class="label">Store</span>${app.store_url ? link(app.store_url, 'Store-Eintrag öffnen') : '<span class="muted">–</span>'}</div>
      </div>
      <p>${sync}</p>
      <div class="table-wrap"><table class="dash-table">
        <thead><tr><th>Version</th><th>Kanal</th><th>Status</th><th>Build / Ablage</th><th>Changelog</th><th>Datum</th><th></th></tr></thead>
        <tbody>${releaseRows(app, canEdit)}</tbody>
      </table></div>
    </div>`;
}

export async function renderApps(el, project) {
  const [apps, secrets, changelog] = await Promise.all([
    get(`/api/projects/${project.id}/apps`),
    get(`/api/projects/${project.id}/secrets?limit=500`).catch(() => []),
    get(`/api/projects/${project.id}/changelog`).catch(() => []),
  ]);
  const canEdit = roleAtLeast(project.role, 'maintainer');
  const appById = (id) => apps.find((a) => a.id === id);
  for (const a of apps) a.project_id = project.id;
  const refresh = () => renderApps(el, project);

  el.innerHTML = `
    <div class="card">
      <div class="card-head"><h2>Apps</h2>${canEdit ? `<div class="page-actions"><button class="btn ghost sm" id="btn-import" title="Apps und Versionen aus JSON übernehmen">${icon('upload', { size: 14 })}Importieren</button><button class="btn sm" id="btn-new-app">${icon('plus')}App hinzufügen</button></div>` : ''}</div>
      <p class="muted text-sm">Android- und iOS-Apps des Projekts: alle Versionen mit Build-Nummer, Status (z. B. in Prüfung, Rollout, veröffentlicht), Ablageort der Builds und Link zum Store-Eintrag.
        Die Einträge lassen sich von Hand pflegen oder – mit hinterlegtem Store-Zugang aus dem Vault – per Knopfdruck aus Google Play bzw. App Store Connect abrufen (nur lesend).
        Die aktuell veröffentlichte Version erscheint in der Projektübersicht und im Dashboard.</p>
    </div>
    ${apps.length ? apps.map((a) => appCard(a, canEdit)).join('') : '<div class="card"><div class="empty-state"><div class="icon">' + icon('package', { size: 32 }) + '</div>Noch keine App erfasst.</div></div>'}`;

  const secretOptions = (selected) => `<option value="">– keiner (nur manuell) –</option>${secrets.map((s) => `<option value="${esc(s.id)}" ${s.id === selected ? 'selected' : ''}>${esc(s.name)} (${esc(s.environment)})</option>`).join('')}`;

  const appForm = (app) => `
    <label>Plattform <select name="platform" ${app ? 'disabled' : ''}><option value="android" ${app?.platform === 'android' ? 'selected' : ''}>Android (Google Play)</option><option value="ios" ${app?.platform === 'ios' ? 'selected' : ''}>iOS (App Store)</option></select></label>
    <label>Name <input name="name" required maxlength="200" value="${esc(app?.name ?? '')}" /></label>
    <label>Paketname / Bundle-ID <input name="bundle_id" required maxlength="200" placeholder="de.firma.app" value="${esc(app?.bundle_id ?? '')}" /></label>
    <label>Link zum Store-Eintrag <input name="store_url" maxlength="500" placeholder="https://…" value="${esc(app?.store_url ?? '')}" /></label>
    <fieldset class="stack"><legend class="muted text-sm">Optional: Abruf aus dem Store</legend>
      <label class="toggle"><input type="checkbox" role="switch" name="auto_sync" value="1" ${app && !app.store.auto_sync ? '' : 'checked'}><span class="track"></span>Automatisch alle 6 Stunden abgleichen</label>
      <label>Zugang (Secret im Vault)
        <select name="store_secret_id">${secretOptions(app?.store.secret_id)}</select>
        <span class="muted text-sm">Google Play: Service-Account-JSON. App Store Connect: Inhalt der .p8-Datei. Nur lesende Rolle vergeben.</span></label>
      <label>App Store Connect: Issuer-ID <input name="issuer_id" maxlength="100" value="${esc(app?.store.issuer_id ?? '')}" /></label>
      <label>App Store Connect: Key-ID <input name="key_id" maxlength="100" value="${esc(app?.store.key_id ?? '')}" /></label>
    </fieldset>`;

  const releaseForm = (r) => `
    <label>Version <input name="version" required maxlength="100" placeholder="1.4.0" value="${esc(r?.version ?? '')}" /></label>
    <label>Build-Nummer <input name="build_number" maxlength="100" placeholder="142" value="${esc(r?.build_number ?? '')}" /></label>
    <label>Kanal <select name="channel">${Object.entries(CHANNEL_LABEL).map(([k, v]) => `<option value="${k}" ${(r?.channel ?? 'production') === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
    <label>Status <select name="status">${Object.entries(STATUS_LABEL).map(([k, v]) => `<option value="${k}" ${(r?.status ?? 'development') === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
    <label>Rollout in Prozent (nur bei Status „Rollout“) <input name="rollout_percent" type="number" min="0" max="100" step="0.1" value="${r?.rollout_percent ?? ''}" /></label>
    <label>Ablageort des Builds (Link oder Pfad) <input name="build_location" maxlength="1000" placeholder="https://github.com/…/releases/… oder \\\\nas\\builds\\app-1.4.0.aab" value="${esc(r?.build_location ?? '')}" /></label>
    <label>Link zum Store-Eintrag dieser Version <input name="store_url" maxlength="500" placeholder="https://…" value="${esc(r?.store_url ?? '')}" /></label>
    <label>Changelog-Eintrag <select name="changelog_entry_id"><option value="">– keiner –</option>${changelog.map((c) => `<option value="${esc(c.id)}" ${c.id === r?.changelog?.id ? 'selected' : ''}>${esc((c.version ? `${c.version} – ` : '') + c.summary.slice(0, 70))}</option>`).join('')}</select></label>
    <label>Veröffentlicht am <input name="released_at" type="date" value="${r?.released_at ? esc(r.released_at.slice(0, 10)) : ''}" /></label>
    <label>Notizen <textarea name="notes" rows="2" maxlength="4000">${esc(r?.notes ?? '')}</textarea></label>`;

  const appPayload = (d, isNew) => {
    const body = { auto_sync: d.auto_sync === '1', name: d.name, bundle_id: d.bundle_id, store_url: d.store_url || null, store_secret_id: d.store_secret_id || null, issuer_id: d.issuer_id || null, key_id: d.key_id || null };
    if (isNew) body.platform = d.platform;
    return body;
  };
  const releasePayload = (d) => ({
    version: d.version, build_number: d.build_number || null, channel: d.channel, status: d.status,
    rollout_percent: d.rollout_percent === '' ? null : d.rollout_percent, build_location: d.build_location || null,
    store_url: d.store_url || null, changelog_entry_id: d.changelog_entry_id || null, released_at: d.released_at || null, notes: d.notes || null,
  });

  $('#btn-import', el)?.addEventListener('click', async () => {
    const res = await formModal({
      title: 'Apps aus JSON importieren', submitLabel: 'Importieren',
      bodyHtml: `<p class="muted text-sm">Fügt Apps samt Versionen ein. Format: <code>{"apps":[{"platform":"android","name":"…","bundle_id":"…","store_url":"…","releases":[{"version":"1.0.0","build_number":"10","channel":"production","status":"released","released_at":"2026-01-31","build_location":"…","notes":"…"}]}]}</code>. Vorhandene Apps (gleiche Plattform und Bundle-ID) werden ergänzt, nicht doppelt angelegt.</p>
        <label>JSON <textarea name="json" rows="12" required spellcheck="false" class="mono"></textarea></label>`,
    });
    if (!res) return;
    let data;
    try { data = JSON.parse(res.data.json); } catch { setModalError(res.root, 'Das ist kein gültiges JSON'); return; }
    if (!Array.isArray(data?.apps)) { setModalError(res.root, 'Erwartet wird {"apps":[…]}'); return; }
    try {
      let nApps = 0; let nRel = 0;
      for (const a of data.apps) {
        let app = apps.find((x) => x.platform === a.platform && x.bundle_id === a.bundle_id);
        if (!app) {
          app = await post(`/api/projects/${project.id}/apps`, { platform: a.platform, name: a.name, bundle_id: a.bundle_id, store_url: a.store_url || null });
          apps.push({ ...app, releases: [] });
          nApps += 1;
        }
        const have = new Set((apps.find((x) => x.id === app.id)?.releases ?? []).map((r) => `${r.version}|${r.build_number ?? ''}|${r.channel}`));
        for (const r of a.releases ?? []) {
          const key = `${r.version}|${r.build_number ?? ''}|${r.channel ?? 'production'}`;
          if (have.has(key)) continue;
          await post(`/api/projects/${project.id}/apps/${app.id}/releases`, r);
          have.add(key); nRel += 1;
        }
      }
      closeModal(); toast(`${nApps} App(s) und ${nRel} Version(en) importiert`, 'success'); refresh();
    } catch (err) { setModalError(res.root, err.message); }
  });
  $('#btn-new-app', el)?.addEventListener('click', async () => {
    const res = await formModal({ title: 'App hinzufügen', submitLabel: 'Anlegen', bodyHtml: appForm(null) });
    if (!res) return;
    try {
      await post(`/api/projects/${project.id}/apps`, appPayload(res.data, true));
      closeModal(); toast('App angelegt', 'success'); refresh();
    } catch (err) { setModalError(res.root, err.message); }
  });
  for (const btn of $$('[data-edit-app]', el)) {
    btn.addEventListener('click', async () => {
      const app = appById(btn.dataset.editApp);
      const res = await formModal({ title: 'App bearbeiten', submitLabel: 'Speichern', bodyHtml: appForm(app) });
      if (!res) return;
      try {
        await patch(`/api/projects/${project.id}/apps/${app.id}`, appPayload(res.data, false));
        closeModal(); toast('App gespeichert', 'success'); refresh();
      } catch (err) { setModalError(res.root, err.message); }
    });
  }
  for (const btn of $$('[data-del-app]', el)) {
    btn.addEventListener('click', async () => {
      const ok = await confirmModal({ title: 'App entfernen', message: `„${btn.dataset.name}“ samt allen erfassten Versionen aus DevDeck entfernen? Im Store ändert sich nichts.`, confirmLabel: 'Entfernen' });
      if (!ok) return;
      try { await del(`/api/projects/${project.id}/apps/${btn.dataset.delApp}`, { confirm: true }); toast('App entfernt', 'success'); refresh(); } catch (err) { toast(err.message, 'error'); }
    });
  }
  for (const btn of $$('[data-sync]', el)) {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const r = await post(`/api/projects/${project.id}/apps/${btn.dataset.sync}/sync`);
        toast(r.message, r.ok ? 'success' : 'error');
      } catch (err) { toast(err.message, 'error'); }
      refresh();
    });
  }
  for (const btn of $$('[data-new-release]', el)) {
    btn.addEventListener('click', async () => {
      const res = await formModal({ title: 'Version hinzufügen', submitLabel: 'Anlegen', bodyHtml: releaseForm(null) });
      if (!res) return;
      try {
        await post(`/api/projects/${project.id}/apps/${btn.dataset.newRelease}/releases`, releasePayload(res.data));
        closeModal(); toast('Version angelegt', 'success'); refresh();
      } catch (err) { setModalError(res.root, err.message); }
    });
  }
  for (const btn of $$('[data-edit-release]', el)) {
    btn.addEventListener('click', async () => {
      const app = appById(btn.dataset.app);
      const rel = app.releases.find((r) => r.id === btn.dataset.editRelease);
      const res = await formModal({ title: `Version ${rel.version} bearbeiten`, submitLabel: 'Speichern', bodyHtml: releaseForm(rel) });
      if (!res) return;
      try {
        await patch(`/api/projects/${project.id}/apps/${app.id}/releases/${rel.id}`, releasePayload(res.data));
        closeModal(); toast('Version gespeichert', 'success'); refresh();
      } catch (err) { setModalError(res.root, err.message); }
    });
  }
  for (const btn of $$('[data-del-release]', el)) {
    btn.addEventListener('click', async () => {
      const ok = await confirmModal({ title: 'Version löschen', message: 'Diesen Eintrag aus DevDeck löschen? Aus dem Store abgerufene Einträge erscheinen beim nächsten Abruf wieder.', confirmLabel: 'Löschen' });
      if (!ok) return;
      try { await del(`/api/projects/${project.id}/apps/${btn.dataset.app}/releases/${btn.dataset.delRelease}`, { confirm: true }); toast('Version gelöscht', 'success'); refresh(); } catch (err) { toast(err.message, 'error'); }
    });
  }
}

/** Spalte „Apps“ (Projektliste, Dashboard): je App Plattform, aktuell veröffentlichte Version und ggf. neuere Version in Arbeit. */
export function appsCell(p) {
  const list = p.apps ?? [];
  const href = `#/projects/${encodeURIComponent(p.id)}?tab=apps`;
  if (!list.length) return `<a class="link muted text-sm" href="${href}" title="Noch keine App erfasst">–</a>`;
  return `<a class="apps-cell" href="${href}" title="Zu den Apps">${list.map((a) => `
    <span class="apps-row"><span class="badge" title="${esc(PLATFORM_LABEL[a.platform] ?? a.platform)}">${a.platform === 'ios' ? 'iOS' : 'Android'}</span>
      <strong class="mono">${a.current ? esc(a.current.version) : '–'}</strong>${a.current && a.current.status === 'rollout' ? ` <span class="muted text-sm">${a.current.rollout_percent != null ? `${esc(a.current.rollout_percent)}%` : 'Rollout'}</span>` : ''}
      ${a.latest ? `<span class="muted text-sm" title="${esc(STATUS_LABEL[a.latest.status] ?? a.latest.status)}">→ ${esc(a.latest.version)} ${esc(STATUS_LABEL[a.latest.status] ?? '')}</span>` : ''}</span>`).join('')}</a>`;
}
