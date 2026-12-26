import { Switch } from '../../components/shared/ChoiceControls';
import DateInput from '../../components/shared/DateInput';
import MotionNav from '../../components/shared/MotionNav';
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api';
import { queryClient } from '../../api/client';
import type { Settings } from '../../api/types';
import { currentPushSubscription, disablePush, enablePush, pushApi, pushSupported } from '../../api/push';
import { LoadError, useAction } from '../../components/shared/Feedback';
type Draft = Pick<Settings, 'timewheel_reminder_enabled' | 'timewheel_reminder_interval_min' | 'dnd_enabled' | 'dnd_start_hhmm' | 'dnd_end_hhmm' | 'journal_reminder_enabled' | 'journal_reminder_time_hhmm'>;
function ReminderForm({ settings }: { settings: Settings }) {
 const [draft, setDraft] = useState<Draft>(settings);
 const action = useAction();
 const [dirty, setDirty] = useState(false);
 useEffect(() => { if (!dirty) setDraft(settings); }, [settings, dirty]);
 const set = <K extends keyof Draft>(key: K, value: Draft[K]) => { setDirty(true); setDraft(old => ({ ...old, [key]: value })); };
 return <form onSubmit={e => {
  e.preventDefault();
  void action.run(async () => {
   const { timewheel_reminder_enabled, timewheel_reminder_interval_min, dnd_enabled, dnd_start_hhmm, dnd_end_hhmm, journal_reminder_enabled, journal_reminder_time_hhmm } = draft;
   const next = await api.patchSettings({ timewheel_reminder_enabled: !!timewheel_reminder_enabled, timewheel_reminder_interval_min, dnd_enabled: !!dnd_enabled, dnd_start_hhmm, dnd_end_hhmm, journal_reminder_enabled: !!journal_reminder_enabled, journal_reminder_time_hhmm });
   setDraft(next); setDirty(false); queryClient.setQueryData(['settings'], next);
  });
 }}>
  <fieldset disabled={action.busy}>
   <div className="settings-block">
    <div className="settings-block-switch">
     <h3>时间记录提醒</h3>
     <label className="check"><Switch checked={!!draft.timewheel_reminder_enabled} onChange={e => set('timewheel_reminder_enabled', Number(e.target.checked))}/>启用时间记录提醒</label>
     <p className="hint">从最近一条实际记录的结束时刻起算，主动标记的「未记录」也会重新计时。</p>
    </div>
    <div className={'settings-subcontrols' + (draft.timewheel_reminder_enabled ? '' : ' is-inactive')}>
     <div className="settings-interval-row">
      <label className="settings-compact-field">连续未记录时长（分钟）<input type="number" required min="1" step="1" value={draft.timewheel_reminder_interval_min} onChange={e => set('timewheel_reminder_interval_min', e.target.valueAsNumber)}/></label>
      <MotionNav segmented as="div" selected={String(draft.timewheel_reminder_interval_min)} className="reminder-presets" role="group" aria-label="常用提醒间隔">
       {[60, 90, 120, 180].map(value => (
        <button type="button" key={value} aria-pressed={draft.timewheel_reminder_interval_min === value}
         onClick={() => set('timewheel_reminder_interval_min', value)}>{value} 分钟</button>
       ))}
      </MotionNav>
     </div>
    </div>
   </div>

   <div className="settings-block">
    <div className="settings-block-switch">
     <h3>免打扰时段</h3>
     <label className="check"><Switch checked={!!draft.dnd_enabled} onChange={e => set('dnd_enabled', Number(e.target.checked))}/>启用免打扰</label>
     <p className="hint">按当前主时区 {settings.primary_timezone} 计算。到点时处于免打扰时段，提醒顺延至时段结束；期间保存新记录会重新计时。</p>
    </div>
    <div className={'settings-subcontrols' + (draft.dnd_enabled ? '' : ' is-inactive')}>
     <div className="form-grid">
      <label>免打扰开始<DateInput type="time" required value={draft.dnd_start_hhmm} onChange={e => set('dnd_start_hhmm', e.target.value)}/></label>
      <label>免打扰结束<DateInput type="time" required value={draft.dnd_end_hhmm} onChange={e => set('dnd_end_hhmm', e.target.value)}/></label>
     </div>
    </div>
   </div>

   <div className="settings-block">
    <div className="settings-block-switch">
     <h3>每日身体日志提醒</h3>
     <label className="check"><Switch checked={!!draft.journal_reminder_enabled} onChange={e => set('journal_reminder_enabled', Number(e.target.checked))}/>启用每日日志提醒</label>
     <p className="hint">按当前主时区 {settings.primary_timezone} 计算。当天已有任意日志记录时自动跳过。</p>
    </div>
    <div className={'settings-subcontrols' + (draft.journal_reminder_enabled ? '' : ' is-inactive')}>
     <label className="settings-compact-field">提醒时刻<DateInput type="time" required value={draft.journal_reminder_time_hhmm} onChange={e => set('journal_reminder_time_hhmm', e.target.value)}/></label>
    </div>
   </div>

   <div className="settings-form-footer">
    <button type="submit">{action.busy ? '正在保存…' : '保存提醒设置'}</button>
   </div>
  </fieldset>
  {action.feedback}
 </form>;
}
function BrowserPush() {
 const supported = pushSupported(); const action = useAction();
 const key = useQuery({ queryKey: ['push', 'key'], queryFn: pushApi.publicKey });
 const subscription = useQuery({ queryKey: ['push', 'subscription'], queryFn: currentPushSubscription, enabled: supported });
 useEffect(() => { const refresh = () => void subscription.refetch(); window.addEventListener('focus', refresh); return () => window.removeEventListener('focus', refresh); }, [subscription.refetch]);
 return <div className="settings-block settings-push-block">
  <div className="settings-push-copy">
   <h3>浏览器推送通知</h3>
   <p className="hint">{key.isPending ? '正在读取服务端推送配置…' : key.error ? '暂时无法读取推送配置，可稍后重试。' : key.data.configured ? '服务端已配置浏览器推送。' : '服务端尚未配置浏览器推送。'}站内提醒仍可正常使用。</p>
   {!supported ? <p className="hint">当前浏览器不支持 Push，或页面未使用 HTTPS。可继续使用站内提醒。</p> : <p className="hint">{subscription.isPending ? '正在检查本设备订阅…' : subscription.error ? '暂时无法检查本设备订阅。' : subscription.data ? '当前浏览器已订阅推送。' : '当前浏览器尚未订阅推送。'}{Notification.permission === 'denied' ? ' 通知权限已被关闭，可在浏览器网站设置中允许。' : ''}</p>}
  </div>
  <div className="actions settings-push-actions">
   {supported && <button disabled={action.busy || subscription.isPending || !!subscription.error || (!subscription.data && (!key.data?.configured || Notification.permission === 'denied'))} onClick={() => void action.run(async () => { try { if (subscription.data) await disablePush(); else if (!await enablePush()) throw new Error('浏览器推送暂不可用，站内提醒仍可正常使用。'); } finally { await subscription.refetch(); } }, subscription.data ? '本设备推送已取消' : '浏览器推送已启用')}>{subscription.data ? '取消本设备推送' : '启用浏览器推送'}</button>}
   {(key.error || subscription.error) && <button disabled={action.busy} onClick={() => { void key.refetch(); void subscription.refetch(); }}>重新检查</button>}
  </div>
  {action.feedback}
 </div>;
}
export default function RemindersPanel() {
 const settings = useQuery({ queryKey: ['settings'], queryFn: api.settings });
 return <section id="settings-reminders" className="settings-panel" tabIndex={-1}><div className="panel-heading"><div className="panel-heading-main"><h2>提醒设置</h2><p>按主时区提醒，为记录留一点余地。</p></div></div><div className="panel-body">{settings.error ? <LoadError error={settings.error} retry={() => void settings.refetch()}/> : settings.data ? <ReminderForm settings={settings.data}/> : <p role="status" className="muted">正在读取提醒设置…</p>}<BrowserPush/></div></section>;
}

