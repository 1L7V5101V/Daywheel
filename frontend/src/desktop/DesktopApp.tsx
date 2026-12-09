import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { api } from '../api';
import { connectRealtime, feedRealtimeEvent, type Reminder } from '../api/realtime';
import type { User } from '../api/types';
import { defaultStorage } from './offlineQueue';
import type { DesktopBridge, DesktopState } from './desktopBridge';
import { desktopWebsocketUrl } from './desktopBridge';
import DesktopLoginView from './DesktopLoginView';
import DesktopWheelWidget from './DesktopWheelWidget';
import DesktopTodoWidget from './DesktopTodoWidget';
import DesktopJournalWidget from './DesktopJournalWidget';
import DesktopSettingsPopover from './DesktopSettingsPopover';
import DesktopReminderToast from './DesktopReminderToast';
import { useDesktopData, journalDateAt } from './useDesktopData';
import { historyActionNotice } from './widgetModel';
import { desktopTimezoneScope } from '../lib/timezone';
import { useTheme } from '../lib/useTheme';
import MotionNav from '../components/shared/MotionNav';
import FloatingDesktopCard from './FloatingDesktopCard';
import { useContentMotion } from '../components/shared/motion';

const userKey = (server: string) => `daywheel.desktop.user:${server}`;
function Dashboard({ bridge, user, state, onState, onLogout, notice, now }: {
 bridge: DesktopBridge; user: User; state: DesktopState; onState: (value: DesktopState | ((old: DesktopState) => DesktopState)) => void; onLogout: () => void; notice: (message: string) => void; now: number;
}) {
 const offline = state.connectionStatus === 'offline';
 const [tab, setTab] = useState('时间轮');
 const panel = useRef<HTMLDivElement>(null);
 useContentMotion(panel, tab, ['时间轮', '待办', '日志'].indexOf(tab));
 const [settingsOpen, setSettingsOpen] = useState(false);
 const closeSettings = useCallback(() => setSettingsOpen(false), []);
 const [reminders, setReminders] = useState<(Reminder & { key: string })[]>([]);
 const onConnection = useCallback((connected: boolean) => onState(old => ({ ...old, connectionStatus: connected ? 'connected' : 'offline' })), [onState]);
 const data = useDesktopData({ user, serverUrl: state.serverUrl, offline, onConnection, notice, now });
 useTheme(data.snapshot?.settings.theme ?? 'system');
 const syncRef = useRef(data.sync); syncRef.current = data.sync;
 const open = useCallback((path: string) => { void bridge.openWebUrl(path).catch(error => notice(error.message)); }, [bridge, notice]);
 useEffect(() => {
  let disposed = false;
  const stops: (() => void)[] = [];
  const subscribe = (subscription: Promise<() => void>) => { void subscription.then(stop => { if (disposed) stop(); else stops.push(stop); }).catch(error => notice(error.message)); };
  const sync = () => { void syncRef.current().catch(error => notice(error.message)); };
  const onReminder = (reminder: Reminder) => { setReminders(old => [...old.filter(item => !reminder.reminder_id || item.reminder_id !== reminder.reminder_id).slice(-3), { ...reminder, key: reminder.reminder_id ?? `${Date.now()}-${Math.random()}` }]); };
  const cache = { invalidateQueries: () => { if (!disposed) void syncRef.current().catch(error => notice(error.message)); } };
  subscribe(bridge.listen('daywheel://realtime', payload => feedRealtimeEvent(payload, cache, onReminder)));
  subscribe(bridge.listen('daywheel://connection', payload => { onConnection(payload.status === 'connected'); if (payload.status === 'connected') sync(); }));
  if (!bridge.isNative) stops.push(connectRealtime(cache, onReminder, onLogout, desktopWebsocketUrl(state.serverUrl, window.location.origin)));
  const offlineEvent = () => onConnection(false);
  window.addEventListener('offline', offlineEvent); window.addEventListener('online', sync);
  const timer = setInterval(() => { if (navigator.onLine) sync(); }, 30_000);
  return () => { disposed = true; stops.forEach(stop => stop()); clearInterval(timer); window.removeEventListener('offline', offlineEvent); window.removeEventListener('online', sync); };
 }, [bridge, notice, onConnection, onLogout, state.serverUrl]);
 const history = () => { const message = historyActionNotice(offline); if (message) notice(message); else open('/timewheel'); };
 const manualSync = async () => { try { await bridge.wsReconnect(); await data.sync(); } catch (error) { notice((error as Error).message); } };
 const snapshot = data.snapshot;
 return <>
  <div className="desktop-toolbar"><span className={'desktop-connection' + (offline ? ' is-offline' : state.connectionStatus === 'connecting' ? ' is-connecting' : '')} role="status">{offline ? '离线' : state.connectionStatus === 'connecting' ? '连接中' : '已连接'}</span>
   {data.queue.length > 0 && <span className="desktop-pending" data-testid="pending-count">{data.queue.length} 条待同步</span>}
   <button className="desktop-settings-trigger" aria-label="桌面设置" aria-expanded={settingsOpen} onClick={() => setSettingsOpen(!settingsOpen)}><MoreHorizontal size={19}/></button>
  </div>
  {settingsOpen && <DesktopSettingsPopover bridge={bridge} state={state} onState={next => onState(old => ({ ...next, connectionStatus: old.connectionStatus }))} onSync={() => void manualSync()} onLogout={onLogout} onClose={closeSettings} notice={notice} busy={data.busy}/>}
  <MotionNav selected={tab} className="desktop-tabs" aria-label="桌面模块" role="tablist">{['时间轮', '待办', '日志'].map(value => <button key={value} role="tab" id={'tab-' + value} aria-controls="desktop-panel" aria-selected={tab === value} tabIndex={tab === value ? 0 : -1} onKeyDown={e => { if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return; e.preventDefault(); const tabs = ['时间轮', '待办', '日志']; const next = tabs[(tabs.indexOf(value) + (e.key === 'ArrowRight' ? 1 : 2)) % 3]; setTab(next); document.getElementById('tab-' + next)?.focus(); }} onClick={() => setTab(value)}>{value}</button>)}</MotionNav>
  <div ref={panel} id="desktop-panel" className="desktop-panel" role="tabpanel" aria-labelledby={'tab-' + tab}>
   {!snapshot ? <div className="desktop-empty"><p>{offline ? '当前离线，登录后联网加载一次即可使用离线预览' : '正在读取今日记录…'}</p><button onClick={() => void manualSync()}>重试连接</button></div> : <>
    {tab === '时间轮' && <DesktopWheelWidget snapshot={snapshot.wheel} categories={snapshot.categories} occurrences={snapshot.occurrences} now={now} busy={data.busy} onIntent={data.act} onHistory={history} onOpenCalendar={() => { if (offline) notice('当前离线，查看或编辑日程需要联网'); else open('/calendar'); }} notice={notice}/>}
    {tab === '待办' && <DesktopTodoWidget todos={snapshot.todos} offline={offline} busy={data.busy} onToggle={todo => void data.act(todo.completed_at ? 'todo.uncomplete' : 'todo.complete', { todo_id: todo.id })} onAdd={data.addTodo} onOpen={() => open('/todo')} notice={notice}/>}
    {tab === '日志' && <DesktopJournalWidget items={snapshot.journalItems} entries={snapshot.journal.entries} date={journalDateAt(now, snapshot.settings.primary_timezone)} busy={data.busy} onIncrement={item => void data.act('journal.increment', { item_id: item.id, entry_date: journalDateAt(now, snapshot.settings.primary_timezone) })} onClear={item => void data.act('journal.clear', { item_id: item.id, entry_date: journalDateAt(now, snapshot.settings.primary_timezone) })} onOpen={() => open('/journal')}/>}
   </>}
  </div>
  <DesktopReminderToast reminders={reminders} settings={snapshot?.settings} scope={desktopTimezoneScope(state.serverUrl, user.id)} onDismiss={key => setReminders(old => old.filter(item => item.key !== key))} onOpen={open} offline={offline} notice={notice} onSwitchTimezone={async targetZone => {
   if (offline) { notice('当前离线，切换主时区需要联网'); return false; }
   try {
    await api.patchSettings({ primary_timezone: targetZone });
    await data.refresh();
    return true;
   } catch (error) {
    notice((error as Error).message);
    return false;
   }
  }}/>
 </>;
}
export default function DesktopApp({ bridge }: { bridge: DesktopBridge }) {
 const [state, setState] = useState<DesktopState>({ serverUrl: '', mode: 'interactive', opacity: .88, alwaysOnTop: false, autostart: false, shortcut: 'Ctrl+Shift+D', connectionStatus: 'connecting' });
 const [user, setUser] = useState<User | null>(null);
 useTheme(user ? undefined : 'system');
 const [ready, setReady] = useState(false);
 const [message, setMessage] = useState('');
 const [faded, setFaded] = useState(false), [temporary, setTemporary] = useState(false);
 const [now, setNow] = useState(Date.now());
 const stateRef = useRef(state); stateRef.current = state;
 const notice = useCallback((value: string) => setMessage(value), []);
 const invalidateSession = useCallback(() => {
  defaultStorage().removeItem(userKey(stateRef.current.serverUrl)); setUser(null);
 }, []);
 useEffect(() => {
  let active = true;
  void (async () => {
   const initial = await bridge.getDesktopState();
   if (!active) return;
   setState(initial); stateRef.current = initial;
   try {
    const status = await api.status();
    if (!active) return;
    setUser(status.user);
    if (status.user) defaultStorage().setItem(userKey(initial.serverUrl), JSON.stringify(status.user));
    else defaultStorage().removeItem(userKey(initial.serverUrl));
   } catch (error) {
    if (!active) return;
    if ((error as { status?: number }).status === 0) {
     const cached = defaultStorage().getItem(userKey(initial.serverUrl));
     if (cached) { try { setUser(JSON.parse(cached)); } catch { /* invalid cached user */ } }
     setState(old => ({ ...old, connectionStatus: 'offline' }));
    } else notice((error as Error).message);
   }
   if (active) setReady(true);
  })().catch(error => { if (active) { notice(error.message); setReady(true); } });
  return () => { active = false; };
 }, [bridge, notice]);
 useEffect(() => {
  const stops: (() => void)[] = []; let disposed = false;
  const listen = (promise: Promise<() => void>) => { void promise.then(stop => { if (disposed) stop(); else stops.push(stop); }).catch(error => notice(error.message)); };
  listen(bridge.listen('daywheel://mode-changed', value => {
   setState(old => ({ ...old, mode: value.mode }));
   if (value.mode === 'interactive') { setFaded(false); setTemporary(false); }
  }));
  listen(bridge.listen('daywheel://state-changed', value => setState(value)));
  listen(bridge.listen('daywheel://native-error', value => notice(value.message)));
  listen(bridge.listen('daywheel://hover-fade', value => setFaded(value.faded)));
  listen(bridge.listen('daywheel://temp-interactive', value => setTemporary(value.active)));
  listen(bridge.listen('daywheel://unauthorized', invalidateSession));
  window.addEventListener('daywheel:unauthorized', invalidateSession);
  const timer = setInterval(() => setNow(Date.now()), 1000);
  return () => { disposed = true; stops.forEach(stop => stop()); clearInterval(timer); window.removeEventListener('daywheel:unauthorized', invalidateSession); };
 }, [bridge, invalidateSession, notice]);
 const logout = useCallback(() => {
  void (async () => {
   // Pending data stays scoped to this server/account and can be resumed after login.
   try { await api.logout(); } catch (error) { if ((error as { status?: number }).status !== 0) { notice((error as Error).message); return; } }
   try { await bridge.clearSession(); invalidateSession(); setMessage(''); } catch (error) { notice((error as Error).message); }
  })();
 }, [bridge, invalidateSession, notice]);
 const date = new Date(now);
 const dateLabel = `${String(date.getMonth() + 1).padStart(2, '0')}.${String(date.getDate()).padStart(2, '0')}`;
 const weekdayLabel = date.toLocaleDateString('zh-CN', { weekday: 'long' });
 return <FloatingDesktopCard bridge={bridge} enabled={state.mode === 'interactive' || temporary} opacity={state.opacity} faded={faded && state.mode === 'display' && !temporary} onError={notice}><main className={'desktop-app' + (faded && state.mode === 'display' && !temporary ? ' is-faded' : '') + (temporary ? ' is-temp-interactive' : '')} style={{ '--desktop-opacity': state.opacity } as CSSProperties} data-mode={state.mode}>
  <header className="desktop-header"><div className="desktop-drag-handle font-mono-time" data-card-drag-region={state.mode === 'interactive' || temporary ? '' : undefined} title="拖动卡片；靠近屏幕边缘后松手吸附"><time dateTime={`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`}><strong>{dateLabel}</strong><span>{weekdayLabel}</span></time></div></header>
  {!ready ? <p className="desktop-empty">正在连接…</p> : user ? <Dashboard key={state.serverUrl + user.id} bridge={bridge} user={user} state={state} onState={setState} onLogout={logout} notice={notice} now={now}/> : <DesktopLoginView bridge={bridge} serverUrl={state.serverUrl} onLogin={value => {
   void bridge.getDesktopState().then(next => { setState({ ...next, connectionStatus: 'connected' }); defaultStorage().setItem(userKey(next.serverUrl), JSON.stringify(value)); setUser(value); setMessage(''); }).catch(error => notice(error.message));
  }}/>
  }
  {temporary && <span className="desktop-temp-cue">Alt 临时操作</span>}
  {message && <div className="desktop-notice" role="status" onClick={() => setMessage('')}>{message}<button aria-label="关闭提示" onClick={() => setMessage('')}>关闭</button></div>}
 </main></FloatingDesktopCard>;
}
