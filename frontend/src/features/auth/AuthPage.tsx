import { Checkbox } from '../../components/shared/ChoiceControls';
import ActionButton from '../../components/shared/ActionButton';
import { sweepLoginTransition, warmThemeSweep } from '../../components/shared/glassEffects';
import { useRef, useState } from 'react';
import { CircleDashed, ArrowLeft } from 'lucide-react';
import { api } from '../../api';
import { queryClient } from '../../api/client';
import { useAction } from '../../components/shared/Feedback';
import { deviceTimezone } from '../../lib/theme';
export default function AuthPage({ initialized }: { initialized: boolean }) {
 const [username,setUsername]=useState(''); const [password,setPassword]=useState(''); const [confirm,setConfirm]=useState(''); const [remember,setRemember]=useState(false); const [challenge,setChallenge]=useState(''); const [code,setCode]=useState(''); const [succeeded,setSucceeded]=useState(false); const submitButton=useRef<HTMLButtonElement>(null); const action=useAction();
 async function submit() {
  setSucceeded(false);
  if(challenge) {
   const result=await api.loginTotp(challenge,code);
   setSucceeded(true);
   sweepLoginTransition(submitButton.current, () => queryClient.setQueryData(['auth'],{ initialized:true,user:result.user }));
   return;
  }
  if(!initialized) {
   if(password!==confirm) throw new Error('两次输入的密码不一致。');
   await api.setup({ username,password,primary_timezone:deviceTimezone() });
   setPassword(''); setConfirm(''); setSucceeded(true);
   await queryClient.invalidateQueries({queryKey:['auth']});
   return;
  }
  const result=await api.login({ username,password,remember_me:remember });
  setPassword('');
  if(result.totp_required) { setChallenge(result.totp_challenge_token); return; }
  setSucceeded(true);
  sweepLoginTransition(submitButton.current, () => queryClient.setQueryData(['auth'],{initialized:true,user:result.user}));
 }
 return <main className="auth-page"><div className="auth-intro"><a className="brand" href="/"><CircleDashed size={28}/><span>Daywheel</span></a><div><h1>让每一天，<br/>留下自己的刻度。</h1><p>时间、待办与身体状态。<br/>在一个安静的地方，照顾日常。</p><div className="palette" aria-hidden="true">{['blue','green','purple','pink','orange','gray'].map(c=><i key={c} style={{background:'var(--'+c+')'}}/>)}</div></div><small>你的日常，由你记录。</small></div><section className="auth-form"><h2>{challenge ? '两步验证' : initialized ? '欢迎回来' : '开始使用 Daywheel'}</h2><p>{challenge ? '打开验证器，输入当前的六位验证码。' : initialized ? '登录你的个人空间。' : '创建唯一的管理员账号。主时区将使用 '+deviceTimezone()+'。'}</p><form onSubmit={e=>{e.preventDefault();void action.run(submit,challenge ? '已登录' : initialized ? '' : '账号已创建，请登录。');}}><fieldset disabled={action.busy}>{challenge ? <label>验证码<input autoFocus required autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} value={code} onChange={e=>setCode(e.target.value)} className="font-mono-time"/></label> : <><label>用户名<input required maxLength={200} autoComplete="username" value={username} onChange={e=>setUsername(e.target.value)}/></label><label>密码<input required type="password" minLength={initialized?undefined:8} maxLength={1024} autoComplete={initialized?'current-password':'new-password'} value={password} onChange={e=>setPassword(e.target.value)}/></label>{!initialized && <label>确认密码<input required type="password" minLength={8} maxLength={1024} autoComplete="new-password" value={confirm} onChange={e=>setConfirm(e.target.value)}/></label>}{initialized && <label className="check"><Checkbox checked={remember} onChange={e=>setRemember(e.target.checked)}/>记住此设备（90 天）</label>}</> }<ActionButton ref={submitButton} className="primary" type="submit" status={action.busy ? 'pending' : succeeded ? 'success' : 'idle'} pendingLabel="正在处理…" successLabel={initialized ? '已登录' : '已创建'} onPointerEnter={warmThemeSweep} onFocus={warmThemeSweep}>{challenge ? '验证并登录' : initialized ? '登录' : '创建账号'}</ActionButton>{challenge && <button type="button" onClick={()=>{setChallenge('');setCode('');setSucceeded(false);}}><ArrowLeft size={16}/>返回密码登录</button>}</fieldset>{action.feedback}</form></section></main>;
}
