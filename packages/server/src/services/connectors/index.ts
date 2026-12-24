import { githubConnector } from './github.js';
import { supabaseConnector } from './supabase.js';
import { vercelConnector } from './vercel.js';
import type { Connector } from './types.js';

/** Registry. Weitere Dienste (GitLab, Brevo, …) kommen hier als weiterer Eintrag dazu. */
const CONNECTORS: Connector[] = [githubConnector, vercelConnector, supabaseConnector];

export function listConnectors(): Connector[] {
  return CONNECTORS;
}

export function getConnector(type: string): Connector | undefined {
  return CONNECTORS.find((c) => c.type === type);
}

export type { Connector, ConnectorCheckResult, ConnectorLive } from './types.js';
