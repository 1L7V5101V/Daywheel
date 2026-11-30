import { useState } from 'react';
import { X } from 'lucide-react';
import type { Reminder } from '../api/realtime';
import { reminderPath } from '../api/realtime';
import { calendarApi } from '../api/calendar';
import type { Settings } from '../api/types';
import { deviceTimezone } from '../lib/theme';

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
export default function DesktopReminderToast({ reminders, settings, onDismiss, onOpen, onSwitchTimezone, notice, offline }: {
 reminders: (Reminder & { key: string })[]; settings?: Settings; onDismiss: (key: string) => void; onOpen: (path: string) => void; onSwitchTimezone: () => void; notice: (message: string) => void; offline: boolean;
}) {
 const [dismissedZone, setDismissedZone] = useState('');
 const device = deviceTimezone();
 const mismatch = settings && device !== settings.primary_timezone && dismissedZone !== settings.primary_timezone;
 return <aside className="desktop-reminders" aria-label="提醒" aria-live="polite">
  {mismatch && <div className="desktop-reminder desktop-timezone"><p>设备时区 {device} 与主时区 {settings.primary_timezone} 不同</p><button onClick={onSwitchTimezone}>切换主时区至本机</button><button onClick={() => setDismissedZone(settings.primary_timezone)}>暂不切换</button></div>}
  {reminders.map(reminder => <ReminderRow key={reminder.key} reminder={reminder} onDismiss={() => onDismiss(reminder.key)} onOpen={onOpen} notice={notice} offline={offline}/>)}
 </aside>;
}
