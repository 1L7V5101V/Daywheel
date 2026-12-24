import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { X } from 'lucide-react';
import { connectRealtime, reminderPath, type Reminder } from '../../api/realtime';
import { queryClient } from '../../api/client';
import { calendarApi, calendarFailure } from '../../api/calendar';
import GlassSurface from '../shared/GlassSurface';
import { triggerGather } from '../shared/glassEffects';
function ReminderNotice({ reminder, onDismiss }: { reminder: Reminder; onDismiss: () => void }) {
 const ref = useRef<HTMLDivElement>(null);
 const [pending,setPending]=useState(false);
 const [error,setError]=useState('');
 useEffect(() => triggerGather(ref.current, 40), []);
 const snooze=async(minutes:number)=>{
  if (pending || !reminder.reminder_id) return;
  setPending(true); setError('');
  try { await calendarApi.snoozeReminder(reminder.reminder_id,{minutes}); }
  catch (error) { setError(calendarFailure(error)); setPending(false); return; }
  onDismiss();
  void queryClient.invalidateQueries({queryKey:['calendar']});
 };
 return <div ref={ref} data-glass-host="" className="reminder-notice">
  <GlassSurface tint={0.68} blur={10.25} slack={{ x: 64, y: 120, fixedWidth: true }}/>
  <div className="reminder-content">
   <Link to={reminderPath(reminder.target_path)} onClick={onDismiss}><strong>{reminder.title}</strong><span>{reminder.body}</span></Link>
   {reminder.reminder_type==='calendar_event' && reminder.reminder_id && <div className="reminder-snooze" role="group" aria-label="稍后提醒" aria-busy={pending}>
    <span>稍后提醒</span>
    {(reminder.snooze_options?.length ? reminder.snooze_options : [5,10,30]).map(minutes=><button key={minutes} type="button" disabled={pending} aria-label={`稍后 ${minutes} 分钟提醒`} onClick={()=>void snooze(minutes)}>+{minutes} 分钟</button>)}
   </div>}
   {error && <p className="reminder-error" role="alert">{error}</p>}
  </div>
  <button type="button" aria-label={'关闭'+reminder.title} onClick={onDismiss}><X size={18}/></button>
 </div>;
}
export default function RealtimeReminders() {
 const [reminders,setReminders]=useState<(Reminder & {id:number})[]>([]);
 useEffect(()=>{
  let id=0;
  return connectRealtime(queryClient, reminder=>setReminders(old=>[...old.slice(-4),{...reminder,id:++id}]),()=>{void queryClient.invalidateQueries({queryKey:['auth']});});
 },[]);
 return <div className="reminder-stack" aria-live="polite" aria-relevant="additions">{reminders.map(reminder=><ReminderNotice key={reminder.id} reminder={reminder} onDismiss={()=>setReminders(old=>old.filter(item=>item.id!==reminder.id))}/>)}</div>;
}
