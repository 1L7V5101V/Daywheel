import RealtimeReminders from './RealtimeReminders';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { CalendarDays, Clock, ListTodo, Heart, Settings as SettingsIcon, LogOut } from 'lucide-react';
import { api } from '../../api';
import { queryClient } from '../../api/client';
import type { Settings, Theme, User } from '../../api/types';
import { applyTheme } from '../../lib/theme';
import { webTimezoneScope, writeObservedSystemTimezone } from '../../lib/timezone';
import { useTimezonePrompt } from '../../lib/useTimezonePrompt';
import { useAction } from '../shared/Feedback';
import { turnThemeWithSweep, warmThemeSweep } from '../shared/glassEffects';
import MotionNav from '../shared/MotionNav';
import PixelDayNightToggle from '../shared/PixelDayNightToggle';
import { useContentMotion } from '../shared/motion';
const links=[{path:'/timewheel',title:'时间轮',icon:Clock},{path:'/calendar',title:'日历',icon:CalendarDays},{path:'/todo',title:'待办',icon:ListTodo},{path:'/journal',title:'身体日志',icon:Heart},{path:'/settings',title:'设置',icon:SettingsIcon}];
export default function Shell({user,settings,children}:{user:User;settings?:Settings;children:ReactNode}) {
 const location=useLocation();
 const content = useRef<HTMLDivElement>(null);
 const moduleIndex = links.findIndex(link => location.pathname.startsWith(link.path));
 const pageTitle = (links[moduleIndex]?.title ?? 'Daywheel') + (location.pathname.endsWith('/history') || location.pathname.endsWith('/stats') ? ' · 统计' : '');
 useLayoutEffect(() => { window.scrollTo(0, 0); }, [location.pathname]);
 useContentMotion(content, location.pathname, moduleIndex + (location.pathname.endsWith('/history') || location.pathname.endsWith('/stats') ? 0.5 : 0));
 useEffect(() => { document.title = `${pageTitle} · Daywheel`; }, [pageTitle]);
 const action=useAction();
 const [isDark, setIsDark] = useState(() => typeof document !== 'undefined' && document.documentElement.classList.contains('dark'));
 useEffect(() => {
  const sync = () => setIsDark(document.documentElement.classList.contains('dark'));
  sync();
  const observer = new MutationObserver(sync);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  return () => observer.disconnect();
 }, []);
 const toggleTheme = (nextDark: boolean, button: HTMLButtonElement) => {
  const nextTheme: Theme = nextDark ? 'dark' : 'light';
  const prevTheme = settings?.theme ?? (isDark ? 'dark' : 'light');
  void action.run(async () => {
   turnThemeWithSweep(nextTheme, button, () => applyTheme(nextTheme));
   try {
    const next = await api.patchSettings({ theme: nextTheme });
    queryClient.setQueryData(['settings'], next);
   } catch (e) {
    applyTheme(prevTheme);
    throw e;
   }
  });
 };
 const timezoneScope=webTimezoneScope(user.id);
 const {systemTimezone:zone,prompt,acknowledge}=useTimezonePrompt(timezoneScope,settings?.primary_timezone);
 const mismatch=settings && prompt.shouldPrompt;
 const nav=links.map(l=><NavLink key={l.path} to={l.path}><l.icon size={22} aria-hidden="true"/><span>{l.title}</span></NavLink>);
 return <div className="app-shell"><a className="skip-link" href="#page-content">跳至内容</a><aside className="sidebar"><NavLink to="/timewheel" className="brand"><span className="brand-mark daywheel-brand-mark" aria-hidden="true"/>Daywheel</NavLink><MotionNav flat selected={String(moduleIndex)} aria-label="主导航">{nav}</MotionNav><div className="sidebar-footer"><div className="sidebar-account"><span className="account-avatar" aria-hidden="true">{user.username.slice(0,1).toUpperCase()}</span><span className="account-name" title={user.username}>{user.username}</span><PixelDayNightToggle dark={isDark} disabled={action.busy} onWarm={warmThemeSweep} onToggle={toggleTheme}/></div><button disabled={action.busy} onClick={()=>void action.run(async()=>{await api.logout();queryClient.setQueryData(['auth'],{initialized:true,user:null});queryClient.removeQueries({predicate:q=>q.queryKey[0]!=='auth'});},'')}><LogOut size={18}/>退出登录</button></div></aside>{location.pathname==='/settings' && <div className="mobile-account-actions"><button aria-label="退出登录" disabled={action.busy} onClick={()=>void action.run(async()=>{await api.logout();queryClient.setQueryData(['auth'],{initialized:true,user:null});queryClient.removeQueries({predicate:q=>q.queryKey[0]!=='auth'});},'')}><LogOut size={19}/></button></div>}<main id="main" className="main-content"><div className="shell-notices">{mismatch && <div className="timezone-banner" role="status"><p>{prompt.reason==='system-changed' && prompt.previousSystemTimezone ? <>检测到系统时区已从 <span className="font-mono-time">{prompt.previousSystemTimezone}</span> 变更为 <span className="font-mono-time">{zone}</span>，主时区为 <span className="font-mono-time">{settings.primary_timezone}</span>。提醒按主时区运行。</> : <>设备时区为 <span className="font-mono-time">{zone}</span>，主时区为 <span className="font-mono-time">{settings.primary_timezone}</span>。提醒按主时区运行。</>}</p><div><button disabled={action.busy} onClick={()=>void action.run(async()=>{const target=zone;const next=await api.patchSettings({primary_timezone:target});writeObservedSystemTimezone(timezoneScope,target);queryClient.setQueryData(['settings'],next);})}>切换为设备时区</button><button onClick={acknowledge}>暂不切换</button></div></div>}<RealtimeReminders/></div>{action.feedback}<p className="sr-only" role="status" aria-live="polite">{pageTitle}</p><div id="page-content" ref={content} tabIndex={-1}>{children}</div></main><MotionNav selected={String(moduleIndex)} className="bottom-nav" aria-label="手机主导航">{nav}</MotionNav></div>;
}
