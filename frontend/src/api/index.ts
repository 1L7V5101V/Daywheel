import { http } from './client';
import type { AuthStatus, User, LoginResult, Settings, Session, Token, TokenInput } from './types';
export const api = {
 status: () => http<AuthStatus>('/auth/status'),
 setup: (body: { username: string; password: string; primary_timezone: string }) => http<User>('/auth/setup','POST',body),
 login: (body: { username: string; password: string; remember_me: boolean }) => http<LoginResult>('/auth/login','POST',body),
 loginTotp: (totp_challenge_token: string, code: string) => http<{ user: User }>('/auth/login/totp','POST',{totp_challenge_token,code}),
 logout: () => http<void>('/auth/logout','POST'),
 password: (old_password: string, new_password: string) => http<void>('/auth/password','POST',{old_password,new_password}),
 totpSetup: () => http<{ secret: string; otpauth_uri: string }>('/auth/totp/setup','POST'),
 totpEnable: (code: string) => http<void>('/auth/totp/enable','POST',{code}),
 totpDisable: (password: string) => http<void>('/auth/totp/disable','POST',{password}),
 sessions: () => http<Session[]>('/auth/sessions'),
 revokeSession: (id: string) => http<void>('/auth/sessions/'+encodeURIComponent(id),'DELETE'),
 tokens: () => http<Token[]>('/tokens'),
 createToken: (body: TokenInput) => http<Token & { token: string }>('/tokens','POST',body),
 revokeToken: (id: string) => http<void>('/tokens/'+encodeURIComponent(id),'DELETE'),
 settings: () => http<Settings>('/settings'),
 patchSettings: (body: Partial<Pick<Settings,'theme' | 'primary_timezone'>>) => http<Settings>('/settings','PATCH',body),
};
