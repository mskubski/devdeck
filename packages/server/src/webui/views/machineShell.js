import { get, post, state } from '../lib/api.js';
import { $, $$, esc, badge, fmtDate, toast } from '../lib/ui.js';
import { icon } from '../lib/icons.js';

const STATUS = { queued: 'Wartet', running: 'Läuft', done: 'Fertig', failed: 'Abgelehnt', expired: 'Verfallen' };

/** Aufruf zum Freischalten: derselbe Startpfad, aus dem der laufende Agent kommt. */
function optInCommand(m, verb) {
  const entry = m.agent_entry || 'packages/agent/dist/index.js';
  return `node "${entry}" commands ${verb}`;
}

function copyRow(cmd) {
  return `<div class="cmd-row"><pre>${esc(cmd)}</pre><button class="btn ghost sm icon-only" type="button" data-copy="${esc(cmd)}" title="Befehl kopieren" aria-label="Befehl kopieren">${icon('copy', { size: 16 })}</button></div>`;
}

function outcome(c) {
  if (c.status !== 'done') return badge(STATUS[c.status] ?? c.status, c.status === 'failed' || c.status === 'expired' ? 'blocked' : 'warning');
  if (c.result?.timed_out) return badge('Zeitlimit erreicht', 'blocked');
  return c.result?.exit_code === 0 ? badge('Erfolgreich', 'ready') : badge(`Exit-Code ${c.result?.exit_code ?? c.result?.signal ?? '?'}`, 'blocked');
}

function resultHtml(c) {
  if (c.status === 'queued' || c.status === 'running') return `<p class="muted text-sm">${icon('hourglass', { size: 16 })} ${esc(STATUS[c.status])} … Die Ausgabe erscheint, sobald der Befehl beendet ist.</p>`;
  if (!c.result) return `<div class="alert danger"><span>${esc(c.error || 'Kein Ergebnis')}</span></div>`;
  return `<p class="text-sm">${outcome(c)} <span class="muted">${(c.result.duration_ms / 1000).toFixed(1)} s</span></p>
    ${c.result.truncated ? '<p class="muted text-sm">Ausgabe gekürzt – nur das Ende wird angezeigt.</p>' : ''}
    <pre class="shell-output" tabindex="0" aria-label="Ausgabe">${esc(c.result.output || '(keine Ausgabe)')}</pre>`;
}

/** Tab „Befehle“ (nur Admins): freier Befehl auf der Maschine, jedes Mal mit Passwort. */
export async function shellTab(el, m, _inv, reload, showId = null) {
  if (state.user.system_role !== 'admin') {
    el.innerHTML = '<div class="card"><p class="muted">Befehle dürfen nur Admins ausführen.</p></div>';
    return;
  }
  const history = await get(`/api/machines/${m.id}/shell`);
  const online = m.agent_status === 'online';
  const blocked = !online ? 'Die Maschine ist nicht online.'
    : !m.agent_can_run_commands ? 'Dieser Agent kennt freie Befehle noch nicht – bitte zuerst den Agent aktualisieren (ab Version 0.20.0).' : null;
  const win = m.platform === 'win32';
  const usable = !blocked && m.commands_enabled;
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);

  const form = blocked ? `<div class="alert warn"><span>${esc(blocked)}</span></div>` : !m.commands_enabled ? `
      <p>Diese Maschine ist noch <strong>nicht freigeschaltet</strong>. Das geht aus Sicherheitsgründen nur direkt auf der Maschine, im Terminal des Benutzers, unter dem der Agent läuft:</p>
      ${copyRow(optInCommand(m, 'on'))}
      <p class="muted text-sm">Nur für begrenzte Zeit: <code>commands on --hours 8</code>. Wieder sperren: <code>commands off</code>. Der Zustand erscheint hier nach höchstens 30 Sekunden.</p>
      <button class="btn ghost sm" type="button" id="sh-reload">${icon('refresh', { size: 14 })}Erneut prüfen</button>` : `
      ${location.protocol === 'http:' && !local ? '<div class="alert warn"><span>DevDeck läuft hier ohne HTTPS: Passwort, Befehl und Ausgabe sind im Netzwerk mitlesbar.</span></div>' : ''}
      <form id="sh-form" class="stack" autocomplete="off">
        <label>Befehl
          <textarea name="command" class="mono" rows="4" maxlength="4000" required spellcheck="false" autocapitalize="off" placeholder="${win ? 'claude --version' : 'claude update &amp;&amp; claude --version'}"></textarea>
        </label>
        <p class="muted text-sm">Läuft im Home-Ordner als Benutzer des Agents, in ${win ? 'PowerShell' : 'der Bash'}, ohne Rückfragen (keine Eingabe möglich). Mehrere Zeilen laufen nacheinander, auch wenn eine fehlschlägt${win ? '' : ' – mit <code>&amp;&amp;</code> bricht es beim ersten Fehler ab'}. Keine Passwörter in den Befehl schreiben: er steht im Audit-Log.</p>
        <div class="shell-fields">
          <label>Zeitlimit
            <select name="timeout"><option value="60">1 Minute</option><option value="300" selected>5 Minuten</option><option value="900">15 Minuten</option><option value="1800">30 Minuten</option></select>
          </label>
          <label>Dein DevDeck-Passwort <input type="password" name="password" required maxlength="512" autocomplete="current-password"></label>
        </div>
        <p class="error" id="sh-error" role="alert"></p>
        <div><button class="btn" type="submit">${icon('play', { size: 14 })}Auf „${esc(m.name)}“ ausführen</button></div>
      </form>`;

  el.innerHTML = `
    <div class="card"><h2>Befehl ausführen</h2>${form}<div id="sh-result" aria-live="polite"></div></div>
    <div class="card"><h2>Verlauf</h2>
      ${history.length ? `<div class="table-wrap"><table><thead><tr><th>Befehl</th><th>Ergebnis</th><th>Von</th><th>Zeit</th><th></th></tr></thead><tbody>
        ${history.map((c) => `<tr><td><code class="shell-cmd">${esc(c.command)}</code></td><td>${outcome(c)}</td><td>${esc(c.requested_by ?? '–')}</td><td>${esc(fmtDate(c.created_at))}</td>
          <td class="actions"><button class="btn subtle sm" type="button" data-show="${esc(c.id)}">Ausgabe</button>
          ${usable ? `<button class="btn subtle sm" type="button" data-reuse="${esc(c.id)}">Übernehmen</button>` : ''}</td></tr>`).join('')}
      </tbody></table></div>` : '<p class="muted text-sm">Noch keine Befehle ausgeführt.</p>'}
    </div>`;

  const box = $('#sh-result', el);
  const show = async (id) => {
    const c = await get(`/api/machines/${m.id}/shell/${id}`);
    if (!box.isConnected) return null;
    box.innerHTML = `<p style="margin-top:var(--space-4)"><code class="shell-cmd">${esc(c.command)}</code></p>${resultHtml(c)}`;
    return c;
  };
  const follow = async (id) => {
    for (;;) {
      let c;
      try { c = await show(id); } catch { c = undefined; /* Server kurz weg: weiter versuchen */ }
      if (c === null) return; // Tab verlassen
      if (c && c.status !== 'queued' && c.status !== 'running') return;
      await new Promise((r) => setTimeout(r, 1500));
      if (!box.isConnected) return;
    }
  };

  for (const b of $$('[data-copy]', el)) b.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(b.dataset.copy); toast('Kopiert', 'success'); } catch { toast('Kopieren nicht möglich – bitte markieren', 'error'); }
  });
  for (const b of $$('[data-show]', el)) b.addEventListener('click', () => {
    void show(b.dataset.show).then(() => box.scrollIntoView({ block: 'center' })).catch((err) => toast(err.message, 'error'));
  });
  for (const b of $$('[data-reuse]', el)) b.addEventListener('click', () => {
    const field = $('#sh-form', el).elements.command;
    field.value = history.find((c) => c.id === b.dataset.reuse).command;
    field.focus();
  });
  $('#sh-reload', el)?.addEventListener('click', reload);

  const f = $('#sh-form', el);
  f?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('button[type=submit]', f);
    const error = $('#sh-error', f);
    error.textContent = '';
    btn.disabled = true;
    try {
      const { command_id } = await post(`/api/machines/${m.id}/shell`, {
        command: f.elements.command.value, password: f.elements.password.value, timeout_seconds: Number(f.elements.timeout.value),
      });
      f.elements.password.value = '';
      await follow(command_id);
      if (box.isConnected) await shellTab(el, m, _inv, reload, command_id); // Verlauf auffrischen, Ausgabe stehen lassen
    } catch (err) {
      f.elements.password.value = '';
      error.textContent = err.message;
    }
    btn.disabled = false;
  });

  const active = history.find((c) => c.status === 'queued' || c.status === 'running');
  if (active) void follow(active.id);
  else if (showId) await show(showId);
}
