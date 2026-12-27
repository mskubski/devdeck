import { get, post, put, del, state } from '../lib/api.js';
import { $, $$, esc, badge, timeAgo, toast, openModal, closeModal, confirmModal, bindModalForm, refreshLater } from '../lib/ui.js';
import { roleAtLeast } from '../lib/roles.js';
import { icon } from '../lib/icons.js';

const MODES = {
  env_credentials: { label: '.env und credentials.md', hint: 'Beide Dateien liegen im Projektordner. Praktisch für Programme und für Claude Code.' },
  env: { label: 'nur .env', hint: 'Programme lesen die Werte wie gewohnt aus der .env.' },
  credentials: { label: 'nur credentials.md', hint: 'Lesbare Übersicht für Menschen und Claude Code. Programme lesen sie nicht von selbst.' },
  on_demand: { label: 'nur auf Abruf aus DevDeck', hint: 'Nichts liegt auf der Platte. Befehle starten mit „devdeck env run -- <Befehl>“ und bekommen die Werte nur für diesen Lauf.' },
  none: { label: 'keine Secrets', hint: 'Die Maschine bekommt nur den Code.' },
};
const ENVS = { development: 'Entwicklung (development)', staging: 'Test (staging)', production: 'Produktion (production)' };
const PROVIDER = { github: 'GitHub', gitlab: 'GitLab' };
const GIT = { own: 'eigene Zugangsdaten der Maschine', devdeck: 'Token aus DevDeck (auf Abruf)', none: 'keine Zugangsdaten' };
const LIVE = ['queued', 'running'];
const setupFailed = (w) => w.setup?.status === 'failed' || w.setup?.status === 'expired';

const mayRelease = (p, environment) => (environment === 'development' ? roleAtLeast(p.role, 'maintainer') : p.role === 'owner' || state.user.system_role === 'admin');
const root = (m) => (m.workspace_root ?? '').replace(/[\\/]+$/, '');
const suggestedPath = (m, p) => (m.workspace_root ? `${root(m)}${m.platform === 'win32' ? '\\' : '/'}${p.slug}` : '');

/** Dialog für „einrichten“ (ohne `w`) und „Einstellungen“ (mit `w`). */
function settingsDialog(m, p, w, onSubmit) {
  const release = mayRelease(p, 'development');
  const mode = w ? (w.secret_mode ?? 'env') : release ? 'env_credentials' : 'none';
  const environment = w?.secret_environment ?? 'development';
  const provider = PROVIDER[p.git_provider] ?? 'Git';
  // Scheiterte das Herunterladen am Zugang, ist das Token die naheliegende Lösung
  const gitOn = w && !setupFailed(w) ? w.git_access : p.has_git_token && release;
  const envOption = (e) => `<option value="${e}" ${e === environment ? 'selected' : ''} ${mayRelease(p, e) ? '' : 'disabled'}>${ENVS[e]} – ${p.secret_counts[e]} Secret(s)</option>`;
  return new Promise((resolve) => {
    openModal(`
      <h2>${esc(p.name)} ${w ? `auf ${esc(m.name)}` : `auf ${esc(m.name)} einrichten`}</h2>
      <form id="modal-form" class="stack">
        ${w ? '' : `
        <label>Ordner auf der Maschine <input name="local_path" required value="${esc(suggestedPath(m, p))}" spellcheck="false" /></label>
        <p class="text-sm muted">${m.workspace_root ? `Muss unterhalb von <span class="mono">${esc(m.workspace_root)}</span> liegen. ` : ''}Liegt das Projekt dort schon, wird es übernommen; deine Dateien bleiben unverändert.</p>
        <label>Branch <input name="branch" maxlength="200" placeholder="${esc(p.default_branch || 'main')}" spellcheck="false" /></label>`}
        <label>Secrets auf der Maschine
          <select name="secret_mode">${Object.entries(MODES).map(([k, v]) => `<option value="${k}" ${k === mode ? 'selected' : ''} ${release || k === 'none' ? '' : 'disabled'}>${esc(v.label)}</option>`).join('')}</select>
        </label>
        <p class="text-sm muted" id="mode-hint"></p>
        <label id="env-field">Umgebung <select name="secret_environment">${Object.keys(ENVS).map(envOption).join('')}</select></label>
        <div class="alert warn" id="prod-warn" hidden>${icon('shield-alert', { size: 16 })}<span>Damit kann diese Maschine echte Uploads und Deploys ausführen. Wer den Rechner benutzt, kommt an die Live-Zugangsdaten.</span></div>
        <label class="toggle" title="Reichen die eigenen Zugangsdaten der Maschine nicht, holt Git das Token bei jedem Zugriff frisch aus DevDeck."><input type="checkbox" role="switch" name="git_access" ${gitOn ? 'checked' : ''} ${p.has_git_token && release ? '' : 'disabled'}><span class="track"></span>${provider}-Token aus DevDeck nutzen, falls die Maschine keinen eigenen Zugang hat</label>
        <p class="text-sm muted">${p.has_git_token ? 'Das Token wird nicht auf der Maschine gespeichert. Es kann dort alles, was du ihm beim Anbieter erlaubt hast.' : p.git_provider ? `Für dieses Repository gibt es noch keinen ${provider}-Konnektor. Ist es privat, melde dich auf der Maschine selbst bei ${provider} an oder <a class="link" href="#/projects/${esc(p.id)}?tab=connectors">lege den Konnektor an</a>.` : 'Ein Token aus DevDeck gibt es nur für Repositories bei GitHub und GitLab (gitlab.com). Sonst braucht die Maschine eigene Zugangsdaten.'}</p>
        <label id="pw-field" hidden>Dein DevDeck-Passwort zur Freigabe <input type="password" name="password" autocomplete="current-password" maxlength="512" /></label>
        <p class="error" id="modal-error"></p>
        <div class="modal-actions">
          <button class="btn ghost" type="button" id="modal-cancel">Abbrechen</button>
          <button class="btn" type="submit">${w ? 'Speichern' : 'Einrichten & herunterladen'}</button>
        </div>
      </form>`, (modal) => {
      const form = $('#modal-form', modal);
      const f = form.elements;
      const refresh = () => {
        const none = f.secret_mode.value === 'none';
        const sensitive = !none && f.secret_environment.value !== 'development';
        const unchanged = w && w.secret_mode === f.secret_mode.value && w.secret_environment === f.secret_environment.value;
        $('#mode-hint', modal).textContent = MODES[f.secret_mode.value].hint;
        $('#env-field', modal).hidden = none;
        $('#prod-warn', modal).hidden = !sensitive;
        $('#pw-field', modal).hidden = !sensitive || unchanged;
        f.password.required = sensitive && !unchanged;
      };
      f.secret_mode.addEventListener('change', refresh);
      f.secret_environment.addEventListener('change', refresh);
      refresh();
      $('#modal-cancel', modal).addEventListener('click', closeModal);
      bindModalForm(form, modal, {
        read: () => ({
          ...(w ? {} : { local_path: f.local_path.value.trim(), branch: f.branch.value.trim() || undefined }),
          secret_mode: f.secret_mode.value, secret_environment: f.secret_environment.value, git_access: f.git_access.checked,
          ...(f.password.required ? { password: f.password.value } : {}),
        }),
        onSubmit: (res) => onSubmit(res.data),
        resolve,
      });
    }, () => resolve(null));
  });
}

function workspaceHtml(p, w) {
  const s = w.secrets_state;
  const running = LIVE.includes(w.setup?.status);
  const failed = setupFailed(w);
  const manage = roleAtLeast(p.role, 'maintainer');
  const mode = w.secret_mode ? `${MODES[w.secret_mode]?.label ?? w.secret_mode}${w.secret_mode === 'none' ? '' : ` · ${w.secret_environment}`}` : 'noch nicht festgelegt';
  const button = (action, name, title, extra = '') => `<button class="btn ghost sm" data-act="${action}" data-ws="${esc(w.id)}" title="${esc(title)}" aria-label="${esc(title)}" ${extra}>${icon(name, { size: 14 })}</button>`;
  return `
    <div class="mp-ws">
      <div class="mp-info">
        <div><span class="mono text-sm">${esc(w.local_path)}</span> ${running ? badge(w.setup.status === 'queued' ? 'wartet auf die Maschine' : 'wird geladen …', 'pending') : failed ? badge('Einrichtung fehlgeschlagen', 'bad') : badge(w.status, w.status)}</div>
        <div class="text-sm muted">Secrets: ${esc(mode)}${s?.files?.length ? ` (${s.files.map(esc).join(', ')}, ${esc(timeAgo(s.at))})` : ''}${s?.git ? ` · Git: ${esc(GIT[s.git] ?? s.git)}` : ''}</div>
        ${failed ? `<div class="text-sm error">${esc(w.setup.error === 'expired' ? 'Die Maschine hat den Auftrag nicht abgeholt.' : w.setup.error || '')}</div>` : ''}
        ${(s?.conflicts ?? []).map((c) => `<div class="text-sm mp-warn">${icon('info', { size: 14 })} <span class="mono">${esc(c.file)}</span>: ${esc(c.reason)}</div>`).join('')}
      </div>
      <div class="actions">
        ${roleAtLeast(p.role, 'developer') && !running ? button('setup', failed ? 'refresh' : 'download', failed ? 'Einrichtung erneut versuchen' : 'Einrichtung erneut ausführen (neuen Stand holen, Abhängigkeiten, Secrets)') : ''}
        ${manage && w.secret_mode && w.secret_mode !== 'none' && w.secret_mode !== 'on_demand' ? button('secrets', 'key', 'Secrets jetzt neu schreiben') : ''}
        ${manage ? button('settings', 'edit', 'Secrets und Git-Zugang einstellen') : ''}
        ${manage ? button('remove', 'trash', 'Von dieser Maschine entfernen') : ''}
      </div>
    </div>`;
}

/** Tab „Projekte“ einer Maschine: auswählen, was hier liegen soll, und wie Secrets dort ankommen. */
export async function projectsTab(el, m) {
  const reload = () => projectsTab(el, m);
  let projects;
  try {
    projects = await get(`/api/machines/${m.id}/projects`);
  } catch (err) {
    el.innerHTML = `<div class="card"><p class="error">${esc(err.message)}</p></div>`;
    return;
  }
  const offline = m.agent_status !== 'online';
  const tooOld = !m.agent_can_projects;
  const row = (p) => {
    const on = p.workspaces.length > 0;
    const allowed = roleAtLeast(p.role, on ? 'maintainer' : 'developer');
    const why = tooOld ? 'Zuerst den Agent aktualisieren (ab Version 0.24.0)' : !p.owner_has_access ? 'Der Besitzer der Maschine ist kein Mitglied dieses Projekts' : !allowed ? 'Dafür fehlen dir die Rechte im Projekt' : on ? 'Von dieser Maschine entfernen' : 'Auf dieser Maschine einrichten';
    const locked = !allowed || (!on && (tooOld || !p.owner_has_access));
    return `
      <div class="mp-project">
        <div class="mp-head">
          <label class="toggle" title="${esc(why)}"><input type="checkbox" role="switch" data-project="${esc(p.id)}" aria-label="${esc(p.name)} auf dieser Maschine" ${on ? 'checked' : ''} ${locked ? 'disabled' : ''}><span class="track"></span></label>
          <a class="link" href="#/projects/${esc(p.id)}?tab=workspaces"><strong>${esc(p.name)}</strong></a>
          <span class="text-sm muted">${p.repo_remote || p.has_git_token ? '' : 'kein Repository hinterlegt'}${!on && !p.owner_has_access ? ' · Besitzer der Maschine ist kein Mitglied' : ''}</span>
        </div>
        ${p.workspaces.map((w) => workspaceHtml(p, w)).join('')}
      </div>`;
  };
  el.innerHTML = `
    ${tooOld ? `<div class="alert warn">${icon('info')}<span>Der Agent dieser Maschine ist zu alt für diese Funktion (nötig ist 0.24.0). Bitte unter „Maschinen“ auf „Agent updaten“ klicken.</span></div>`
      : offline ? `<div class="alert info">${icon('info')}<span>Die Maschine ist offline. Neu ausgewählte Projekte lädt sie, sobald sie sich wieder meldet (innerhalb von 7 Tagen).</span></div>` : ''}
    <div class="card">
      <div class="card-head"><h2>Projekte auf dieser Maschine</h2><span class="muted text-sm">${projects.filter((p) => p.workspaces.length).length} von ${projects.length}</span></div>
      <p class="text-sm muted">Schalte ein, woran du hier arbeiten willst. Die Maschine lädt das Projekt herunter, installiert die Abhängigkeiten und bekommt die freigegebenen Secrets. Geänderte Secrets kommen danach von selbst an, neuen Code holst du mit „Sync“.</p>
      ${projects.map(row).join('') || '<div class="empty-state">Noch keine Projekte vorhanden.</div>'}
    </div>`;

  if (projects.some((p) => p.workspaces.some((w) => LIVE.includes(w.setup?.status)))) refreshLater(el, reload, offline ? 30_000 : 4000);

  const remove = async (p, w) => {
    const ok = await confirmModal({
      title: `„${p.name}“ von ${m.name} entfernen`,
      message: `DevDeck verwaltet den Ordner ${w.local_path} danach nicht mehr und löscht die Secret-Dateien, die es dort angelegt hat. Dein Code bleibt liegen.`,
      confirmLabel: 'Entfernen',
    });
    if (!ok) return false;
    const res = await del(`/api/workspaces/${w.id}`, { confirm: true });
    toast(res.secrets_removal === 'offline' ? 'Entfernt – die Secret-Dateien löscht die Maschine, sobald sie wieder online ist' : 'Von der Maschine entfernt', 'success');
    return true;
  };

  for (const box of $$('[data-project]', el)) {
    box.addEventListener('change', async () => {
      const p = projects.find((x) => x.id === box.dataset.project);
      const on = box.checked;
      box.checked = !on; // zeigt erst nach dem Speichern den neuen Zustand
      try {
        if (on) {
          const done = await settingsDialog(m, p, null, async (data) => {
            const res = await post(`/api/machines/${m.id}/projects/${p.id}`, data);
            toast(res.waiting ? 'Vorgemerkt – die Maschine lädt das Projekt, sobald sie online ist' : 'Die Maschine lädt das Projekt jetzt herunter …', 'success');
          });
          if (!done) return;
        } else if (p.workspaces.length > 1) {
          toast('Das Projekt liegt hier in mehreren Ordnern – bitte einzeln über den Papierkorb entfernen', 'info');
          return;
        } else if (!(await remove(p, p.workspaces[0]))) return;
        await reload();
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  for (const btn of $$('[data-act]', el)) {
    btn.addEventListener('click', async () => {
      const p = projects.find((x) => x.workspaces.some((w) => w.id === btn.dataset.ws));
      const w = p.workspaces.find((x) => x.id === btn.dataset.ws);
      try {
        if (btn.dataset.act === 'setup') {
          await post(`/api/workspaces/${w.id}/setup`);
        } else if (btn.dataset.act === 'settings') {
          const done = await settingsDialog(m, p, w, async (data) => {
            const res = await put(`/api/workspaces/${w.id}/secret-settings`, data);
            toast(res.setup_retry && !res.waiting ? 'Gespeichert – die Maschine versucht das Herunterladen noch einmal' : res.waiting ? 'Gespeichert – gilt auf der Maschine, sobald sie online ist' : 'Gespeichert – die Maschine übernimmt es gerade', 'success');
          });
          if (!done) return;
          refreshLater(el, reload, 5000);
        } else if (btn.dataset.act === 'secrets') {
          const blocked = (w.secrets_state?.conflicts ?? []).length > 0;
          const overwrite = blocked && await confirmModal({
            title: 'Vorhandene Dateien ersetzen?',
            message: `${w.secrets_state.conflicts.map((c) => c.file).join(', ')}: Der Inhalt auf der Maschine wird durch den Stand aus DevDeck ersetzt und ist danach weg. Fehlt dort etwas in DevDeck, vorher im Projekt unter „Workspaces“ auf „Importieren“ klicken. In Git versionierte Dateien bleiben immer unverändert.`,
            confirmLabel: 'Ersetzen',
          });
          if (blocked && !overwrite) return;
          await post(`/api/workspaces/${w.id}/secrets/refresh`, overwrite ? { overwrite: true, confirm: true } : {});
          toast('Secrets werden neu geschrieben …', 'info');
          refreshLater(el, reload, 5000);
          return;
        } else if (!(await remove(p, w))) return;
        await reload();
      } catch (err) { toast(err.message, 'error'); }
    });
  }
}
