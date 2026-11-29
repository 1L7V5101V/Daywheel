import { useEffect, useRef, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { GripVertical } from 'lucide-react';
import { journalApi, type JournalItem, type JournalEntries } from '../../api/journal';
import { queryClient } from '../../api/client';
import { LoadError } from '../../components/shared/Feedback';
import { selectedDate, shiftDate } from '../../lib/calendar';
import { localDate } from '../../lib/timewheel';
import { applyJournalEntry, canRecord, journalWeek } from '../../lib/journal';
import JournalHeader from './JournalHeader';
import JournalItemEditor from './JournalItemEditor';
export default function JournalPage() {
 const [search, setSearch] = useSearchParams();
 const [initialToday, setInitialToday] = useState<string>();
 const date = selectedDate(search.toString(), initialToday ?? localDate());
 const week = journalWeek(date);
 const items = useQuery({ queryKey: ['journal', 'items'], queryFn: () => journalApi.items(true) });
 const entries = useQuery({ queryKey: ['journal', 'entries', week[0]], queryFn: () => journalApi.entries(week[0], week[6]), placeholderData: keepPreviousData });
 useEffect(() => { if (entries.data) setInitialToday(entries.data.server_today); }, [entries.data]);
 const [manage, setManage] = useState(false);
 const [archived, setArchived] = useState(false);
 const [editor, setEditor] = useState<{ item?: JournalItem }>();
 const [busy, setBusy] = useState(false);
 const locked = useRef(false);
 const [message, setMessage] = useState('');
 const [dragging, setDragging] = useState<string>();
 const drag = useRef<{ id: string; x: number; y: number } | undefined>(undefined);
 const today = entries.data?.server_today;
 const writable = canRecord(date, today) && !entries.isPlaceholderData && !entries.error;
 const active = (items.data ?? []).filter(item => !item.archived_at).sort((a, b) => a.display_order - b.display_order);
 const visible = archived ? (items.data ?? []).filter(item => item.archived_at) : active;
 const refresh = () => queryClient.invalidateQueries({ queryKey: ['journal'] });
 async function save(action: () => Promise<unknown>) {
  if (locked.current) return; locked.current = true; setBusy(true); setMessage('');
  try { await action(); await refresh(); } catch (error) { setMessage('未保存：' + (error instanceof Error ? error.message.replace(/^未保存：/, '') : '请重试')); }
  finally { locked.current = false; setBusy(false); }
 }
 function reorder(source: string, target: string) {
  if (source === target || busy) return;
  const ids = active.map(item => item.id); const from = ids.indexOf(source), to = ids.indexOf(target);
  if (from < 0 || to < 0) return; ids.splice(from, 1); ids.splice(to, 0, source);
  void save(() => journalApi.order(ids));
 }
 return <section className="module-page journal-page" aria-busy={busy || entries.isFetching}><JournalHeader/>
  <div className="journal-toolbar"><div className="actions"><button onClick={() => setSearch({ date: shiftDate(date, -7) })} aria-label="上一周">上一周</button><button disabled={!today} onClick={() => today && setSearch({ date: today })}>今天</button><button onClick={() => setSearch({ date: shiftDate(date, 7) })} aria-label="下一周">下一周</button></div><label>跳转日期<input type="date" value={date} max={today} onChange={e => e.target.value && setSearch({ date: e.target.value })}/></label></div>
  <nav className="journal-week" aria-label="周历">{week.map((day, i) => <button key={day} disabled={!canRecord(day, today)} aria-current={day === date ? 'date' : undefined} onClick={() => setSearch({ date: day })}><span>周{'一二三四五六日'[i]}</span><strong className="font-mono-time">{Number(day.slice(8))}</strong><i className={entries.data?.recorded_dates.includes(day) ? 'recorded' : ''}/></button>)}</nav>
  <div className="journal-toolbar"><p className="font-mono-time">{date}</p><button aria-pressed={manage} onClick={() => { setManage(!manage); setArchived(false); }}>{manage ? '完成管理' : '管理'}</button></div>
  {entries.data && date > entries.data.server_today && <p className="muted">未来日期仅供查看，不能打卡或清空。</p>}
  {message && <p className="feedback error" role="alert">{message}</p>}
  {items.error && <LoadError error={items.error} retry={() => void items.refetch()}/>}{entries.error && <LoadError error={entries.error} retry={() => void entries.refetch()}/>}
  {((items.isPending && !items.data) || (entries.isPending && !entries.data)) && <p role="status">正在读取身体日志…</p>}
  {manage && <button aria-pressed={archived} onClick={() => setArchived(!archived)}>{archived ? '查看活跃项目' : '查看已归档'}</button>}
  <div className="journal-list">{visible.map(item => {
   const count = entries.data?.entries.find(entry => entry.item_id === item.id && entry.entry_date === date)?.count ?? 0;
   return <div className={'journal-item' + (dragging === item.id ? ' dragging' : '')} key={item.id} data-journal-id={item.id}>
    {!archived && <button className="journal-grip" aria-label={'拖动排序 ' + item.name} disabled={busy} onClick={e => e.stopPropagation()} onPointerDown={e => { if (busy) return; e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); drag.current = { id: item.id, x: e.clientX, y: e.clientY }; }} onPointerMove={e => { if (drag.current && Math.hypot(e.clientX - drag.current.x, e.clientY - drag.current.y) > 6) setDragging(item.id); }} onPointerCancel={() => { drag.current = undefined; setDragging(undefined); }} onPointerUp={e => {
     const start = drag.current; drag.current = undefined; setDragging(undefined);
     if (!start || Math.hypot(e.clientX - start.x, e.clientY - start.y) <= 6) return;
     const target = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-journal-id]')?.dataset.journalId;
     if (target) reorder(start.id, target);
    }}><GripVertical size={18}/></button>}
    <button className="journal-card-body" disabled={busy || !writable || archived || count >= 99 || manage} aria-label={`${item.name}，${count} 次，点击加一次`} onClick={() => void save(async () => { const result = await journalApi.increment(item.id, date); queryClient.setQueryData<JournalEntries>(['journal', 'entries', week[0]], previous => previous ? applyJournalEntry(previous, result) : previous); })}><span className="journal-emoji">{item.icon}</span><span>{item.name}</span></button>
    <button className={'journal-count font-mono-time' + (count ? ' filled' : '')} style={count ? { background: 'var(--text)' } : undefined} aria-label={`清空 ${item.name}，当前 ${count} 次`} disabled={busy || !writable || archived || manage || count === 0} onClick={e => { e.stopPropagation(); void save(async () => { const result = await journalApi.clear(item.id, date); queryClient.setQueryData<JournalEntries>(['journal', 'entries', week[0]], previous => previous ? applyJournalEntry(previous, result) : previous); }); }}>{count || ''}</button>
    {manage && <div className="journal-item-actions"><button disabled={busy} onClick={() => setEditor({ item })}>编辑</button><button disabled={busy} onClick={() => void save(() => archived ? journalApi.restore(item.id) : journalApi.archive(item.id))}>{archived ? '恢复' : '归档'}</button>{!item.has_entries && <button disabled={busy} className="danger" onClick={() => void save(() => journalApi.delete(item.id))}>删除</button>}{!archived && <><button aria-label={'上移 ' + item.name} disabled={busy || active[0]?.id === item.id} onClick={() => reorder(item.id, active[active.indexOf(item) - 1].id)}>上移</button><button aria-label={'下移 ' + item.name} disabled={busy || active.at(-1)?.id === item.id} onClick={() => reorder(item.id, active[active.indexOf(item) + 1].id)}>下移</button></>}</div>}
   </div>;
  })}</div>
  {!items.isPending && !items.error && !visible.length && <p className="muted">{archived ? '没有已归档的日志项。' : '还没有日志项，新增一项开始记录。'}</p>}
  <button className="journal-add" disabled={busy} onClick={() => setEditor({})}>+ 新增</button>
  {editor && <JournalItemEditor item={editor.item} onClose={() => setEditor(undefined)} onSaved={refresh}/>}
 </section>;
}
