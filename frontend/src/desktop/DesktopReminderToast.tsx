import { useState } from 'react';
import { X } from 'lucide-react';
import type { Reminder } from '../api/realtime';
import { reminderPath } from '../api/realtime';
import { calendarApi } from '../api/calendar';
import type { Settings } from '../api/types';
import { useTimezonePrompt } from '../lib/useTimezonePrompt';

function ReminderRow({ reminder, onDismiss, onOpen, notice, offline }: { reminder: Reminder; onDismiss: () => void; onOpen: (path: string) => void; notice: (message: string) => void; offline: boolean }) {
 const [busy, setBusy] = useState(false);
 async function snooze(minutes: number) {
  if (!reminder.reminder_id || busy) return;
  if (offline) { notice('当前离线，延后提醒需要联网'); return; }
  setBusy(true);
  try { await calendarApi.snoozeReminder(reminder.reminder_id, { minutes }); onDismiss(); }
  catch (error) { notice((error as Error).message); }
  finally { setBusy(false); }
 }
 return <div className="desktop-reminder"><button className="desktop-reminder-body" onClick={() => onOpen(reminderPath(reminder.target_path))}><strong>{reminder.title}</strong><span>{reminder.body}</span></button>
  <button className="desktop-dismiss" aria-label={'关闭' + reminder.title} onClick={onDismiss}><X size={13}/></button>
  {reminder.reminder_type === 'calendar_event' && reminder.reminder_id && <div className="desktop-snooze">{(reminder.snooze_options ?? [5, 10, 30]).map(minutes => <button key={minutes} disabled={busy} onClick={() => void snooze(minutes)}>+{minutes} 分钟</button>)}</div>}
 </div>;
}
export default function DesktopReminderToast({ reminders, settings, scope, onDismiss, onOpen, onSwitchTimezone, notice, offline }: {
 reminders: (Reminder & { key: string })[]; settings?: Settings; scope: string; onDismiss: (key: string) => void; onOpen: (path: string) => void; onSwitchTimezone: (targetZone: string) => Promise<boolean>; notice: (message: string) => void; offline: boolean;
}) {
 const { systemTimezone: device, prompt, acknowledge } = useTimezonePrompt(scope, settings?.primary_timezone);
 const mismatch = settings && prompt.shouldPrompt;
 async function switchTimezone() {
  if (await onSwitchTimezone(device)) acknowledge();
 }
 return <aside className="desktop-reminders" aria-label="提醒" aria-live="polite">
  {mismatch && <div className="desktop-reminder desktop-timezone"><p>{prompt.reason === 'system-changed' ? `系统时区已变更为 ${device}，当前主时区为 ${settings.primary_timezone}` : `设备时区 ${device} 与主时区 ${settings.primary_timezone} 不同`}</p><button onClick={() => void switchTimezone()}>切换主时区至本机</button><button onClick={acknowledge}>暂不切换</button></div>}
  {reminders.map(reminder => <ReminderRow key={reminder.key} reminder={reminder} onDismiss={() => onDismiss(reminder.key)} onOpen={onOpen} notice={notice} offline={offline}/>)}
 </aside>;
}
