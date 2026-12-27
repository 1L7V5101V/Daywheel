import MotionNav from '../../components/shared/MotionNav';
import { useDialogClose } from '../../components/shared/motion';
import Dialog from '../../components/shared/Dialog';
import Select from '../../components/shared/Select';
import DateInput from '../../components/shared/DateInput';
import DataExchangePanel from './DataExchangePanel';
import RemindersPanel from './RemindersPanel';
import GoogleCalendarPanel from './GoogleCalendarPanel';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeftRight, Bell, Calendar, Copy, KeyRound, Laptop, Layers, Moon, Plus, ShieldCheck, Sun, Monitor, type LucideIcon } from 'lucide-react';
import CategoriesPanel from './CategoriesPanel';
import { api } from '../../api';
import { queryClient } from '../../api/client';
import type { Theme, TokenInput, User } from '../../api/types';
import { applyTheme, dateTime, deviceTimezone, timestampMilliseconds } from '../../lib/theme';
import { turnThemeWithSweep, warmThemeSweep } from '../../components/shared/glassEffects';
import { webTimezoneScope, writeObservedSystemTimezone } from '../../lib/timezone';
import { deviceDisplay } from '../../lib/device';
import { LoadError, useAction } from '../../components/shared/Feedback';

type SettingsSection = { id: string; label: string; title?: string; icon: LucideIcon };
type SettingsGroup = { label: string; items: SettingsSection[] };

const settingsGroups: SettingsGroup[] = [
 {
  label: '偏好与提醒',
  items: [
   { id: 'appearance', label: '外观', title: '外观与时区', icon: Sun },
   { id: 'reminders', label: '提醒', icon: Bell },
  ],
 },
 {
  label: '模块与同步',
  items: [
   { id: 'calendar', label: '日历', icon: Calendar },
   { id: 'activities', label: '活动', icon: Layers },
  ],
 },
 {
  label: '账号与数据',
  items: [
   { id: 'security', label: '账号', title: '账号安全', icon: ShieldCheck },
   { id: 'devices', label: '设备', title: '已登录设备', icon: Laptop },
   { id: 'tokens', label: 'API 令牌', title: 'API 令牌', icon: KeyRound },
   { id: 'data', label: '数据', icon: ArrowLeftRight },
  ],
 },
];

const settingsSections: SettingsSection[] = settingsGroups.flatMap(group => group.items);

function Panel({ id, title, description, meta, children }: { id?: string; title: string; description?: ReactNode; meta?: ReactNode; children: ReactNode }) {
 const sectionId = id ?? settingsSections.find(section => section.title === title)?.id;
 return <section id={sectionId ? 'settings-' + sectionId : undefined} className="settings-panel" tabIndex={-1}>
  <div className="panel-heading">
   <div className="panel-heading-main">
    <h2>{title}</h2>
    {description && <p>{description}</p>}
   </div>
   {meta && <div className="panel-heading-meta">{meta}</div>}
  </div>
  <div className="panel-body">{children}</div>
 </section>;
}

function Appearance({ user }: { user: User }) {
 const settings = useQuery({ queryKey: ['settings'], queryFn: api.settings });
 const action = useAction();
 const [pendingTheme, setPendingTheme] = useState<Theme>();
 const selectedTheme = pendingTheme ?? settings.data?.theme;
 const [zone, setZone] = useState('');
 useEffect(() => {
  if (settings.data) setZone(settings.data.primary_timezone);
 }, [settings.data?.primary_timezone]);

 return <Panel id="appearance" title="外观与时区" description="让 Daywheel 适合你的日常。">
  {settings.error ? <LoadError error={settings.error} retry={() => void settings.refetch()}/> : !settings.data ? <p role="status" className="muted">正在读取设置…</p> : <>
   <div className="settings-block settings-row-inline">
    <div className="settings-row-copy">
     <h3>外观模式</h3>
     <p className="hint">切换浅色、深色或跟随系统主题。</p>
    </div>
    <MotionNav segmented as="div" selected={selectedTheme ?? 'system'} className="theme-options" role="group" aria-label="外观模式">
     {([{ value: 'light', label: '浅色', icon: Sun }, { value: 'dark', label: '深色', icon: Moon }, { value: 'system', label: '跟随系统', icon: Monitor }] as const).map(t => {
      const current = settings.data;
      return <button key={t.value} aria-pressed={selectedTheme === t.value} disabled={action.busy} onPointerEnter={warmThemeSweep} onFocus={warmThemeSweep} onClick={event => {
       const button = event.currentTarget;
       void action.run(async () => {
        setPendingTheme(t.value);
        try {
         turnThemeWithSweep(t.value, button, () => applyTheme(t.value));
         const next = await api.patchSettings({ theme: t.value });
         queryClient.setQueryData(['settings'], next);
        } catch (e) {
         applyTheme(current.theme);
         throw e;
        } finally {
         setPendingTheme(undefined);
        }
       });
      }}><t.icon size={18}/>{t.label}</button>;
     })}
    </MotionNav>
   </div>
   <div className="settings-block">
    <form onSubmit={e => {
     e.preventDefault();
     void action.run(async () => {
      try {
       new Intl.DateTimeFormat('zh-CN', { timeZone: zone });
      } catch {
       throw new Error('请输入有效的 IANA 时区，例如 Asia/Hong_Kong。');
      }
      const next = await api.patchSettings({ primary_timezone: zone });
      writeObservedSystemTimezone(webTimezoneScope(user.id), deviceTimezone());
      queryClient.setQueryData(['settings'], next);
     });
    }}>
     <fieldset disabled={action.busy}>
      <div className="settings-inline-form">
       <label>主时区<input required value={zone} onChange={e => setZone(e.target.value)} list="timezones" className="font-mono-time"/><datalist id="timezones">{[...new Set([deviceTimezone(), 'Asia/Hong_Kong', 'Asia/Shanghai', 'Asia/Tokyo', 'Europe/London', 'America/New_York', 'UTC'])].map(z => <option key={z} value={z}/>)}</datalist></label>
       <button type="submit">{action.busy ? '正在保存…' : '保存时区'}</button>
      </div>
      <p className="hint settings-block-hint">提醒与日期校验按主时区运行，页面时间按设备时区显示。确认后会沿用当前主时区，仅在系统时区变化时提示切换。</p>
     </fieldset>
    </form>
   </div>
  </>}
  {action.feedback}
 </Panel>;
}

function Security({ user }: { user: User }) {
 const action = useAction();
 const [old, setOld] = useState('');
 const [password, setPassword] = useState('');
 const [confirm, setConfirm] = useState('');
 const [setup, setSetup] = useState<{ secret: string; otpauth_uri: string } | null>(null);
 const [code, setCode] = useState('');
 const [disablePassword, setDisablePassword] = useState('');

 return <Panel id="security" title="账号安全" description={'当前账号 · ' + user.username} meta={<span className={'badge' + (user.totp_enabled ? ' is-active' : '')}>{user.totp_enabled ? '两步验证已启用' : '仅密码登录'}</span>}>
  <div className="settings-block">
   <form onSubmit={e => {
    e.preventDefault();
    void action.run(async () => {
     if (password !== confirm) throw new Error('两次输入的新密码不一致。');
     await api.password(old, password);
     setOld('');
     setPassword('');
     setConfirm('');
     await queryClient.invalidateQueries({ queryKey: ['sessions'] });
    }, '密码已更新，其他设备已退出登录。');
   }}>
    <fieldset disabled={action.busy}>
     <h3>修改密码</h3>
     <div className="settings-password-current">
      <label>当前密码<input type="password" required maxLength={1024} autoComplete="current-password" value={old} onChange={e => setOld(e.target.value)}/></label>
     </div>
     <div className="form-grid">
      <label>新密码<input type="password" required minLength={8} maxLength={1024} autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)}/></label>
      <label>确认新密码<input type="password" required minLength={8} maxLength={1024} autoComplete="new-password" value={confirm} onChange={e => setConfirm(e.target.value)}/></label>
     </div>
     <div className="actions"><button type="submit">更新密码</button></div>
    </fieldset>
   </form>
  </div>
  <div className="settings-block">
   <div className="settings-block-header">
    <h3><ShieldCheck size={17}/>两步验证 <span className={'badge' + (user.totp_enabled ? ' is-active' : '')}>{user.totp_enabled ? '已启用' : '未启用'}</span></h3>
   </div>
   {user.totp_enabled ? <form onSubmit={e => {
    e.preventDefault();
    void action.run(async () => {
     await api.totpDisable(disablePassword);
     setDisablePassword('');
     await queryClient.invalidateQueries({ queryKey: ['auth'] });
    }, '两步验证已关闭。');
   }}>
    <fieldset disabled={action.busy}>
     <div className="settings-inline-form">
      <label>输入账号密码以关闭<input type="password" required maxLength={1024} autoComplete="current-password" value={disablePassword} onChange={e => setDisablePassword(e.target.value)}/></label>
      <button className="danger" type="submit">关闭两步验证</button>
     </div>
    </fieldset>
   </form> : setup ? <>
    <p className="hint">将密钥或完整 URI 导入验证器，然后输入验证码以完成启用。请勿分享以下信息。</p>
    <div className="form-grid">
     <label>手动录入密钥<input readOnly value={setup.secret} className="font-mono-time"/></label>
     <form onSubmit={e => {
      e.preventDefault();
      void action.run(async () => {
       await api.totpEnable(code);
       setSetup(null);
       setCode('');
       await queryClient.invalidateQueries({ queryKey: ['auth'] });
      }, '两步验证已启用。');
     }}>
      <fieldset disabled={action.busy}>
       <label>六位验证码<input required inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="one-time-code" value={code} onChange={e => setCode(e.target.value)}/></label>
       <div className="actions"><button type="submit">验证并启用</button><button type="button" onClick={() => { setSetup(null); setCode(''); }}>取消</button></div>
      </fieldset>
     </form>
    </div>
    <label className="settings-uri-field">otpauth URI<textarea readOnly value={setup.otpauth_uri} className="font-mono-time" rows={3}/></label>
   </> : <div className="settings-block-bar">
    <p className="hint">登录时，在密码之外增加验证器验证码。</p>
    <button type="button" disabled={action.busy} onClick={() => void action.run(async () => setSetup(await api.totpSetup()), '密钥已生成，验证后才会启用。')}>设置两步验证</button>
   </div>}
  </div>
  {action.feedback}
 </Panel>;
}

function Devices() {
 const sessions = useQuery({ queryKey: ['sessions'], queryFn: api.sessions });
 const action = useAction();
 const countBadge = sessions.data ? <span className="badge">{sessions.data.length} 台设备</span> : undefined;
 return <Panel id="devices" title="已登录设备" description="管理可以访问个人空间的设备。" meta={countBadge}>
  {sessions.isPending ? <p role="status" className="muted">正在读取设备…</p> : sessions.error ? <LoadError error={sessions.error} retry={() => void sessions.refetch()}/> : sessions.data.length === 0 ? <div className="settings-empty muted">暂无其他登录设备。</div> : <ul className="item-list settings-card-list">{sessions.data.map(s => {
   const device = deviceDisplay(s.device_name, s.user_agent);
   return <li key={s.id} className={s.is_current ? 'is-current' : undefined}>
    <div>
     <h3>{device.title} {s.is_current && <span className="badge is-active">当前设备</span>}</h3>
     {device.subtitle && <p className="device-agent">{device.subtitle}</p>}
     <p className="font-mono-time">{s.ip_address} · 最近访问 {dateTime(s.last_seen_at)} · 到期 {dateTime(s.expires_at)}{s.remember_me ? ' · 已记住' : ''}</p>
    </div>
    {!s.is_current && <button className="danger" disabled={action.busy} onClick={() => void action.run(async () => { await api.revokeSession(s.id); await sessions.refetch(); }, '设备已注销。')}>注销</button>}
   </li>;
  })}</ul>}
  {action.feedback}
 </Panel>;
}

function TokenDialog({ token, onClose: closeImmediately }: { token: string; onClose: () => void }) {
 const ref = useRef<HTMLDialogElement>(null);
 const onClose = useDialogClose(ref, closeImmediately);
 const action = useAction();
 useEffect(() => { ref.current?.showModal(); }, []);
 return <Dialog onDismiss={onClose} ref={ref} aria-labelledby="token-title" onCancel={event => { event.preventDefault(); onClose(); }}>
  <h2 id="token-title">保存你的 API 令牌</h2>
  <p>明文只显示这一次。关闭后无法再次查看，请复制并妥善保存。</p>
  <label>令牌<textarea autoFocus readOnly value={token} rows={4} className="font-mono-time"/></label>
  <div className="actions"><button onClick={() => void action.run(async () => { if (!navigator.clipboard) throw new Error('当前浏览器无法自动复制，请选中令牌手动复制。'); await navigator.clipboard.writeText(token); }, '已复制。')}><Copy size={16}/>复制令牌</button><button className="primary" onClick={onClose}>我已保存，关闭</button></div>
  {action.feedback}
 </Dialog>;
}

function Tokens() {
 const tokens = useQuery({ queryKey: ['tokens'], queryFn: api.tokens });
 const action = useAction();
 const [name, setName] = useState('');
 const [scope, setScope] = useState<TokenInput['scope']>('read');
 const [expires, setExpires] = useState('');
 const [secret, setSecret] = useState('');

 return <Panel id="tokens" title="API 令牌" description={<>供脚本或外部工具访问数据，权限与登录设备分开管理。 <a className="settings-inline-link" href="/docs" target="_blank" rel="noopener noreferrer">OpenAPI 接口文档</a></>} meta={tokens.data && tokens.data.length > 0 ? <span className="badge">{tokens.data.filter(t => t.revoked_at === null).length} 个有效</span> : undefined}>
  <div className="settings-block">
   <form onSubmit={e => {
    e.preventDefault();
    void action.run(async () => {
     let expires_at: string | null = null;
     if (expires) {
      const date = new Date(expires);
      if (!Number.isFinite(date.getTime()) || date.getTime() <= Date.now()) throw new Error('过期时间必须晚于当前时间。');
      date.setMilliseconds(0);
      expires_at = date.toISOString();
     }
     const result = await api.createToken({ name, scope, expires_at });
     setSecret(result.token);
     setName('');
     setExpires('');
     await tokens.refetch();
    }, '令牌已创建。');
   }}>
    <fieldset disabled={action.busy}>
     <h3>创建令牌</h3>
     <div className="settings-token-row">
      <label>名称<input required maxLength={200} placeholder="例如：个人统计脚本" value={name} onChange={e => setName(e.target.value)}/></label>
      <label>权限<Select value={scope} onChange={e => setScope(e.target.value as TokenInput['scope'])}><option value="read">只读</option><option value="write">读写</option></Select></label>
     </div>
     <div className="settings-inline-form">
      <label>过期时间（可选，设备本地时间）<DateInput type="datetime-local" value={expires} onChange={e => setExpires(e.target.value)}/></label>
      <button type="submit"><Plus size={16}/>创建令牌</button>
     </div>
    </fieldset>
   </form>
  </div>
  <div className="settings-block">
   <div className="settings-block-header"><h3>已有令牌</h3></div>
   {tokens.isPending ? <p role="status" className="muted">正在读取令牌…</p> : tokens.error ? <LoadError error={tokens.error} retry={() => void tokens.refetch()}/> : tokens.data.length === 0 ? <div className="settings-empty muted">还没有 API 令牌。</div> : <ul className="item-list settings-card-list">{tokens.data.map(t => {
    const expired = t.expires_at !== null && timestampMilliseconds(t.expires_at) <= Date.now();
    const badgeClass = t.revoked_at !== null ? 'badge is-danger' : expired ? 'badge is-muted' : 'badge is-active';
    return <li key={t.id}>
     <div>
      <h3>{t.name}<span className={badgeClass}>{t.revoked_at !== null ? '已吊销' : expired ? '已过期' : t.scope === 'read' ? '只读' : '读写'}</span></h3>
      <p className="font-mono-time"><span className="token-prefix">{t.token_prefix}…</span> · 创建 {dateTime(t.created_at)}</p>
      <p>最近使用 {dateTime(t.last_used_at)} · {t.expires_at === null ? '永不过期' : '到期 ' + dateTime(t.expires_at)}</p>
     </div>
     {t.revoked_at === null && <button className="danger" disabled={action.busy} onClick={() => void action.run(async () => { await api.revokeToken(t.id); await tokens.refetch(); }, '令牌已吊销。')}>吊销</button>}
    </li>;
   })}</ul>}
  </div>
  {action.feedback}
  {secret && <TokenDialog token={secret} onClose={() => setSecret('')}/>}
 </Panel>;
}

export default function SettingsPage({ user }: { user: User }) {
 const [activeId, setActiveId] = useState<string>(() => {
  const hash = window.location.hash.replace('#settings-', '');
  return settingsSections.some(section => section.id === hash) ? hash : 'appearance';
 });
 const navRef = useRef<HTMLElement>(null);

 useEffect(() => {
  const syncHash = () => {
   const hash = window.location.hash.replace('#settings-', '');
   if (settingsSections.some(section => section.id === hash)) setActiveId(hash);
  };
  window.addEventListener('hashchange', syncHash);
  return () => window.removeEventListener('hashchange', syncHash);
 }, []);

 useEffect(() => {
  const panels = settingsSections.map(s => document.getElementById('settings-' + s.id)).filter((el): el is HTMLElement => el !== null);
  if (panels.length === 0) return;
  let frame = 0;
  const updateActive = () => {
   frame = 0;
   const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
   if (atBottom) {
    setActiveId(panels[panels.length - 1].id.replace('settings-', ''));
    return;
   }
   const threshold = Math.min(220, window.innerHeight * 0.28);
   let current = panels[0];
   for (const panel of panels) {
    if (panel.getBoundingClientRect().top <= threshold) current = panel;
    else break;
   }
   setActiveId(current.id.replace('settings-', ''));
  };
  const onScroll = () => {
   if (!frame) frame = window.requestAnimationFrame(updateActive);
  };
  updateActive();
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll, { passive: true });
  return () => {
   if (frame) window.cancelAnimationFrame(frame);
   window.removeEventListener('scroll', onScroll);
   window.removeEventListener('resize', onScroll);
  };
 }, []);

 useEffect(() => {
  const nav = navRef.current;
  if (!nav || nav.scrollWidth <= nav.clientWidth + 1) return;
  const link = nav.querySelector<HTMLElement>(`a[href="#settings-${activeId}"]`);
  if (!link) return;
  const viewStart = nav.scrollLeft;
  const viewEnd = viewStart + nav.clientWidth;
  if (link.offsetLeft >= viewStart && link.offsetLeft + link.offsetWidth <= viewEnd) return;
  const left = link.offsetLeft - (nav.clientWidth - link.offsetWidth) / 2;
  nav.scrollLeft = Math.max(0, left);
 }, [activeId]);

 return <div className="settings-page">
  <header className="settings-header">
   <div>
    <h1>设置</h1>
    <p className="page-description">管理外观、提醒、日历同步、活动分类与账号数据。</p>
   </div>
  </header>
  <div className="settings-layout">
   <MotionNav liquidGlass navRef={navRef} selected={activeId} className="settings-nav" aria-label="设置分组">
    {settingsGroups.map(group => <div key={group.label} className="settings-nav-group">
     <span className="settings-nav-caption">{group.label}</span>
     {group.items.map(section => {
      const Icon = section.icon;
      const isActive = activeId === section.id;
      return <a key={section.id} href={'#settings-' + section.id} className={isActive ? 'active' : undefined} aria-current={isActive ? 'true' : undefined} onClick={() => setActiveId(section.id)}><Icon size={16} aria-hidden="true"/><span>{section.label}</span></a>;
     })}
    </div>)}
   </MotionNav>
   <div className="settings-panels">
    <Appearance user={user}/>
    <RemindersPanel/>
    <GoogleCalendarPanel/>
    <CategoriesPanel/>
    <Security user={user}/>
    <Devices/>
    <Tokens/>
    <DataExchangePanel/>
   </div>
  </div>
 </div>;
}
