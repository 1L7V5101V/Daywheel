export interface Reminder {
 type: 'notification.reminder'; reminder_type: string; title: string; body: string; target_path: string; timestamp: string;
 reminder_id?: string; event_id?: string; occurrence_date?: string; snooze_options?: number[];
}
export type RealtimeCache = { invalidateQueries: (filters: { queryKey: readonly string[]; refetchType?: 'active' }) => unknown };
type Cache = RealtimeCache;
/** Native events carry parsed JSON; browser WebSocket messages carry strings. */
export function feedRealtimeEvent(event: unknown, cache: RealtimeCache, onReminder: (reminder: Reminder) => void): boolean {
 try { return handleRealtimeMessage(typeof event === 'string' ? event : JSON.stringify(event), cache, onReminder); }
 catch { return false; }
}
const modules: Record<string, string> = { timewheel: 'timewheel', todo: 'todos', journal: 'journal', calendar: 'calendar', settings: 'settings' };
export function websocketUrl(location: Pick<Location, 'protocol' | 'host'>): string {
 return `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/api/v1/ws`;
}
export function reconnectDelay(attempt: number): number { return Math.min(30_000, 1000 * 2 ** Math.min(Math.max(0, attempt), 5)); }
export function reminderPath(path: string): string { return path.startsWith('/') && !path.startsWith('//') && !path.includes('\\') ? path : '/timewheel'; }
export function handleRealtimeMessage(raw: string, cache: Cache, onReminder: (reminder: Reminder) => void): boolean {
 let event; try { event = JSON.parse(raw); } catch { return false; }
 if (!event || typeof event !== 'object') return false;
 if (event.type === 'pong') return true;
 if (event.type === 'sync.changed' && typeof event.module === 'string' && Object.hasOwn(modules, event.module)) {
  void cache.invalidateQueries({ queryKey: [modules[event.module]] });
 }
 if (event.type === 'notification.reminder' && ['reminder_type','title','body','target_path','timestamp'].every(key => typeof event[key] === 'string')) {
  const reminder: Reminder = { type: event.type, reminder_type: event.reminder_type, title: event.title, body: event.body, target_path: event.target_path, timestamp: event.timestamp };
  for (const key of ['reminder_id', 'event_id', 'occurrence_date'] as const) if (typeof event[key] === 'string') reminder[key] = event[key];
  if (Array.isArray(event.snooze_options)) {
   const options = [...new Set<number>(event.snooze_options.filter((minutes: unknown): minutes is number => typeof minutes === 'number' && Number.isInteger(minutes) && minutes > 0))];
   if (options.length) reminder.snooze_options = options;
  }
  onReminder(reminder);
 }
 return false;
}
export function connectRealtime(cache: Cache, onReminder: (reminder: Reminder) => void, onUnauthorized: () => void, url?: string): () => void {
 let socket: WebSocket | undefined;
 let stopped = false, attempt = 0, opened = false, awaitingPong = false;
 let retry: ReturnType<typeof setTimeout> | undefined;
 let heartbeat: ReturnType<typeof setInterval> | undefined;
 const schedule = () => { if (!stopped) retry = setTimeout(connect, reconnectDelay(attempt++)); };
 const connect = () => {
  if (stopped) return;
  try { socket = new WebSocket(url ?? websocketUrl(window.location)); } catch { schedule(); return; }
  const current = socket;
  current.onopen = () => {
   if (stopped) return;
   attempt = 0; awaitingPong = false;
   if (opened) Object.values(modules).forEach(key => void cache.invalidateQueries({ queryKey: [key], refetchType: 'active' }));
   opened = true;
   heartbeat = setInterval(() => {
    if (awaitingPong) { current.close(); return; }
    awaitingPong = true; current.send(JSON.stringify({ type: 'ping' }));
   }, 30_000);
  };
  current.onmessage = message => { if (!stopped && handleRealtimeMessage(message.data, cache, onReminder)) awaitingPong = false; };
  current.onerror = () => current.close();
  current.onclose = event => {
   clearInterval(heartbeat);
   if (stopped) return;
   if (event.code === 4401) { stopped = true; onUnauthorized(); return; }
   schedule();
  };
 };
 connect();
 return () => { stopped = true; clearTimeout(retry); clearInterval(heartbeat); if (socket) { socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null; socket.close(); } };
}
