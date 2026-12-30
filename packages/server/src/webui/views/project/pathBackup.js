import { get, post, patch } from '../../lib/api.js';
import { $, $$, esc, toast, closeModal, openModal, setModalError } from '../../lib/ui.js';
import { icon } from '../../lib/icons.js';
import { WEEKDAYS } from './backupText.js';

/** Dialog „Backup einrichten“ in „Nur Backup“-Projekten: beliebige Dateien/Ordner → Ordner auf dieser oder einer anderen Maschine. */
export async function pathJobModal(project, job, onDone) {
  let machines;
  try {
    machines = await get(`/api/projects/${project.id}/backup-machines`);
  } catch (err) {
    toast(err.message, 'error');
    return;
  }
  if (!machines.length) { toast('Es ist noch keine eigene Maschine eingetragen', 'error'); return; }
  const usable = machines.filter((m) => m.supported);
  const source = job?.machine?.id ?? (usable.find((m) => m.agent_status === 'online') ?? usable[0] ?? machines[0]).id;
  const target = job?.target_machine?.id ?? source;
  const first = job?.sources?.[0]?.config ?? {};
  const sch = job?.schedule ?? { mode: 'daily', time: '03:00', weekday: 1, every_hours: 24 };
  const mode = job?.mode ?? 'versions';
  const byId = (id) => machines.find((m) => m.id === id);
  const options = (selected) => machines.map((m) => `<option value="${esc(m.id)}" ${m.id === selected ? 'selected' : ''} ${m.supported ? '' : 'disabled'}>${esc(m.name)} (${esc(m.agent_status)}${m.supported ? '' : ', Agent-Update nötig'})</option>`).join('');

  openModal(`
    <h2>${icon('database', { size: 20 })} ${job ? 'Backup bearbeiten' : 'Backup einrichten'}</h2>
    ${usable.length ? '' : '<div class="alert danger">Keine Maschine hat einen Agent ab Version 0.25.0. Bitte zuerst den Agent aktualisieren (Maschinen → Agent aktualisieren).</div>'}
    <form id="path-form" class="stack">
      <label>Name <input name="name" value="${esc(job?.name ?? '')}" maxlength="120" placeholder="z. B. Dokumente" required /></label>

      <fieldset><legend>Was wird gesichert?</legend>
        <label>Maschine <select name="machine_id">${options(source)}</select></label>
        <div class="path-rows" id="paths"></div>
        <button class="btn ghost sm" type="button" id="path-add">${icon('plus', { size: 14 })}Weitere Datei oder Ordner</button>
        <label style="margin-top:var(--space-3)">Auslassen (Namen oder Muster, mit Komma getrennt) <input name="exclude" value="${esc((first.exclude ?? []).join(', '))}" maxlength="2000" placeholder="*.tmp, cache" /></label>
        <label class="toggle"><input type="checkbox" role="switch" name="include_all" ${first.include_all ? 'checked' : ''}><span class="track"></span>Wirklich alles sichern</label>
        <p class="text-sm muted" id="all-hint"></p>
      </fieldset>

      <fieldset><legend>Wohin?</legend>
        <label>Maschine <select name="target_machine_id">${options(target)}</select></label>
        <label>Zielordner <input name="target_dir" value="${esc(job?.target_dir ?? '')}" maxlength="500" spellcheck="false" required /></label>
        <p class="text-sm muted" id="target-hint"></p>
      </fieldset>

      <fieldset><legend>Wie?</legend>
        <div class="kind-choice" role="radiogroup" aria-label="Art des Backups">
          <label class="choice"><input type="radio" name="kind" value="versions" ${mode === 'versions' ? 'checked' : ''} />${icon('history', { size: 20 })}<span><strong>Versionen</strong><br><span class="muted text-sm">Jeder Lauf ist ein eigenes Archiv, die letzten bleiben erhalten</span></span></label>
          <label class="choice"><input type="radio" name="kind" value="sync" ${mode === 'sync' ? 'checked' : ''} />${icon('refresh', { size: 20 })}<span><strong>Sync</strong><br><span class="muted text-sm">Eine Kopie, die jeder Lauf überschreibt – nur Geändertes wird übertragen</span></span></label>
        </div>
        <label data-kind="versions" style="margin-top:var(--space-3)">Versionen behalten <input name="keep" type="number" min="1" max="1000" value="${job?.mode === 'versions' ? job.retention.keep_min : 5}" /></label>
        <p data-kind="sync" class="text-sm muted">Was du in der Quelle löschst, bleibt im Ziel erhalten. Eine versehentlich geänderte Datei ist nach dem nächsten Lauf auch im Ziel geändert – dagegen helfen Versionen.</p>
      </fieldset>

      <div class="grid cols-2">
        <label>Zeitplan
          <select name="mode">
            ${[['daily', 'täglich'], ['weekly', 'wöchentlich'], ['interval', 'alle N Stunden'], ['off', 'nur manuell']].map(([v, l]) => `<option value="${v}" ${sch.mode === v ? 'selected' : ''}>${l}</option>`).join('')}
          </select>
        </label>
        <label data-sch="daily weekly">Uhrzeit (Serverzeit) <input name="time" type="time" value="${esc(sch.time)}" /></label>
        <label data-sch="weekly">Wochentag
          <select name="weekday">${WEEKDAYS.map((d, i) => `<option value="${i}" ${i === sch.weekday ? 'selected' : ''}>${d}</option>`).join('')}</select>
        </label>
        <label data-sch="interval">Alle … Stunden <input name="every_hours" type="number" min="1" max="720" value="${sch.every_hours}" /></label>
      </div>
      <label class="toggle"><input type="checkbox" role="switch" name="enabled" ${job && !job.enabled ? '' : 'checked'}><span class="track"></span>Zeitplan aktiv</label>
      <p class="error" id="modal-error"></p>
      <div class="modal-actions">
        <button class="btn ghost" type="button" id="path-cancel">Abbrechen</button>
        <button class="btn" type="submit" id="path-save">Speichern</button>
      </div>
    </form>`, (root) => {
    const form = $('#path-form', root);
    const list = $('#paths', root);

    const addRow = (value = '') => {
      const row = document.createElement('div');
      row.className = 'path-row';
      row.innerHTML = `<input name="path" value="${esc(value)}" maxlength="500" spellcheck="false" aria-label="Datei oder Ordner" required />
        <button class="btn ghost icon-only" type="button" title="Zeile entfernen" aria-label="Zeile entfernen">${icon('trash', { size: 16 })}</button>`;
      $('button', row).addEventListener('click', () => { row.remove(); sync(); });
      list.append(row);
      return row;
    };

    let dirEdited = Boolean(job);
    const sync = () => {
      const kind = form.elements.kind.value;
      const from = byId(form.machine_id.value);
      const to = byId(form.target_machine_id.value);
      $$('[data-kind]', form).forEach((n) => { n.style.display = n.dataset.kind === kind ? '' : 'none'; });
      $$('[data-sch]', form).forEach((n) => { n.style.display = n.dataset.sch.split(' ').includes(form.mode.value) ? '' : 'none'; });
      $$('.path-row', list).forEach((row, _i, rows) => {
        $('button', row).disabled = rows.length === 1;
        $('input', row).placeholder = from?.platform === 'win32' ? 'C:\\Users\\Name\\Dokumente' : '/home/name/dokumente';
      });
      form.target_dir.placeholder = to?.platform === 'win32' ? 'D:\\Backups\\Dokumente' : '/srv/backups/dokumente';
      if (!dirEdited) form.target_dir.value = to?.suggested_dir ?? '';
      const remote = from?.id !== to?.id;
      $('#target-hint', root).textContent = `${kind === 'sync' ? 'Der Ordner muss neu oder leer sein. ' : 'Der Ordner wird bei Bedarf angelegt. '}${remote
        ? 'Beide Maschinen müssen beim Backup online sein; die Daten laufen über den DevDeck-Server.'
        : 'Tipp: Eine andere Maschine oder Festplatte schützt auch bei einem Defekt.'}`;
      $('#all-hint', root).textContent = form.include_all.checked
        ? 'Auch .env-Dateien, Schlüssel, .git und node_modules werden kopiert. Geheimnisse liegen dann unverschlüsselt im Ziel.'
        : 'Ausgelassen werden .env-Dateien, Schlüsseldateien (*.key, *.pem), .git und node_modules.';
    };
    (job?.sources ?? [{ config: { path: '' } }]).forEach((s) => addRow(s.config.path));
    form.target_dir.addEventListener('input', () => { dirEdited = true; });
    form.target_machine_id.addEventListener('change', () => { dirEdited = false; });
    form.addEventListener('change', sync);
    $('#path-add', root).addEventListener('click', () => { const r = addRow(); sync(); $('input', r).focus(); });
    $('#path-cancel', root).addEventListener('click', closeModal);
    sync();

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const exclude = form.exclude.value.split(',').map((x) => x.trim()).filter(Boolean);
      const body = {
        name: form.name.value,
        machine_id: form.machine_id.value,
        target_machine_id: form.target_machine_id.value,
        target_dir: form.target_dir.value.trim(),
        mode: form.elements.kind.value,
        sources: $$('input[name=path]', list).map((i, n) => ({ id: `path-${n + 1}`, kind: 'path', label: 'Pfad', config: { path: i.value.trim(), include_all: form.include_all.checked, exclude } })),
        schedule: { mode: form.mode.value, time: form.time.value || '03:00', weekday: Number(form.weekday.value), every_hours: Number(form.every_hours.value) },
        retention: { keep_days: 0, keep_min: Number(form.keep.value) },
        enabled: form.enabled.checked,
      };
      $('#path-save', root).disabled = true;
      try {
        if (job) await patch(`/api/projects/${project.id}/backup-jobs/${job.id}`, body);
        else await post(`/api/projects/${project.id}/backup-jobs`, body);
        closeModal();
        toast(job ? 'Backup gespeichert' : 'Backup eingerichtet – mit „Jetzt sichern“ startet der erste Lauf sofort', 'success');
        onDone();
      } catch (err) {
        setModalError(root, err.message);
        $('#path-save', root).disabled = false;
      }
    });
  });
}
