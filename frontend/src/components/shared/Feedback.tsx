import { useEffect, useRef, useState } from 'react';
export function useAction() {
 const [busy,setBusy] = useState(false); const [message,setMessage] = useState(''); const [failed,setFailed] = useState(false);
 const running = useRef(false);
 useEffect(() => { if (!message || failed) return; const timer = setTimeout(() => setMessage(''), 3000); return () => clearTimeout(timer); }, [message, failed]);
 async function run(action: () => Promise<unknown>, success = '已保存') { if (running.current) return; running.current = true; setBusy(true); setMessage(''); setFailed(false); try { await action(); setMessage(success); } catch(error) { setFailed(true); setMessage(error instanceof Error ? error.message : '操作失败，请重试。'); } finally { running.current = false; setBusy(false); } }
 return { busy, run, feedback: message ? <p role={failed ? 'alert' : 'status'} className={failed ? 'feedback error action-toast' : 'feedback action-toast'}>{message}</p> : busy ? <p role="status" className="feedback action-toast action-toast-delayed">正在处理…</p> : null };
}
export function LoadError({ error, retry }: { error: Error; retry: () => void }) { return <div className="feedback error" role="alert">{error.message} <button type="button" onClick={retry}>重试</button></div>; }
