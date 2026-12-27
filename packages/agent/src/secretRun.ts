import type { SecretsFetchResponse } from '@devdeck/shared';
import { AppError } from '@devdeck/shared';
import type { ServerClient } from './client.js';

/** Secrets des Projekts, zu dem `dir` gehört, nur für einen Prozess abrufen (nie auf die Platte). Umfang bestimmt die Freigabe in DevDeck. */
export async function fetchRunSecrets(client: ServerClient, dir: string): Promise<{ environment: string; env: Record<string, string> }> {
  const res = await client.request<SecretsFetchResponse>('POST', '/api/agent/secrets/fetch', { body: { local_path: dir, purpose: 'run' } });
  if (res.status !== 200 || !res.data) throw new AppError(res.status === 404 ? 'NOT_FOUND' : 'SECRET_UNAVAILABLE', res.error?.message ?? `Secrets nicht abrufbar (HTTP ${res.status})`);
  return { environment: res.data.environment, env: res.data.env ?? {} };
}
