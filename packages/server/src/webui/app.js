/* DevDeck Web UI – Einstiegspunkt: Auth, Routing, Shell (Entscheidung A8: Vanilla JS, ES-Module). */
import { api, get, state } from './lib/api.js';
import { $, closeModal, esc } from './lib/ui.js';
import { icon } from './lib/icons.js';
import { renderDashboard } from './views/dashboard.js';
import { renderProjects } from './views/projects.js';
import { renderProjectDetail } from './views/projectDetail.js';
import { renderMachines } from './views/machines.js';
import { renderMachineDetail } from './views/machineDetail.js';
import { renderUsers } from './views/users.js';
import { renderAudit } from './views/audit.js';
import { renderSystem } from './views/system.js';
import { renderBackups } from './views/backups.js';
import { renderAlerts } from './views/alerts.js';
import { renderHelp } from './views/help.js';
import { renderMonitoring } from './views/monitoring.js';

const NAV = [
  { hash: '#/dashboard', icon: 'dashboard', label: 'Dashboard', match: (h) => h.startsWith('#/dashboard') },
  { hash: '#/projects', icon: 'folder', label: 'Projekte', match: (h) => h.startsWith('#/projects') },
  { hash: '#/machines', icon: 'monitor', label: 'Maschinen', match: (h) => h.startsWith('#/machines') },
  { hash: '#/monitoring', icon: 'activity', label: 'Monitoring', match: (h) => h.startsWith('#/monitoring') },
  { hash: '#/alerts', icon: 'bell', label: 'Alarme', match: (h) => h.startsWith('#/alerts'), adminOnly: true },
  { hash: '#/users', icon: 'users', label: 'Benutzer', match: (h) => h.startsWith('#/users'), adminOnly: true },
  { hash: '#/backups', icon: 'database', label: 'Backups', match: (h) => h.startsWith('#/backups'), adminOnly: true },
  { hash: '#/system', icon: 'layers', label: 'System', match: (h) => h.startsWith('#/system'), adminOnly: true },
  { hash: '#/audit', icon: 'history', label: 'Audit-Log', match: (h) => h.startsWith('#/audit') },
  { hash: '#/help', icon: 'help', label: 'Hilfe', match: (h) => h.startsWith('#/help') },
];

function currentTheme() {
  return document.documentElement.getAttribute('data-theme')
    ?? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
}

/** Theme-Button zeigt das Ziel: im Dark Mode die Sonne, im Light Mode den Mond. */
function renderThemeToggle() {
  const dark = currentTheme() === 'dark';
  $('#theme-toggle').innerHTML = `${icon(dark ? 'sun' : 'moon', { size: 16 })}<span>${dark ? 'Hell' : 'Dunkel'}</span>`;
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem('devdeck-theme', theme);
  renderThemeToggle();
}

/** Statische Shell-Elemente aus index.html mit Icons versehen. */
function decorateShell() {
  for (const el of document.querySelectorAll('.brand .dot')) el.outerHTML = icon('layers', { size: 20, cls: 'accent' });
  $('#menu-toggle').innerHTML = icon('menu', { size: 20 });
  $('#logout').innerHTML = `${icon('logout', { size: 16 })}<span>Abmelden</span>`;
  renderThemeToggle();
}

function initTheme() {
  const saved = localStorage.getItem('devdeck-theme');
  if (saved) applyTheme(saved);
  decorateShell();
}

function renderNav() {
  const hash = location.hash || '#/dashboard';
  const items = NAV.filter((n) => !n.adminOnly || state.user?.system_role === 'admin');
  $('#nav').innerHTML = items.map((n) => `
    <a class="nav-item ${n.match(hash) ? 'active' : ''}" href="${n.hash}">
      ${icon(n.icon)}<span>${n.label}</span>
    </a>`).join('');
}

/** Kopfleiste: Maschinen mit ausstehenden sicherheitsrelevanten Updates (Klick öffnet die Liste, Eintrag führt zum Tab „Patches“). */
async function refreshSecurityAlert() {
  const box = $('#sec-alert');
  if (!box || !state.user) return;
  let list = [];
  try {
    list = await get('/api/machines/security-summary');
  } catch {
    return; // Anzeige ist nur ein Hinweis – Fehler nicht melden
  }
  if (!list.length) {
    box.classList.add('hidden');
    box.innerHTML = '';
    return;
  }
  const critical = list.some((m) => m.critical > 0);
  const total = list.reduce((n, m) => n + m.security, 0);
  box.classList.remove('hidden');
  box.innerHTML = `
    <button type="button" class="sec-alert-btn ${critical ? 'bad' : 'warn'}" id="sec-alert-btn" aria-expanded="false"
      title="${total} sicherheitsrelevante Updates auf ${list.length} ${list.length === 1 ? 'Maschine' : 'Maschinen'} ausstehend">
      ${icon('shield-alert', { size: 18 })}<span>${list.length} ${list.length === 1 ? 'Maschine' : 'Maschinen'}: Sicherheitsupdates</span>
    </button>
    <div class="sec-alert-pop hidden" id="sec-alert-pop">
      ${list.map((m) => `<a class="sec-alert-row" href="#/machines/${esc(m.id)}?tab=patches">
        <span class="sec-alert-name">${esc(m.name)}</span>
        <span class="muted text-sm">${m.critical ? `${m.critical} kritisch · ` : ''}${m.security} sicherheitsrelevant${m.reboot_required ? ' · Neustart nötig' : ''}</span>
      </a>`).join('')}
    </div>`;
  const pop = $('#sec-alert-pop');
  $('#sec-alert-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    pop.classList.toggle('hidden');
    $('#sec-alert-btn').setAttribute('aria-expanded', String(!pop.classList.contains('hidden')));
  });
  pop.addEventListener('click', () => pop.classList.add('hidden'));
}
document.addEventListener('click', () => $('#sec-alert-pop')?.classList.add('hidden'));
document.addEventListener('devdeck:patches-changed', () => void refreshSecurityAlert());
setInterval(() => void refreshSecurityAlert(), 2 * 60_000);

function setBreadcrumb(current, parent, parentHref = '#/projects') { // Hrefs der Detailseiten bleiben bei den Listen
  $('#breadcrumb').innerHTML = parent
    ? `<a class="link muted-crumb" href="${parentHref}">${esc(parent)}</a><span class="sep">/</span>${esc(current)}`
    : esc(current);
}

function showLogin(msg = '') {
  $('#view-login').classList.remove('hidden');
  $('#view-app').classList.add('hidden');
  $('#loginerror').textContent = msg;
}

function showApp() {
  $('#view-login').classList.add('hidden');
  $('#view-app').classList.remove('hidden');
  const initials = (state.user.display_name || state.user.email).slice(0, 1).toUpperCase();
  $('#userinfo').innerHTML = `
    <div class="who"><b>${esc(state.user.display_name || state.user.email)}</b>${esc(state.user.system_role)}</div>
    <div class="avatar">${esc(initials)}</div>`;
}

async function boot() {
  initTheme();
  try {
    const me = await api('/api/auth/me');
    state.user = me.user;
    state.memberships = me.memberships;
    showApp();
    renderNav();
    void refreshSecurityAlert();
    route();
  } catch {
    showLogin();
  }
}

async function route() {
  if (!state.user) return showLogin();
  renderNav();
  const hash = (location.hash || '#/dashboard').replace(/^#\//, '');
  const [path, query] = hash.split('?');
  // Jede Navigation bekommt einen eigenen Behälter: Eine noch ladende oder sich auffrischende alte Seite kann die neue nicht überschreiben
  const content = document.createElement('div');
  $('#content').replaceChildren(content);
  const crumb = (...args) => { if (content.isConnected) setBreadcrumb(...args); };
  setBreadcrumb(NAV.find((n) => n.match(`#/${path}`))?.label ?? 'DevDeck');
  content.innerHTML = '<div class="stack"><div class="skeleton" style="width:40%"></div><div class="skeleton" style="width:90%"></div><div class="skeleton" style="width:70%"></div></div>';
  try {
    if (path === '' || path.startsWith('dashboard')) {
      await renderDashboard(content);
    } else if (path === 'projects') {
      await renderProjects(content);
    } else if (path.startsWith('projects/')) {
      await renderProjectDetail(content, path.slice('projects/'.length) + (query ? `?${query}` : ''), crumb);
    } else if (path.startsWith('machines/')) {
      await renderMachineDetail(content, path.slice('machines/'.length) + (query ? `?${query}` : ''), crumb);
    } else if (path.startsWith('machines')) {
      await renderMachines(content);
    } else if (path.startsWith('users')) {
      if (state.user.system_role !== 'admin') throw Object.assign(new Error('Nur für Administratoren'), { status: 403 });
      await renderUsers(content);
    } else if (path.startsWith('system')) {
      if (state.user.system_role !== 'admin') throw Object.assign(new Error('Nur für Administratoren'), { status: 403 });
      await renderSystem(content);
    } else if (path.startsWith('alerts')) {
      if (state.user.system_role !== 'admin') throw Object.assign(new Error('Nur für Administratoren'), { status: 403 });
      await renderAlerts(content);
    } else if (path.startsWith('backups')) {
      if (state.user.system_role !== 'admin') throw Object.assign(new Error('Nur für Administratoren'), { status: 403 });
      await renderBackups(content);
    } else if (path.startsWith('monitoring')) {
      await renderMonitoring(content);
    } else if (path.startsWith('audit')) {
      await renderAudit(content, query);
    } else if (path.startsWith('help')) {
      await renderHelp(content);
    } else {
      await renderProjects(content);
    }
  } catch (err) {
    content.innerHTML = `<div class="card"><p class="error">${esc(err.message)}</p></div>`;
  }
}

$('#loginform').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  try {
    const user = await api('/api/auth/login', { method: 'POST', body: JSON.stringify(Object.fromEntries(fd)) });
    state.user = user;
    const me = await api('/api/auth/me');
    state.memberships = me.memberships;
    e.target.reset(); // Passwort nicht im Formular stehen lassen
    showApp();
    void refreshSecurityAlert();
    const stay = resumeAfterLogin;
    resumeAfterLogin = false;
    if (stay || (location.hash || '#/dashboard') === '#/dashboard') route();
    else location.hash = '#/dashboard'; // löst route() aus
  } catch (err) {
    $('#loginerror').textContent = err.message;
  }
});

$('#logout').addEventListener('click', async () => {
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  leaveApp();
});

/** Abgemeldet: Dialog, Seite und Hinweise entfernen, damit nichts davon hinter der Anmeldung stehen bleibt. */
function leaveApp(msg = '') {
  state.user = null;
  closeModal();
  $('#content').replaceChildren();
  $('#sec-alert')?.classList.add('hidden');
  document.dispatchEvent(new CustomEvent('devdeck:logged-out'));
  showLogin(msg);
}

let resumeAfterLogin = false;
document.addEventListener('devdeck:session-expired', () => {
  resumeAfterLogin = true; // nach der Anmeldung auf derselben Seite weiter
  leaveApp('Deine Anmeldung ist abgelaufen. Bitte melde dich erneut an.');
});

$('#theme-toggle').addEventListener('click', () => {
  applyTheme(currentTheme() === 'dark' ? 'light' : 'dark');
});

$('#menu-toggle').addEventListener('click', () => {
  $('#sidebar').classList.toggle('open');
});

document.addEventListener('click', (e) => {
  if (e.target.closest('.nav-item')) $('#sidebar').classList.remove('open');
});

window.addEventListener('hashchange', route);
boot();
