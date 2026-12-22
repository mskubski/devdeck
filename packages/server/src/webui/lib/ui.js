// DevDeck Web UI – kleine UI-Bausteine: Escaping, Formatierung, Toasts, Modals.
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function fmtDate(iso) {
  if (!iso) return '–';
  try {
    const d = new Date(iso);
    return d.toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return iso;
  }
}

export function timeAgo(iso) {
  if (!iso) return '–';
  const diffMs = Date.now() - new Date(iso).getTime();
  const sec = Math.round(diffMs / 1000);
  if (sec < 60) return 'gerade eben';
  const min = Math.round(sec / 60);
  if (min < 60) return `vor ${min} Min.`;
  const h = Math.round(min / 60);
  if (h < 24) return `vor ${h} Std.`;
  const d = Math.round(h / 24);
  return `vor ${d} Tag(en)`;
}

/** Badge-Klasse je nach semantischem Status wählen. */
export function badgeClass(kind) {
  const map = {
    ok: 'ok', ready: 'ok', online: 'ok', success: 'ok', done: 'ok', active: 'ok', closed: 'ok',
    warn: 'warn', warning: 'warn', pending: 'warn', queued: 'warn', provisioning: 'warn', in_progress: 'warn',
    bad: 'bad', blocked: 'bad', failed: 'bad', denied: 'bad', revoked: 'bad', offline: 'bad', cancelled: 'bad',
  };
  return map[String(kind).toLowerCase()] ?? '';
}

export function badge(text, kind) {
  const cls = badgeClass(kind ?? text);
  return `<span class="badge ${cls}">${esc(text)}</span>`;
}

// ---------- Toasts ----------
let toastRoot = null;
export function toast(message, variant = 'info') {
  if (!toastRoot) toastRoot = document.getElementById('toast-root');
  if (!toastRoot) return;
  const el = document.createElement('div');
  el.className = `toast ${variant === 'error' ? 'danger' : variant === 'success' ? 'ok' : ''}`;
  el.textContent = message;
  toastRoot.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

// ---------- Ansicht auffrischen ----------
const refreshTimers = new WeakMap();
/**
 * Ansicht `el` nach `ms` neu laden, solange sie noch angezeigt wird. Je Ansicht läuft höchstens ein Timer
 * (ein neuer Aufruf ersetzt den alten); bei offenem Dialog wird später erneut versucht.
 */
export function refreshLater(el, reload, ms) {
  clearTimeout(refreshTimers.get(el));
  refreshTimers.set(el, setTimeout(async () => {
    if (!el.isConnected) return;
    if (document.querySelector('.modal')) { refreshLater(el, reload, ms); return; }
    try {
      await reload();
    } catch {
      if (el.isConnected) refreshLater(el, reload, ms); // z. B. Server startet gerade neu
    }
  }, ms));
}

// ---------- Modal ----------
let modalRoot = null;
let openDialog = null;
export function closeModal() {
  if (!modalRoot) modalRoot = document.getElementById('modal-root');
  const dialog = openDialog;
  openDialog = null;
  if (dialog) document.removeEventListener('keydown', dialog.onKey);
  if (modalRoot) modalRoot.innerHTML = '';
  dialog?.onClose?.();
}

/**
 * Modal mit beliebigem Inner-HTML öffnen. `onMount(root)` kann Listener registrieren.
 * ESC und Klick auf Backdrop schließen das Modal; `onClose` läuft bei jedem Schließen (auch wenn ein anderes Modal es ersetzt).
 */
export function openModal(innerHtml, onMount, onClose) {
  closeModal();
  if (!modalRoot) return;
  modalRoot.innerHTML = `<div class="modal-backdrop" id="modal-backdrop"><div class="modal" role="dialog" aria-modal="true">${innerHtml}</div></div>`;
  const backdrop = $('#modal-backdrop', modalRoot);
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeModal(); });
  const onKey = (e) => { if (e.key === 'Escape') closeModal(); };
  document.addEventListener('keydown', onKey);
  openDialog = { onKey, onClose };
  if (onMount) onMount($('.modal', modalRoot));
}

/** Bestätigungsdialog für destruktive Aktionen (Server erwartet `confirm:true`). Schließen ohne Auswahl zählt als „Abbrechen“. */
export function confirmModal({ title, message, confirmLabel = 'Bestätigen', danger = true }) {
  return new Promise((resolve) => {
    openModal(`
      <h2>${esc(title)}</h2>
      <p class="muted">${esc(message)}</p>
      <div class="modal-actions">
        <button class="btn ghost" id="modal-cancel" type="button">Abbrechen</button>
        <button class="btn ${danger ? 'danger' : ''}" id="modal-confirm" type="button">${esc(confirmLabel)}</button>
      </div>
    `, (root) => {
      $('#modal-cancel', root).addEventListener('click', closeModal);
      $('#modal-confirm', root).addEventListener('click', () => { resolve(true); closeModal(); });
    }, () => resolve(false));
  });
}

/**
 * Absenden eines Formulars im Modal. Mit `onSubmit(res)` bleibt der Dialog offen, bis es gelingt: Ein Fehler erscheint im Formular,
 * danach kann korrigiert und erneut gesendet werden. Während des Sendens ist der Knopf gesperrt. Ohne `onSubmit` liefert `resolve` sofort.
 */
export function bindModalForm(form, root, { read = () => Object.fromEntries(new FormData(form)), onSubmit, resolve }) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const button = form.querySelector('button[type=submit]');
    if (button?.disabled) return;
    const res = { data: read(), form, root };
    if (!onSubmit) { resolve(res); return; }
    if (button) button.disabled = true;
    setModalError(root, '');
    try {
      await onSubmit(res);
      resolve(res);
      if (root.isConnected) closeModal(); // nicht schließen, wenn onSubmit schon einen anderen Dialog geöffnet hat
    } catch (err) {
      setModalError(root, err.message);
    } finally {
      if (button) button.disabled = false;
    }
  });
}

/** Generisches Form-Modal: Felder als HTML übergeben; Promise liefert { data, form, root } oder null (abgebrochen). `onSubmit`: siehe `bindModalForm`. */
export function formModal({ title, bodyHtml, submitLabel = 'Speichern', onSubmit }) {
  return new Promise((resolve) => {
    openModal(`
      <h2>${esc(title)}</h2>
      <form id="modal-form" class="stack">
        ${bodyHtml}
        <p class="error" id="modal-error"></p>
        <div class="modal-actions">
          <button class="btn ghost" type="button" id="modal-cancel">Abbrechen</button>
          <button class="btn" type="submit">${esc(submitLabel)}</button>
        </div>
      </form>
    `, (root) => {
      $('#modal-cancel', root).addEventListener('click', closeModal);
      bindModalForm($('#modal-form', root), root, { onSubmit, resolve });
    }, () => resolve(null));
  });
}

export function setModalError(root, message) {
  const el = $('#modal-error', root);
  if (el) el.textContent = message;
}
