import { resetApiTransport, setApiTransport } from '../api/client';
import { defaultStorage, type StorageLike } from './offlineQueue';
import type { Reminder } from '../api/realtime';
import type { Rect, Size } from './floatingCardModel';

export type DesktopWindowMode = 'display' | 'interactive';
export interface DesktopState {
 serverUrl: string;
 mode: DesktopWindowMode;
 opacity: number;
 alwaysOnTop: boolean;
 autostart: boolean;
 shortcut: string;
 shortcutError?: string;
 connectionStatus: 'connected' | 'connecting' | 'offline';
}
export interface DesktopEvents {
 'daywheel://mode-changed': { mode: DesktopWindowMode };
 'daywheel://state-changed': DesktopState;
 'daywheel://native-error': { message: string };
 'daywheel://hover-fade': { faded: boolean };
 'daywheel://temp-interactive': { active: boolean };
 'daywheel://card-pointer': { inside: boolean; x: number; y: number };
 'daywheel://realtime': unknown;
 'daywheel://connection': { status: DesktopState['connectionStatus'] };
 'daywheel://unauthorized': unknown;
}
export interface ApiRequest { path: string; method: string; headers?: Record<string, string>; body?: string }
export interface ApiReply { status: number; headers?: Record<string, string>; body?: string | null }
type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
type Unlisten = () => void;
type NativeEvent = { payload: unknown; event: string; id: number };
interface TauriInternals { invoke: Invoke; transformCallback?: (callback: (event: NativeEvent) => void) => number; unregisterCallback?: (id: number) => void }
type HostWindow = Window & {
 __TAURI_INTERNALS__?: TauriInternals;
 __TAURI__?: { core?: { invoke: Invoke }; event?: { listen: (event: string, callback: (event: NativeEvent) => void) => Promise<Unlisten> } };
};
export function defaultDesktopServerUrl(): string {
 const raw = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env?.VITE_DAYWHEEL_DEFAULT_SERVER_URL ?? '';
 try { return normalizeServerUrl(raw); } catch { return ''; }
}
export function normalizeServerUrl(value: string): string {
 if (!value.trim()) return '';
 const url = new URL(value.trim());
 if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('请输入 http:// 或 https:// 服务器地址');
 return url.toString().replace(/\/+$/, '');
}
export function desktopWebsocketUrl(serverUrl: string, pageOrigin: string): string {
 const url = new URL(`${serverUrl || pageOrigin}/api/v1/ws`);
 url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
 return url.toString();
}
/** Local development serves pages through Vite, while the API may use port 8000. */
export function desktopWebUrl(serverUrl: string, pageOrigin: string, path: string): string {
 const safe = path.startsWith('/') && !path.startsWith('//') && !/[\\\s#]/.test(path) && !path.split('?')[0].split('/').some(part => /^(\.|%2e){1,2}$/i.test(part) || /%2f|%5c|%25/i.test(part)) ? path : '/timewheel';
 const server = normalizeServerUrl(serverUrl || pageOrigin);
 const base = new URL(server);
 const local = (url: URL) => ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
 try {
  const page = new URL(pageOrigin);
  if (local(base) && base.port === '8000' && base.pathname === '/' && local(page) && ['http:', 'https:'].includes(page.protocol) && page.port !== '8000') { page.hostname = base.hostname; return page.origin + safe; }
 } catch { /* Packaged native origins use the configured public server. */ }
 return server + safe;
}
export function createDesktopBridge(options: {
 storage?: StorageLike;
 invoke?: Invoke;
 requestHandler?: (request: ApiRequest, state: DesktopState) => Promise<Response | ApiReply>;
} = {}) {
 const host = typeof window === 'undefined' ? undefined : window as HostWindow;
 const internals = host?.__TAURI_INTERNALS__;
 const invoke = options.invoke ?? internals?.invoke ?? host?.__TAURI__?.core?.invoke;
 const storage = options.storage ?? defaultStorage();
 const key = 'daywheel.desktop.preferences.v1';
 let saved: Partial<DesktopState> = {};
 try { saved = JSON.parse(storage.getItem(key) ?? '{}'); } catch { /* first run */ }
 let state: DesktopState = { mode: 'interactive', opacity: .88, alwaysOnTop: false, autostart: false, shortcut: 'Ctrl+Shift+D', ...saved, serverUrl: saved.serverUrl || defaultDesktopServerUrl(), connectionStatus: 'connecting' };
 const listeners = new Map<string, Set<(payload: unknown) => void>>();
 const applyEvent = (event: string, payload: unknown) => {
  if (event === 'daywheel://state-changed') state = { ...(payload as DesktopState) };
  if (event === 'daywheel://mode-changed') state = { ...state, mode: (payload as DesktopEvents['daywheel://mode-changed']).mode };
  if (event === 'daywheel://connection') state = { ...state, connectionStatus: (payload as DesktopEvents['daywheel://connection']).status };
 };
 const emit = <K extends keyof DesktopEvents>(event: K, payload: DesktopEvents[K]) => {
  applyEvent(event, payload);
  listeners.get(event)?.forEach(callback => callback(payload));
 };
 const update = (patch: Partial<DesktopState>) => {
  state = { ...state, ...patch };
  storage.setItem(key, JSON.stringify(state));
  return { ...state };
 };
 async function change(command: string, args: Record<string, unknown>, patch: Partial<DesktopState>) {
  const result = invoke ? await invoke<DesktopState | null>(command, args) : null;
  return update(result ? { ...result, shortcutError: result.shortcutError } : patch);
 }
 async function listen<K extends keyof DesktopEvents>(event: K, callback: (payload: DesktopEvents[K]) => void): Promise<Unlisten> {
  const cb = (payload: unknown) => { applyEvent(event, payload); callback(payload as DesktopEvents[K]); };
  if (invoke && host?.__TAURI__?.event?.listen) return host.__TAURI__.event.listen(event, e => cb(e.payload));
  if (invoke && internals?.transformCallback) {
   const handler = internals.transformCallback(e => cb(e.payload));
   let eventId: number;
   try { eventId = await invoke<number>('plugin:event|listen', { event, target: { kind: 'Any' }, handler }); }
   catch (error) { internals.unregisterCallback?.(handler); throw error; }
   return () => { void invoke('plugin:event|unlisten', { event, eventId }).catch(() => {}); internals.unregisterCallback?.(handler); };
  }
  const set = listeners.get(event) ?? new Set();
  set.add(cb); listeners.set(event, set);
  const browserEvent = (e: Event) => cb((e as CustomEvent).detail);
  host?.addEventListener(event, browserEvent);
  return () => { set.delete(cb); host?.removeEventListener(event, browserEvent); };
 }
 return {
  isNative: !!invoke,
  emit,
  listen,
  async apiRequest(request: ApiRequest): Promise<Response> {
   if (!request.path.startsWith('/') || request.path.startsWith('//') || request.path.includes('\\')) throw new TypeError('Invalid API path');
   let reply: Response | ApiReply;
   try {
    if (options.requestHandler) reply = await options.requestHandler(request, state);
    else if (invoke) reply = await invoke<ApiReply>('api_request', { request });
    else reply = await fetch(`${state.serverUrl}/api/v1${request.path}`, { method: request.method, body: request.body, headers: request.headers, credentials: 'include', cache: 'no-store' });
   } catch { throw new TypeError('Desktop network request failed'); }
   if (reply instanceof Response) { if (reply.status === 0) throw new TypeError('Desktop network request failed'); return reply; }
   if (!reply || reply.status === 0) throw new TypeError('Desktop network request failed');
   return new Response([204, 205, 304].includes(reply.status) ? null : reply.body ?? null, { status: reply.status, headers: reply.headers });
  },
  async getDesktopState() { if (invoke) state = { ...state, shortcutError: undefined, ...await invoke<DesktopState>('get_desktop_state') }; return { ...state }; },
  async setServerUrl(serverUrl: string) { return change('set_server_url', { serverUrl: normalizeServerUrl(serverUrl) }, { serverUrl: normalizeServerUrl(serverUrl) }); },
  async setWindowMode(mode: DesktopWindowMode) { const next = await change('set_window_mode', { mode }, { mode }); if (!invoke) emit('daywheel://mode-changed', { mode }); return next; },
  setOpacity: (opacity: number) => change('set_opacity', { opacity: Math.min(1, Math.max(.35, opacity)) }, { opacity: Math.min(1, Math.max(.35, opacity)) }),
  setAlwaysOnTop: (alwaysOnTop: boolean) => change('set_always_on_top', { alwaysOnTop }, { alwaysOnTop }),
  setAutostart: (autostart: boolean) => change('set_autostart', { autostart }, { autostart }),
  async openWebUrl(path = '/timewheel') {
   const origin = host?.location.origin ?? state.serverUrl;
   const url = desktopWebUrl(state.serverUrl, origin, path);
   if (invoke) await invoke('plugin:opener|open_url', { url, with: null });
   else host?.open(url, '_blank', 'noopener,noreferrer');
  },
  async startDragging() { if (invoke) await invoke('start_dragging'); },
  // Native hosts expose a work-area viewport with native passthrough outside the card hit areas.
  // Browser preview uses the same FSM without changing native mouse routing.
  async initializeCardSurface() {
   if (!invoke) throw new Error('Native card surface is unavailable');
   return invoke<{ viewport: Size; card: Rect }>('initialize_card_surface', { pixelRatio: host?.devicePixelRatio ?? 1 });
  },
  async refreshCardViewport() { return invoke!<Size>('refresh_card_viewport', { pixelRatio: host?.devicePixelRatio ?? 1 }); },
  async setCardRegions(regions: Rect[], dragging: boolean) { if (invoke) await invoke('set_card_regions', { regions, dragging }); },
  async captureCardBackdrop(rect: Rect, force = false): Promise<ArrayBuffer> {
   const frame = await invoke!<ArrayBuffer | number[]>('capture_card_backdrop', { rect, pixelRatio: host?.devicePixelRatio ?? 1, force });
   if (frame instanceof ArrayBuffer) return frame;
   if (Array.isArray(frame) || ArrayBuffer.isView(frame)) return new Uint8Array(frame as number[]).buffer;
   throw new TypeError(`Unsupported backdrop frame: ${Object.prototype.toString.call(frame)}`);
  },
  async saveCardPosition(rect: Rect) { if (invoke) await invoke('save_card_position', { rect }); },
  async wsReconnect() { if (invoke) await invoke('ws_reconnect'); },
  async notifyReminder(reminder: Reminder) { if (invoke) await invoke('notify_reminder', { reminder }); },
  async clearSession() { if (invoke) await invoke('clear_session'); },
 };
}
export type DesktopBridge = ReturnType<typeof createDesktopBridge>;
export function installDesktopTransport(bridge: Pick<DesktopBridge, 'apiRequest'>): () => void {
 setApiTransport(async (url, init) => {
  if (!url.startsWith('/api/v1/')) throw new TypeError('Invalid API URL');
  try { return await bridge.apiRequest({ path: url.slice('/api/v1'.length), method: init.method ?? 'GET', headers: Object.fromEntries(new Headers(init.headers)), body: typeof init.body === 'string' ? init.body : undefined }); }
  catch { throw new TypeError('Desktop network request failed'); }
 });
 return resetApiTransport;
}
