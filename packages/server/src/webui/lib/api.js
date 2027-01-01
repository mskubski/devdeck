// DevDeck Web UI – zentraler API-Client + globaler Zustand.
export const state = { user: null, memberships: [] };

let checkingSession = false;
/** 401 heißt nicht immer „abgemeldet“ (z. B. abgelaufenes GitHub-Token): erst die eigene Sitzung prüfen, dann zur Anmeldung wechseln. */
async function checkSession() {
  if (checkingSession || !state.user) return;
  checkingSession = true;
  try {
    const me = await fetch('/api/auth/me', { credentials: 'same-origin' });
    if (me.status === 401 && state.user) document.dispatchEvent(new CustomEvent('devdeck:session-expired'));
  } catch { /* Server nicht erreichbar: angemeldet lassen */ } finally {
    checkingSession = false;
  }
}

export async function api(path, options = {}) {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  let body = null;
  try { body = await res.json(); } catch { /* leerer Body (z. B. 204) */ }
  if (!res.ok) {
    // Die Oberfläche kommt frisch von der Platte, der laufende Server kann kurz noch der alte sein
    const message = body?.error?.message === 'API-Endpunkt nicht gefunden'
      ? 'Der Server läuft noch mit dem vorherigen Stand. Nach einem Update startet er in wenigen Minuten von selbst neu – sonst unter System → „Server aktualisieren“.'
      : body?.error?.message || `HTTP ${res.status}`;
    const err = new Error(message);
    err.code = body?.error?.code;
    err.status = res.status;
    if (res.status === 401) void checkSession();
    throw err;
  }
  return body?.data;
}

export const get = (path) => api(path);
export const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body ?? {}) });
export const put = (path, body) => api(path, { method: 'PUT', body: JSON.stringify(body ?? {}) });
export const patch = (path, body) => api(path, { method: 'PATCH', body: JSON.stringify(body ?? {}) });
export const del = (path, body) => api(path, { method: 'DELETE', body: body ? JSON.stringify(body) : undefined });
