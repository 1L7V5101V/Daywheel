/** API dates are ISO-8601 UTC strings; numeric timestamps remain supported for older responses. */
export type ApiTimestamp = string | number;
export type Theme = 'light' | 'dark' | 'system';
export interface User { id: string; username: string; totp_enabled: number; created_at: ApiTimestamp; updated_at: ApiTimestamp }
export interface AuthStatus { initialized: boolean; user: User | null }
export type LoginResult = { totp_required: true; totp_challenge_token: string } | { totp_required: false; user: User };
export interface Settings { user_id: string; primary_timezone: string; theme: Theme; version: number; updated_at: ApiTimestamp; first_record_start_at: ApiTimestamp | null; timewheel_reminder_enabled: number; timewheel_reminder_interval_min: number; dnd_enabled: number; dnd_start_hhmm: string; dnd_end_hhmm: string; journal_reminder_enabled: number; journal_reminder_time_hhmm: string }
export interface Session { id: string; device_name: string; user_agent: string; ip_address: string; remember_me: number; expires_at: ApiTimestamp; last_seen_at: ApiTimestamp; created_at: ApiTimestamp; is_current: boolean }
export interface Token { id: string; name: string; scope: 'read' | 'write'; token_prefix: string; expires_at: ApiTimestamp | null; last_used_at: ApiTimestamp | null; revoked_at: ApiTimestamp | null; created_at: ApiTimestamp }
export interface TokenInput { name: string; scope: 'read' | 'write'; expires_at: string | null }

export type SettingsPatch = Partial<Pick<Settings, 'theme' | 'primary_timezone' | 'timewheel_reminder_interval_min' | 'dnd_start_hhmm' | 'dnd_end_hhmm' | 'journal_reminder_time_hhmm'>> & { timewheel_reminder_enabled?: boolean; dnd_enabled?: boolean; journal_reminder_enabled?: boolean };
