import { useEffect, useRef, useState } from 'react';
import { journalApi, type JournalItem } from '../../api/journal';
import { journalColors, journalEmojis } from '../../lib/journal';
export default function JournalItemEditor({ item, onClose, onSaved }: { item?: JournalItem; onClose: () => void; onSaved: () => Promise<void> }) {
 const dialog = useRef<HTMLDialogElement>(null);
 const [name, setName] = useState(item?.name ?? '');
 const [icon, setIcon] = useState(item?.icon ?? '💧');
 const [color, setColor] = useState(item?.color ?? journalColors[0]);
 const [busy, setBusy] = useState(false);
 const [error, setError] = useState('');
 useEffect(() => { dialog.current?.showModal(); }, []);
 return <dialog ref={dialog} onCancel={event => { if (busy) event.preventDefault(); else onClose(); }} aria-labelledby="journal-editor-title"><form onSubmit={async event => {
  event.preventDefault(); if (busy) return; setBusy(true); setError('');
  try { const body = { name: name.trim(), icon: icon.trim(), color }; if (item) await journalApi.patch(item.id, body); else await journalApi.create(body); await onSaved(); onClose(); }
  catch (error) { setError(error instanceof Error ? error.message : '未保存，请重试'); } finally { setBusy(false); }
 }}><h2 id="journal-editor-title">{item ? '编辑日志项' : '新增日志项'}</h2><fieldset disabled={busy} className="journal-editor-fields"><label>名称<input autoFocus required maxLength={100} value={name} onChange={e => setName(e.target.value)}/></label><label>Emoji 图标<input required value={icon} onChange={e => setIcon(e.target.value)}/></label><div className="actions" aria-label="常用 Emoji">{journalEmojis.map(emoji => <button type="button" key={emoji} aria-pressed={icon === emoji} onClick={() => setIcon(emoji)}>{emoji}</button>)}</div><p>颜色</p><div className="actions" aria-label="莫兰迪色板">{journalColors.map(value => <button type="button" key={value} aria-label={value} aria-pressed={color === value} className="journal-swatch" style={{ background: value }} onClick={() => setColor(value)}/>)}</div><div className="actions"><button type="submit" className="primary" disabled={!name.trim() || !icon.trim()}>保存</button><button type="button" onClick={onClose}>取消</button></div></fieldset>{error && <p role="alert" className="feedback error">{error}</p>}</form></dialog>;
}
