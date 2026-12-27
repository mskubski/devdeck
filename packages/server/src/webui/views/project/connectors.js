import { get, post, put, del } from '../../lib/api.js';
import { $, $$, esc, badge, fmtDate, toast, formModal, confirmModal, closeModal } from '../../lib/ui.js';
import { roleAtLeast } from '../../lib/roles.js';
import { icon } from '../../lib/icons.js';

export async function renderConnectors(el, project) {
  const [items, types, secrets] = await Promise.all([
    get(`/api/projects/${project.id}/connectors`),
    get('/api/connector-types'),
    get(`/api/projects/${project.id}/secrets?limit=500`).catch(() => []),
  ]);
  const canManage = roleAtLeast(project.role, 'maintainer');
  const LIVE = { ok: ['ok', 'ok'], warn: ['Hinweis', 'warn'], bad: ['Problem', 'bad'], unknown: ['unklar', ''] };
  const labelOf = (t) => types.find((x) => x.type === t)?.label ?? t;

  const rows = items.map((c) => `
    <tr>
      <td><strong>${esc(c.name)}</strong><br><span class="muted text-sm">${esc(labelOf(c.type))} · ${esc(Object.values(c.config).join(' · '))}</span>
        ${c.type === 'github' ? `<br><span class="text-sm">${c.sync_enabled ? badge('Issue-Abgleich aktiv', 'ok') : badge('Issue-Abgleich aus', '')}
          ${c.sync_last_at ? `<span class="muted"> zuletzt ${fmtDate(c.sync_last_at)}: </span>${c.sync_last_ok === false ? `<span class="lvl bad">${esc(c.sync_last_message || 'Fehler')}</span>` : `<span class="muted">${esc(c.sync_last_message || '')}</span>`}` : ''}</span>` : ''}</td>
      <td>${c.last_check_at ? badge(...(c.live ? LIVE[c.live.state] ?? LIVE.unknown : c.last_check_ok ? ['ok', 'ok'] : ['Fehler', 'bad'])) : badge('ungeprüft', '')}
        ${c.live ? `<dl class="live-facts text-sm">${c.live.facts.map((f) => `<div><dt class="muted">${esc(f.label)}</dt><dd>${esc(f.value)}</dd></div>`).join('')}</dl>`
          : c.last_check_message ? `<br><span class="muted text-sm">${esc(c.last_check_message)}</span>` : ''}</td>
      <td class="muted text-sm">${c.last_check_at ? fmtDate(c.last_check_at) : '–'}</td>
      <td class="actions">${canManage ? `
        <button class="btn subtle sm" data-check="${c.id}">Prüfen</button>
        ${c.type === 'github' ? (c.sync_enabled
          ? `<button class="btn subtle sm" data-sync-run="${c.id}" title="Tasks und Known Issues jetzt mit den GitHub Issues abgleichen">Jetzt abgleichen</button>
             <button class="btn ghost sm" data-sync-off="${c.id}">Abgleich aus</button>`
          : `<button class="btn subtle sm" data-sync-on="${c.id}" title="Tasks und Known Issues mit den GitHub Issues dieses Repositories abgleichen">Issue-Abgleich einschalten</button>`) : ''}
        <button class="btn ghost sm" data-delete="${c.id}" data-name="${esc(c.name)}">Entfernen</button>` : ''}</td>
    </tr>`).join('');

  el.innerHTML = `
    <div class="card">
      <div class="card-head"><h2>Integrationen</h2>
        ${canManage ? `<button class="btn sm" id="btn-new">${icon('plus')}Konnektor hinzufügen</button>` : ''}</div>
      <p class="muted text-sm">Zugangsdaten (z. B. ein GitHub-Token) liegen als Secret im Vault und werden nur serverseitig verwendet.
        <strong>Vercel</strong> (Deployments, Domains) und <strong>Supabase</strong> (Status, Region, Datenbankgröße) werden nur gelesen, alle 15 Minuten aufgefrischt und erscheinen auch in der Architektur-Karte.
        <strong>GitHub</strong> und <strong>GitLab</strong> (gitlab.com) geben Maschinen Zugang zum Repository, wenn du das unter <em>Maschine → Projekte</em> einschaltest.
        Beim GitHub-Konnektor lässt sich der <strong>Issue-Abgleich</strong> einschalten: Tasks und Known Issues werden dann in beide Richtungen mit den GitHub Issues synchronisiert (das Token braucht dafür Schreibrecht auf „Issues“).</p>
      <div class="table-wrap"><table>
        <thead><tr><th>Konnektor</th><th>Status</th><th>Zuletzt geprüft</th><th></th></tr></thead>
        <tbody>${rows || '<tr><td colspan="4"><div class="empty-state">Keine Integrationen eingerichtet.</div></td></tr>'}</tbody>
      </table></div>
    </div>`;

  const refresh = () => renderConnectors(el, project);
  $('#btn-new', el)?.addEventListener('click', async () => {
    const fieldsOf = (type) => {
      const t = types.find((x) => x.type === type) ?? types[0];
      return `${t.fields.map((f) => `<label>${esc(f.label)}${f.optional ? ' <span class="muted text-sm">optional</span>' : ''} <input name="cfg_${esc(f.key)}" ${f.optional ? '' : 'required'} placeholder="${esc(f.placeholder ?? '')}" /></label>`).join('')}
        ${t.token_hint ? `<p class="muted text-sm">${esc(t.token_hint)}</p>` : ''}`;
    };
    const dialog = formModal({
      title: 'Konnektor hinzufügen', submitLabel: 'Anlegen',
      bodyHtml: `
        <label>Typ <select name="type">${types.map((x) => `<option value="${esc(x.type)}">${esc(x.label)}</option>`).join('')}</select></label>
        <label>Name <input name="name" required placeholder="z. B. GitHub Repo" /></label>
        <div id="cfg-fields" class="stack">${fieldsOf(types[0].type)}</div>
        <label>Credential (Secret im Vault)
          <select name="secret_id" required>${secrets.map((s) => `<option value="${esc(s.id)}">${esc(s.name)} (${esc(s.environment)})</option>`).join('')}</select>
        </label>
        ${secrets.length ? '' : '<p class="error">Zuerst ein Secret mit dem Token anlegen (Tab Secrets).</p>'}`,
      onSubmit: async (res) => {
        const config = {};
        for (const [k, v] of Object.entries(res.data)) if (k.startsWith('cfg_')) config[k.slice(4)] = v;
        const created = await post(`/api/projects/${project.id}/connectors`, { type: res.data.type, name: res.data.name, secret_id: res.data.secret_id, config });
        closeModal();
        try {
          const r = await post(`/api/projects/${project.id}/connectors/${created.id}/check`);
          toast(r.message, r.ok ? 'success' : 'error');
        } catch (err) { toast(`Angelegt, aber die Prüfung schlug fehl: ${err.message}`, 'error'); }
        refresh();
      },
    });
    const form = $('#modal-form');
    form.elements.type.addEventListener('change', () => { $('#cfg-fields', form).innerHTML = fieldsOf(form.elements.type.value); });
    await dialog;
  });
  for (const btn of $$('[data-check]', el)) {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const r = await post(`/api/projects/${project.id}/connectors/${btn.dataset.check}/check`);
        toast(r.message, r.ok ? 'success' : 'error');
      } catch (err) { toast(err.message, 'error'); }
      refresh();
    });
  }
  for (const btn of $$('[data-sync-on]', el)) {
    btn.addEventListener('click', async () => {
      try {
        const base = `/api/projects/${project.id}/connectors/${btn.dataset.syncOn}/sync`;
        const p = await get(`${base}/preview`);
        const ok = await confirmModal({
          title: 'Issue-Abgleich einschalten',
          message: `Tasks und Known Issues werden ab jetzt in beide Richtungen mit den GitHub Issues abgeglichen (alle 5 Minuten, lokale Änderungen sofort). Beim ersten Lauf werden ${p.unlinked_tasks} Task(s) und ${p.unlinked_known_issues} Known Issue(s) aus DevDeck als neue GitHub-Issues angelegt (höchstens 50 je Lauf) und alle vorhandenen GitHub-Issues als Tasks bzw. – mit dem Label „bug“ oder „known-issue“ – als Known Issues übernommen. Bei gleichzeitigen Änderungen auf beiden Seiten gewinnt GitHub.`,
          confirmLabel: 'Einschalten',
          danger: false,
        });
        if (!ok) return;
        await put(base, { enabled: true, confirm: true });
        toast('Abgleich eingeschaltet – erster Lauf startet', 'success');
        refresh();
      } catch (err) { toast(err.message, 'error'); }
    });
  }
  for (const btn of $$('[data-sync-off]', el)) {
    btn.addEventListener('click', async () => {
      try {
        await put(`/api/projects/${project.id}/connectors/${btn.dataset.syncOff}/sync`, { enabled: false });
        toast('Abgleich ausgeschaltet (bestehende Verknüpfungen bleiben erhalten)', 'success');
        refresh();
      } catch (err) { toast(err.message, 'error'); }
    });
  }
  for (const btn of $$('[data-sync-run]', el)) {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const r = await post(`/api/projects/${project.id}/connectors/${btn.dataset.syncRun}/sync/run`);
        toast(r.message + (r.errors?.length ? ` – ${r.errors[0]}` : ''), r.ok ? 'success' : 'error');
      } catch (err) { toast(err.message, 'error'); }
      refresh();
    });
  }
  for (const btn of $$('[data-delete]', el)) {
    btn.addEventListener('click', async () => {
      if (!await confirmModal({ title: 'Konnektor entfernen', message: `„${btn.dataset.name}“ entfernen? Das Secret bleibt erhalten.`, confirmLabel: 'Entfernen' })) return;
      try { await del(`/api/projects/${project.id}/connectors/${btn.dataset.delete}`); toast('Konnektor entfernt', 'success'); refresh(); }
      catch (err) { toast(err.message, 'error'); }
    });
  }
}
