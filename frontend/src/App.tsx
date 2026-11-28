import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Navigate, Route, Routes } from 'react-router-dom';
import { api } from './api';
import { queryClient } from './api/client';
import TodoPage from './features/todo/TodoPage';
import AuthPage from './features/auth/AuthPage';
import TimeWheelHistoryPage from './features/timewheel/TimeWheelHistoryPage';
import TimeWheelPage from './features/timewheel/TimeWheelPage';
import SettingsPage from './features/settings/SettingsPage';
import Shell from './components/layout/Shell';
import { LoadError } from './components/shared/Feedback';
import { applyTheme } from './lib/theme';
const modules = { timewheel: { title:'时间轮', description:'我已经做了什么', milestone:'M2 · 日常记录', detail:'24 小时圆盘、快捷活动记录与补录将在 M2 加入；历史与统计将在 M3 加入。' }, todo: { title:'待办', description:'我还有什么事情要做', milestone:'M4 · 待办清单', detail:'新增事项、完成切换、编辑与删除撤销将在 M4 加入。' }, journal: { title:'身体日志', description:'照顾身体，也记录习惯', milestone:'M5 · 身体日志', detail:'日常打卡、周历补录与月度、年度对比统计将在 M5 加入。' } };
function Placeholder({ name }: { name: keyof typeof modules }) { const m=modules[name]; return <section className="module-page"><h1>{m.title}</h1><p>{m.description}</p><div className="placeholder"><div className={'module-mark '+name} aria-hidden="true"/><h2>{m.milestone}</h2><p>{m.detail}</p><span className="muted">当前为 M1，模块功能尚未开放。</span></div></section>; }
export default function App() {
 const auth=useQuery({queryKey:['auth'],queryFn:api.status});
 const settings=useQuery({queryKey:['settings'],queryFn:api.settings,enabled:!!auth.data?.user});
 useEffect(()=>{const fn=()=>{queryClient.setQueryData(['auth'],{initialized:true,user:null});queryClient.removeQueries({predicate:q=>q.queryKey[0]!=='auth'});};window.addEventListener('daywheel:unauthorized',fn);return()=>window.removeEventListener('daywheel:unauthorized',fn);},[]);
 useEffect(()=>{const theme=settings.data?.theme ?? 'system';applyTheme(theme);const media=matchMedia('(prefers-color-scheme: dark)');const listener=()=>applyTheme(theme);media.addEventListener('change',listener);return()=>media.removeEventListener('change',listener);},[settings.data?.theme]);
 if(auth.isPending) return <main className="loading" role="status">正在连接 Daywheel…</main>;
 if(auth.error) return <main className="loading"><LoadError error={auth.error} retry={()=>void auth.refetch()}/></main>;
 if(!auth.data.user) return <AuthPage initialized={auth.data.initialized}/>;
 return <Shell user={auth.data.user} settings={settings.data}>{settings.error && <LoadError error={settings.error} retry={()=>void settings.refetch()}/>}<Routes><Route path="/timewheel/history" element={<TimeWheelHistoryPage/>}/><Route path="/timewheel" element={<TimeWheelPage/>}/><Route path="/todo" element={<TodoPage/>}/><Route path="/journal" element={<Placeholder name="journal"/>}/><Route path="/settings" element={<SettingsPage user={auth.data.user}/>}/><Route path="*" element={<Navigate to="/timewheel" replace/>}/></Routes></Shell>;
}
