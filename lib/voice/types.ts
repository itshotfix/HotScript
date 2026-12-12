/** Status of the local voice engine, as the route / IPC report it (client-safe). */
export interface VoiceStatusInfo {
  ready: boolean;
  engine: string;
  python: string | null;
  device?: string;
  reason?: string;
  setupCommand: string;
  /** The app can install the engine itself (bundled setup script found). */
  canInstall?: boolean;
  /** An in-app install is running. */
  installing?: boolean;
  /** Why the last in-app install failed. */
  installError?: string;
}
