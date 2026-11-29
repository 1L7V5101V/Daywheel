import CalendarPage from './features/calendar/CalendarPage';
import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Navigate, Route, Routes } from 'react-router-dom';
import { api } from './api';
import { queryClient } from './api/client';
import JournalPage from './features/journal/JournalPage';
import JournalStatsPage from './features/journal/JournalStatsPage';
import TodoPage from './features/todo/TodoPage';
import AuthPage from './features/auth/AuthPage';
import TimeWheelHistoryPage from './features/timewheel/TimeWheelHistoryPage';
import TimeWheelPage from './features/timewheel/TimeWheelPage';
import SettingsPage from './features/settings/SettingsPage';
import Shell from './components/layout/Shell';
import { LoadError } from './components/shared/Feedback';
import { applyTheme } from './lib/theme';
export default function App() {
 const auth=useQuery({queryKey:['auth'],queryFn:api.status});
 const settings=useQuery({queryKey:['settings'],queryFn:api.settings,enabled:!!auth.data?.user});
 useEffect(()=>{const fn=()=>{queryClient.setQueryData(['auth'],{initialized:true,user:null});queryClient.removeQueries({predicate:q=>q.queryKey[0]!=='auth'});};window.addEventListener('daywheel:unauthorized',fn);return()=>window.removeEventListener('daywheel:unauthorized',fn);},[]);
 useEffect(()=>{const theme=settings.data?.theme ?? 'system';applyTheme(theme);const media=matchMedia('(prefers-color-scheme: dark)');const listener=()=>applyTheme(theme);media.addEventListener('change',listener);return()=>media.removeEventListener('change',listener);},[settings.data?.theme]);
 if(auth.isPending) return <main className="loading" role="status">正在连接 Daywheel…</main>;
 if(auth.error) return <main className="loading"><LoadError error={auth.error} retry={()=>void auth.refetch()}/></main>;
 if(!auth.data.user) return <AuthPage initialized={auth.data.initialized}/>;
 return <Shell user={auth.data.user} settings={settings.data}>{settings.error && <LoadError error={settings.error} retry={()=>void settings.refetch()}/>}<Routes><Route path="/timewheel/history" element={<TimeWheelHistoryPage/>}/><Route path="/timewheel" element={<TimeWheelPage/>}/><Route path="/calendar" element={<CalendarPage/>}/><Route path="/todo" element={<TodoPage/>}/><Route path="/journal" element={<JournalPage/>}/><Route path="/journal/stats" element={<JournalStatsPage/>}/><Route path="/settings" element={<SettingsPage user={auth.data.user}/>}/><Route path="*" element={<Navigate to="/timewheel" replace/>}/></Routes></Shell>;
}
