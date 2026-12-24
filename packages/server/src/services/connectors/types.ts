/**
 * Konnektor-Interface (Phase J). Ein Konnektor spricht EINEN externen Dienst an.
 * Zugangsdaten kommen ausschließlich aus dem Vault und verlassen den Server nie.
 */
export interface ConnectorCheckResult {
  ok: boolean;
  /** Kurze, nicht-sensible Zusammenfassung für UI und Audit. */
  message: string;
  /** Dienstspezifische Statusdaten (keine Credentials). */
  details?: Record<string, unknown>;
  /** Live-Daten zur Anzeige (Tab Integrationen, Architektur-Karte) */
  live?: ConnectorLive;
}

export interface ConnectorLive {
  state: 'ok' | 'warn' | 'bad' | 'unknown';
  /** Das Wichtigste zuerst: Die Architektur-Karte zeigt die ersten drei Werte */
  facts: Array<{ label: string; value: string }>;
}

export interface ConnectorField {
  key: string;
  label: string;
  placeholder?: string;
  optional?: boolean;
}

export interface Connector {
  type: string;
  label: string;
  /** Nicht-geheime Konfigurationsfelder (z. B. Repo-Name). */
  fields: ConnectorField[];
  /** Welches Token wird gebraucht (Hinweis im Dialog) */
  tokenHint?: string;
  /** Komponente der Architektur-Karte, zu der die Live-Daten gehören; solche Konnektoren werden regelmäßig abgefragt */
  arch?: { key: string; kind: 'hosting' | 'database' };
  /** Normalisiert/validiert die Konfiguration; wirft Error mit Klartext bei Fehlern. */
  validateConfig(config: Record<string, unknown>): Record<string, string>;
  /** Verbindung + Status prüfen. Darf nie Credentials in message/details zurückgeben. */
  check(args: {
    config: Record<string, string>;
    credential: string;
    fetch: typeof fetch;
  }): Promise<ConnectorCheckResult>;
}
