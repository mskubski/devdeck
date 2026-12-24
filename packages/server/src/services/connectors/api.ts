export interface ApiResult {
  /** 0 = nicht erreichbar */
  status: number;
  data: unknown;
}

/** Aufruf einer festen API-Domain mit Bearer-Token. Folgt keinen Weiterleitungen, damit das Token die Domain nie verlässt. */
export async function callApi(doFetch: typeof fetch, url: string, token: string, body?: unknown): Promise<ApiResult> {
  try {
    const res = await doFetch(url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'User-Agent': 'devdeck', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
    return { status: res.status, data: await res.json().catch(() => null) };
  } catch {
    return { status: 0, data: null };
  }
}

export const isOk = (r: ApiResult): boolean => r.status >= 200 && r.status < 300;
export const obj = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
export const list = (v: unknown): Array<Record<string, unknown>> => (Array.isArray(v) ? v.map(obj) : []);
export const str = (v: unknown): string | null => (typeof v === 'string' && v ? v.slice(0, 200) : null);

export function when(v: unknown): string | null {
  const d = new Date(typeof v === 'number' || typeof v === 'string' ? v : NaN);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });
}
