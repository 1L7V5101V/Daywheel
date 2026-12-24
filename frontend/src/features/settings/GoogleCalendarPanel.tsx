import { Checkbox } from '../../components/shared/ChoiceControls';
import Button from '../../components/shared/Button';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { calendarApi, calendarFailure, googleCalendarApi, type GoogleStatusResponse } from '../../api/calendar';
import { queryClient } from '../../api/client';
import { LoadError } from '../../components/shared/Feedback';
import { dateTime, deviceTimezone } from '../../lib/theme';
import { CalendarDialog } from '../calendar/EventModal';

const statusKey = ['calendar', 'google-status'];
type Feedback = { message: string; failed: boolean };
export default function GoogleCalendarPanel() {
 const status = useQuery({ queryKey: ['calendar', 'google-status'], queryFn: googleCalendarApi.status });
 const [searchParams, setSearchParams] = useSearchParams();
 const [callback, setCallback] = useState<string | null>(null);
 const [feedback, setFeedback] = useState<Feedback | null>(null);
 const [operation, setOperation] = useState<string | null>(null);
 const [confirmDisconnect, setConfirmDisconnect] = useState(false);
 const running = useRef(false);
 const busy = operation !== null;
 useEffect(() => {
  const result = searchParams.get('google_calendar');
  if (result !== 'connected' && result !== 'error') return;
  setCallback(result);
  if (result === 'connected') void queryClient.invalidateQueries({ queryKey: ['calendar'] });
  const next = new URLSearchParams(searchParams);
  next.delete('google_calendar');
  setSearchParams(next, { replace: true });
 }, [searchParams, setSearchParams]);
 useEffect(() => { if (!feedback || feedback.failed) return; const timer = setTimeout(() => setFeedback(null), 3000); return () => clearTimeout(timer); }, [feedback]);
 async function run(name: string, action: () => Promise<Feedback | null>) {
  if (running.current) return;
  running.current = true;
  setOperation(name); setFeedback(null); setCallback(null);
  try { setFeedback(await action()); }
  catch (error) { setFeedback({ message: calendarFailure(error), failed: true }); }
  finally { running.current = false; setOperation(null); }
 }
 async function refresh(next?: GoogleStatusResponse) {
  if (next) queryClient.setQueryData(statusKey, next);
  await queryClient.invalidateQueries({ queryKey: ['calendar'] });
 }
 const current = status.data;
 const actionFeedback = (toast = false) => feedback && <p role={feedback.failed ? 'alert' : 'status'} className={(feedback.failed ? 'feedback error' : 'feedback') + (toast ? ' action-toast' : '')}>{feedback.message}</p>;
 return <section id="settings-calendar" className="settings-panel google-calendar-panel" tabIndex={-1}>
  <div className="panel-heading">
   <div className="panel-heading-main"><h2>Google Calendar</h2><p>单向同步 Google 日程，在 Daywheel 查看并接收提醒。导入的日程为只读。</p></div>
   {current && <div className="panel-heading-meta"><span className={'badge' + (current.connected ? ' is-active' : '')}>{current.connected ? '已连接' : '未连接'}</span></div>}
  </div>
  <div className="panel-body" aria-busy={busy}>
   {callback && <p role={callback === 'error' ? 'alert' : 'status'} className={callback === 'error' ? 'feedback error' : 'feedback'}>{callback === 'connected' ? 'Google Calendar 已连接，日历状态已更新。' : 'Google Calendar 授权失败，请重新连接。'}</p>}
   {status.error && <LoadError error={status.error} retry={() => void status.refetch()}/>}
   {status.isPending && <p role="status" className="muted">正在读取 Google Calendar 状态…</p>}
   {current && <>
    {!current.configured && <p className="feedback">服务端尚未配置 Google Calendar OAuth。请管理员设置 <code>DAYWHEEL_GOOGLE_CLIENT_ID</code>、<code>DAYWHEEL_GOOGLE_CLIENT_SECRET</code> 和 <code>DAYWHEEL_GOOGLE_REDIRECT_URI</code> 后再连接。</p>}
    <div className="settings-block google-connection-card">
     {current.connected ? <>
      <div className="google-connection-row">
       <dl className="google-account"><dt>已连接账号</dt><dd>{current.account_email || 'Google 账号'}</dd><dt>同步时区</dt><dd>{current.sync_timezone || '未设置'}</dd></dl>
       <div className="actions">
        <button type="button" disabled={busy || !current.configured} onClick={() => void run('sync', async () => {
         const result = await googleCalendarApi.sync();
         await refresh(result.status);
         return { message: '同步完成：成功 ' + result.synced_calendars + ' 个日历，失败 ' + result.failed_calendars + ' 个。', failed: result.failed_calendars > 0 };
        })}>{operation === 'sync' ? '正在同步…' : '立即同步'}</button>
        <button type="button" className="danger" disabled={busy} onClick={() => { setFeedback(null); setConfirmDisconnect(true); }}>断开连接</button>
       </div>
      </div>
      {current.calendars.length === 0 && <p className="hint google-connection-note">暂无可同步的日历，可点击「立即同步」重新获取。</p>}
     </> : <div className="google-connection-row">
      <p className="hint google-connection-note">{current.disconnected_at ? '已断开连接 · ' + dateTime(current.disconnected_at) : '尚未连接 Google Calendar。'}</p>
      {current.configured && <Button type="button" className="primary" disabled={busy} onClick={() => void run('connect', async () => {
       const result = await googleCalendarApi.authUrl(deviceTimezone());
       window.location.assign(result.auth_url);
       return null;
      })}>{operation === 'connect' ? '正在前往 Google…' : '连接 Google Calendar'}</Button>}
     </div>}
    </div>
    {current.calendars.length > 0 && <div className="settings-block">
     <div className="settings-block-header"><h3>{current.connected ? '同步的日历' : '保留的日历'}</h3></div>
     <p className="hint">{current.connected ? '勾选要同步的日历。取消勾选会移除该日历的已导入日程及待发送提醒。' : '已开始的导入日程仍然可见。断开期间不再同步，尚未开始的导入日程及待发送提醒已移除；重新连接后可管理同步。'}</p>
     <ul className="item-list settings-card-list google-calendar-list">{current.calendars.map(cal => <li key={cal.id}>
      <div>
       <label className="check google-calendar-toggle"><Checkbox checked={cal.is_selected} disabled={busy || !current.connected || !current.configured} aria-label={'同步日历：' + cal.name} onChange={() => void run('select', async () => {
        await calendarApi.updateCalendar(cal.id, { is_selected: !cal.is_selected, device_timezone: deviceTimezone() });
        await refresh();
        return { message: cal.name + (cal.is_selected ? '已取消同步。' : '已加入同步。'), failed: false };
       })}/><span className="activity-dot" style={{ backgroundColor: cal.color }} aria-hidden="true"/><span className="google-calendar-name">{cal.name}</span>{cal.is_google_primary && <span className="badge is-active">主日历</span>}</label>
       <p>{!current.connected ? '同步已停止' : cal.sync_status === 'syncing' ? '正在同步…' : cal.is_selected ? '已选择同步' : '未选择同步'} · 上次成功同步：{cal.last_success_at ? <time dateTime={cal.last_success_at}>{dateTime(cal.last_success_at)}</time> : '尚未成功同步'}</p>
       {cal.sync_status === 'error' && <p className="google-calendar-error"><span className="badge is-danger">同步失败</span> {cal.last_error || '请稍后重试同步。'}</p>}
      </div>
     </li>)}</ul>
    </div>}
   </>}
   {!confirmDisconnect && actionFeedback(true)}
   {confirmDisconnect && <CalendarDialog title="断开 Google Calendar 连接？" onClose={() => setConfirmDisconnect(false)} busy={busy}>
    <p>断开后将停止同步。已经开始的导入日程仍然可见，尚未开始的导入日程及待发送提醒将被移除。</p>
    <div className="actions"><button type="button" autoFocus disabled={busy} onClick={() => setConfirmDisconnect(false)}>取消</button><button type="button" className="danger" disabled={busy} onClick={() => void run('disconnect', async () => {
     const next = await googleCalendarApi.disconnect(deviceTimezone());
     await refresh(next);
     setConfirmDisconnect(false);
     return { message: 'Google Calendar 已断开连接，已开始的导入日程已保留。', failed: false };
    })}>{operation === 'disconnect' ? '正在断开…' : '确认断开连接'}</button></div>
    {actionFeedback(false)}
   </CalendarDialog>}
  </div>
 </section>;
}
