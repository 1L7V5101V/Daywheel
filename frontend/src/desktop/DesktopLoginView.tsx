import { useEffect, useState } from 'react';
import { CircleDashed } from 'lucide-react';
import { api } from '../api';
import type { User } from '../api/types';
import { defaultDesktopServerUrl, type DesktopBridge } from './desktopBridge';

export default function DesktopLoginView({ bridge, serverUrl, onLogin }: { bridge: DesktopBridge; serverUrl: string; onLogin: (user: User) => void }) {
 const fallbackServer = defaultDesktopServerUrl();
 const [server, setServer] = useState(serverUrl || fallbackServer);
 useEffect(() => { if (!server && serverUrl) setServer(serverUrl); }, [server, serverUrl]);
 const [username, setUsername] = useState('');
 const [password, setPassword] = useState('');
 const [remember, setRemember] = useState(false);
 const [challenge, setChallenge] = useState('');
 const [code, setCode] = useState('');
 const [busy, setBusy] = useState(false);
 const [error, setError] = useState('');
 const [uninitialized, setUninitialized] = useState(false);
 async function submit() {
  if (busy) return;
  setBusy(true); setError('');
  try {
   if (challenge) { const result = await api.loginTotp(challenge, code); onLogin(result.user); return; }
   await bridge.setServerUrl(server);
   const status = await api.status();
   if (!status.initialized) { setUninitialized(true); return; }
   setUninitialized(false);
   const result = await api.login({ username, password, remember_me: remember });
   setPassword('');
   if (result.totp_required) setChallenge(result.totp_challenge_token);
   else onLogin(result.user);
  } catch (failure) { setError((failure as Error).message); }
  finally { setBusy(false); }
 }
 return <section className="desktop-login">
  <h1><CircleDashed size={23}/>Daywheel</h1>
  <p>{challenge ? '输入验证器中的六位验证码' : '连接你的个人服务器'}</p>
  <form onSubmit={event => { event.preventDefault(); void submit(); }}>
   <fieldset disabled={busy}>
    {challenge ? <label>验证码<input autoFocus required autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} value={code} onChange={e => setCode(e.target.value)}/></label> : <>
     <label>服务器地址<input type="url" placeholder={fallbackServer || 'http://127.0.0.1:8000'} value={server} onChange={e => { setServer(e.target.value); setUninitialized(false); }} autoComplete="url"/></label>
     <label>用户名<input required maxLength={200} autoComplete="username" value={username} onChange={e => setUsername(e.target.value)}/></label>
     <label>密码<input required type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)}/></label>
     <label className="desktop-check"><input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)}/>记住此设备</label>
    </>}
    <button type="submit" className="desktop-primary">{busy ? '正在连接…' : challenge ? '验证并登录' : '登录'}</button>
    {challenge && <button type="button" onClick={() => { setChallenge(''); setCode(''); }}>返回密码登录</button>}
   </fieldset>
  </form>
  {uninitialized && <div role="status">服务器尚未初始化，请先在 Web 端创建账号。<button onClick={() => void bridge.openWebUrl('/')}>打开初始化页面</button></div>}
  {error && <p role="alert">{error}</p>}
 </section>;
}
