import type { GitProvider } from './gitHosts.js';
import type { Environment, ProjectRole } from './roles.js';
import type { WorkspaceStatus } from './types.js';

/** Wie die Secrets eines Projekts auf eine Maschine kommen. */
export const SECRET_MODES = ['env', 'credentials', 'env_credentials', 'on_demand', 'none'] as const;
export type SecretMode = (typeof SECRET_MODES)[number];

export function isSecretMode(value: unknown): value is SecretMode {
  return typeof value === 'string' && (SECRET_MODES as readonly string[]).includes(value);
}

export const writesEnvFile = (mode: SecretMode | null): boolean => mode === null || mode === 'env' || mode === 'env_credentials';
export const writesCredentialsFile = (mode: SecretMode | null): boolean => mode === 'credentials' || mode === 'env_credentials';
export const writesSecretFiles = (mode: SecretMode | null): boolean => writesEnvFile(mode) || writesCredentialsFile(mode);

/** Zustand der Secret-Dateien, wie ihn der Agent zuletzt gemeldet hat (nie Werte). */
export interface SecretDeliveryState {
  at: string;
  files: string[];
  /** Nicht angefasste Dateien mit Begründung */
  conflicts: Array<{ file: string; reason: string }>;
  /** Woher Git seine Zugangsdaten nimmt */
  git: 'own' | 'devdeck' | 'none' | null;
}

/** Antwort von `/api/agent/secrets/fetch`. */
export interface SecretsFetchResponse {
  mode: SecretMode | null;
  environment: Environment;
  revision: string;
  env: Record<string, string>;
  files: Array<{ target_path: string; content_base64: string }>;
  /** Gesetzt, wenn Git auf dieser Maschine das Token aus DevDeck nutzen darf */
  git: { repo_url: string } | null;
}

export interface MachineWorkspaceDto {
  id: string;
  local_path: string;
  branch: string | null;
  status: WorkspaceStatus;
  last_sync_at: string | null;
  secret_mode: SecretMode | null;
  secret_environment: Environment;
  git_access: boolean;
  secrets_state: SecretDeliveryState | null;
  /** Letzter Einrichtungs-Auftrag */
  setup: { id: string; status: string; error: string | null } | null;
}

/** Eine Zeile im Tab „Projekte“ einer Maschine. */
export interface MachineProjectDto {
  id: string;
  name: string;
  slug: string;
  role: ProjectRole;
  repo_remote: string | null;
  default_branch: string | null;
  /** Hat das Projekt einen GitHub-/GitLab-Konnektor für sein Repository? */
  has_git_token: boolean;
  git_provider: GitProvider | null;
  secret_counts: Record<Environment, number>;
  /** Hat der Besitzer der Maschine Zugriff auf das Projekt? */
  owner_has_access: boolean;
  workspaces: MachineWorkspaceDto[];
}
