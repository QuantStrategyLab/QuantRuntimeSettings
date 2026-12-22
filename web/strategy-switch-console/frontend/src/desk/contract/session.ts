import type { IsoTime } from "./types";

export interface DeskSession {
  authenticated: boolean;
  login: string | null;
  allowed: boolean;
  admin: boolean;
  /** Only on the short-lived verification session: it sees the pilot panel with every command disabled. */
  readonly_verify?: true;
  server_time: IsoTime;
  /** Additive backend display zone (IANA); absent on older payloads. */
  time_zone?: string;
}
