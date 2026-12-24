import { useEffect, useRef, useState } from 'react';
import GlassSurface from './GlassSurface';
import { triggerGather } from './glassEffects';

function ToastNotice({ message, failed, delayed = false }: { message: string; failed: boolean; delayed?: boolean }) {
 const ref = useRef<HTMLParagraphElement>(null);
 useEffect(() => {
  if (delayed) return;
  return triggerGather(ref.current, 34);
 }, [message, failed, delayed]);
 return (
  <p
   ref={ref}
   role={failed ? 'alert' : 'status'}
   data-glass-host=""
   className={(failed ? 'feedback error action-toast' : 'feedback action-toast') + (delayed ? ' action-toast-delayed' : '')}
  >
   <GlassSurface tint={0.68} blur={10.25} slack={{ x: 64, y: 96, fixedWidth: true }}/>
   <span>{message}</span>
  </p>
 );
}

export function useAction() {
 const [busy, setBusy] = useState(false);
 const [message, setMessage] = useState('');
 const [failed, setFailed] = useState(false);
 const running = useRef(false);
 useEffect(() => { if (!message || failed) return; const timer = setTimeout(() => setMessage(''), 3000); return () => clearTimeout(timer); }, [message, failed]);
 async function run(action: () => Promise<unknown>, success = '已保存') {
  if (running.current) return;
  running.current = true; setBusy(true); setMessage(''); setFailed(false);
  try { await action(); setMessage(success); }
  catch (error) { setFailed(true); setMessage(error instanceof Error ? error.message : '操作失败，请重试。'); }
  finally { running.current = false; setBusy(false); }
 }
 return {
  busy,
  run,
  feedback: message
   ? <ToastNotice key={message + String(failed)} message={message} failed={failed}/>
   : busy
    ? <ToastNotice message="正在处理…" failed={false} delayed/>
    : null,
 };
}

export function LoadError({ error, retry }: { error: Error; retry: () => void }) { return <div className="feedback error" role="alert">{error.message} <button type="button" onClick={retry}>重试</button></div>; }
