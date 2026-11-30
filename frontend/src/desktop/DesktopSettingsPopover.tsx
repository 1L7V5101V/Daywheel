import { useEffect, useRef } from 'react';
import type { DesktopBridge, DesktopState } from './desktopBridge';

export default function DesktopSettingsPopover({ bridge, state, onState, onSync, onLogout, onClose, notice, busy }: {
 bridge: DesktopBridge; state: DesktopState; onState: (state: DesktopState) => void; onSync: () => void; onLogout: () => void; onClose: () => void; notice: (message: string) => void; busy: boolean;
}) {
 const ref = useRef<HTMLDivElement>(null);
 useEffect(() => {
  const focus = document.activeElement as HTMLElement;
  ref.current?.querySelector('button')?.focus();
  const close = (e: PointerEvent) => { if (!(e.target as Element).closest('.desktop-settings, .desktop-settings-trigger')) onClose(); };
  const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { onClose(); focus?.focus(); } };
  document.addEventListener('pointerdown', close); document.addEventListener('keydown', key);
  return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', key); };
 }, [onClose]);
 function change(action: Promise<DesktopState>) { void action.then(onState).catch(error => notice(error.message)); }
 return <div ref={ref} className="desktop-settings" role="dialog" aria-label="桌面设置">
  <button onClick={() => change(bridge.setWindowMode(state.mode === 'interactive' ? 'display' : 'interactive'))}>{state.mode === 'interactive' ? '切换展示模式' : '切换操作模式'}</button>
  <label>窗口透明度 <output className="font-mono-time">{Math.round(state.opacity * 100)}%</output><input aria-label="窗口透明度" type="range" min="0.35" max="1" step="0.01" value={state.opacity} onChange={e => change(bridge.setOpacity(Number(e.target.value)))}/></label>
  <label className="desktop-check"><input type="checkbox" checked={state.alwaysOnTop} onChange={e => change(bridge.setAlwaysOnTop(e.target.checked))}/>窗口置顶</label>
  <label className="desktop-check"><input type="checkbox" checked={state.autostart} onChange={e => change(bridge.setAutostart(e.target.checked))}/>开机自启动</label>
  <button disabled={busy} onClick={onSync}>立即同步</button>
  <button onClick={() => void bridge.openWebUrl('/timewheel').catch(e => notice(e.message))}>打开 Web 端</button>
  <button disabled={busy} onClick={onLogout}>切换服务器 / 退出登录</button>
  <small>{state.shortcut} 切换模式 · Alt 临时操作</small>
  {state.shortcutError && <p role="alert">快捷键注册失败：{state.shortcutError}</p>}
 </div>;
}
