import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { X } from 'lucide-react';
import { connectRealtime, reminderPath, type Reminder } from '../../api/realtime';
import { queryClient } from '../../api/client';
export default function RealtimeReminders() {
 const [reminders,setReminders]=useState<(Reminder & {id:number})[]>([]);
 useEffect(()=>{
  let id=0;
  return connectRealtime(queryClient, reminder=>setReminders(old=>[...old.slice(-4),{...reminder,id:++id}]),()=>{void queryClient.invalidateQueries({queryKey:['auth']});});
 },[]);
 return <div className="reminder-stack" aria-live="polite" aria-relevant="additions">{reminders.map(reminder=><div className="reminder-notice" key={reminder.id}><Link to={reminderPath(reminder.target_path)} onClick={()=>setReminders(old=>old.filter(item=>item.id!==reminder.id))}><strong>{reminder.title}</strong><span>{reminder.body}</span></Link><button aria-label={'关闭'+reminder.title} onClick={()=>setReminders(old=>old.filter(item=>item.id!==reminder.id))}><X size={18}/></button></div>)}</div>;
}
