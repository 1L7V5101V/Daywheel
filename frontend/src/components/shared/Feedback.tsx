import { useState } from 'react';
export function useAction() {
 const [busy,setBusy] = useState(false); const [message,setMessage] = useState(''); const [failed,setFailed] = useState(false);
 async function run(action: () => Promise<unknown>, success = '已保存') { setBusy(true); setMessage(''); setFailed(false); try { await action(); setMessage(success); } catch(error) { setFailed(true); setMessage(error instanceof Error ? error.message : '操作失败，请重试。'); } finally { setBusy(false); } }
 return { busy, run, feedback: message ? <p role={failed ? 'alert' : 'status'} className={failed ? 'feedback error' : 'feedback'}>{message}</p> : null };
}
export function LoadError({ error, retry }: { error: Error; retry: () => void }) { return <div className="feedback error" role="alert">{error.message} <button type="button" onClick={retry}>重试</button></div>; }
