/** Status of the local voice engine, as the route / IPC report it (client-safe). */
export interface VoiceStatusInfo {
  ready: boolean;
  engine: string;
  python: string | null;
  device?: string;
  reason?: string;
  setupCommand: string;
}
