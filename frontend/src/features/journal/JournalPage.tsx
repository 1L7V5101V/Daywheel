import DateInput from '../../components/shared/DateInput';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Equal, Pencil, Archive, ArchiveRestore, ArrowUp, ArrowDown, Trash2 } from 'lucide-react';
import { journalApi, type JournalItem, type JournalEntries, type JournalEntry } from '../../api/journal';
import { queryClient } from '../../api/client';
import { LoadError } from '../../components/shared/Feedback';
import { selectedDate, shiftDate } from '../../lib/calendar';
import { localDate } from '../../lib/timewheel';
import { applyJournalEntry, canRecord, journalWeek, previewJournalEntry } from '../../lib/journal';
import JournalHeader from './JournalHeader';
import MotionNav from '../../components/shared/MotionNav';
import JournalItemEditor from './JournalItemEditor';
import JournalItemMenu from './JournalItemMenu';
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
 const [pendingEntry, setPendingEntry] = useState<{ week: string; entry: JournalEntry | { item_id: string; entry_date: string; count: 0 } }>();
 const [pendingItems, setPendingItems] = useState<JournalItem[]>();
 const locked = useRef(false);
 const [message, setMessage] = useState('');
 const [dragging, setDragging] = useState<string>();
 const drag = useRef<{ id: string; x: number; y: number } | undefined>(undefined);
 const today = entries.data?.server_today;
 const displayedEntries = entries.data && !entries.isPlaceholderData && pendingEntry?.week === week[0]
  ? applyJournalEntry(entries.data, pendingEntry.entry) : entries.data;
 const counts = new Map<string, number>();
 for (const entry of displayedEntries?.entries ?? []) {
  if (entry.entry_date === date) counts.set(entry.item_id, entry.count);
 }
 const writable = canRecord(date, today) && !entries.isPlaceholderData && !entries.error;
 const displayedItems = pendingItems ?? items.data ?? [];
 const active = displayedItems.filter(item => !item.archived_at).sort((a, b) => a.display_order - b.display_order);
 const visible = archived ? displayedItems.filter(item => item.archived_at) : active;
 const refresh = () => queryClient.invalidateQueries({ queryKey: ['journal'] });
 async function save(action: () => Promise<unknown>, mode: 'management' | 'record' = 'management') {
  if (locked.current) return; locked.current = true; setBusy(true); setMessage('');
  try {
   await action();
   // Count writes return the authoritative value. Management previews need the refreshed list.
   if (mode === 'record') void refresh();
   else await refresh();
  } catch (error) { setMessage('未保存：' + (error instanceof Error ? error.message.replace(/^未保存：/, '') : '请重试')); }
  finally { locked.current = false; setBusy(false); setPendingEntry(undefined); setPendingItems(undefined); }
 }
 function record(item: JournalItem, clear: boolean) {
  if (!writable || !entries.data) return;
  const base = entries.data;
  const item_id = item.id, entry_date = date;
  void save(async () => {
   const entry = clear ? { item_id, entry_date, count: 0 as const } : previewJournalEntry(base.entries, item_id, entry_date, new Date().toISOString());
   setPendingEntry({ week: week[0], entry });
   const result = await (clear ? journalApi.clear(item_id, entry_date) : journalApi.increment(item_id, entry_date));
   const queryKey = ['journal', 'entries', week[0]];
   // The previous count's refresh may still be in flight when this write completes.
   await queryClient.cancelQueries({ queryKey, exact: true });
   queryClient.setQueryData<JournalEntries>(queryKey, previous => previous ? applyJournalEntry(previous, result) : previous);
   if (result.count > 0 && !item.has_entries) {
    queryClient.setQueryData<JournalItem[]>(['journal', 'items'], previous =>
     previous?.map(row => row.id === item_id ? { ...row, has_entries: true } : row));
   }
  }, 'record');
 }
 function reorder(source: string, target: string) {
  if (source === target || busy) return;
  const ids = active.map(item => item.id); const from = ids.indexOf(source), to = ids.indexOf(target);
  if (from < 0 || to < 0) return; ids.splice(from, 1); ids.splice(to, 0, source);
  void save(() => {
   setPendingItems(displayedItems.map(item => {
    const display_order = ids.indexOf(item.id);
    return display_order < 0 ? item : { ...item, display_order };
   }));
   return journalApi.order(ids);
  });
 }
 function changeItem(item: JournalItem, action: 'archive' | 'restore' | 'delete') {
  void save(() => {
   setPendingItems(action === 'delete' ? displayedItems.filter(candidate => candidate.id !== item.id) :
    displayedItems.map(candidate => candidate.id === item.id ? { ...candidate, archived_at: action === 'archive' ? new Date().toISOString() : null } : candidate));
   return journalApi[action](item.id);
  });
 }
 return <section className="module-page journal-page" aria-busy={busy || entries.isFetching}><JournalHeader/>
  <div className="journal-toolbar journal-date-toolbar"><div className="date-navigation"><button type="button" className="date-today" disabled={!today} onClick={() => today && setSearch({ date: today })}>今天</button><button className="date-step" title="上一周" onClick={() => setSearch({ date: shiftDate(date, -7) })} aria-label="上一周"><ChevronLeft size={20}/></button><button className="date-step" title="下一周" onClick={() => setSearch({ date: shiftDate(date, 7) })} aria-label="下一周"><ChevronRight size={20}/></button></div><label><span className="sr-only">跳转日期</span><DateInput type="date" value={date} max={today} onChange={e => e.target.value && setSearch({ date: e.target.value })}/></label></div>
  <MotionNav liquidGlass selected={date} className="journal-week" aria-label="周历">{week.map((day, i) => <button key={day} disabled={!canRecord(day, today)} aria-current={day === date ? 'date' : undefined} onClick={() => setSearch({ date: day })}><span>周{'一二三四五六日'[i]}</span><strong className="font-mono-time">{Number(day.slice(8))}</strong><i className={displayedEntries?.recorded_dates.includes(day) ? 'recorded' : ''}/></button>)}</MotionNav>
  <div className="journal-toolbar journal-manage-toolbar">{manage && <button className="journal-archive-toggle" aria-pressed={archived} onClick={() => setArchived(!archived)}>{archived ? '查看活跃项目' : '查看已归档'}</button>}<button aria-pressed={manage} onClick={() => { setManage(!manage); setArchived(false); }}>{manage ? '完成管理' : '管理'}</button></div>
  {entries.data && date > entries.data.server_today && <p className="muted">未来日期仅供查看，不能打卡或清空。</p>}
  {message && <p className="feedback error" role="alert">{message}</p>}
  {items.error && <LoadError error={items.error} retry={() => void items.refetch()}/>}{entries.error && <LoadError error={entries.error} retry={() => void entries.refetch()}/>}
  {((items.isPending && !items.data) || (entries.isPending && !entries.data)) && <p role="status">正在读取身体日志…</p>}
  <div className={'journal-list' + (manage ? ' is-managing' : '')}>{visible.map(item => {
   const count = counts.get(item.id) ?? 0;
   const depth = count <= 0 ? 0 : [0, 30, 50, 70, 86, 100][Math.min(count, 5)];
   const cardTint = count <= 0 ? 0 : Math.min(34, 8 + count * 6);
   const itemStyle = !manage && count > 0
    ? { '--journal-color': item.color, '--journal-depth': `${depth}%`, '--journal-card-tint': `${cardTint}%` } as CSSProperties
    : undefined;
   return <div className={'journal-item' + (!manage && count > 0 ? ' has-count' : '') + (dragging === item.id ? ' dragging' : '')} key={item.id} data-journal-id={item.id} style={itemStyle}>
    {manage && !archived && <button className="journal-grip" aria-label={'拖动排序 ' + item.name} disabled={busy} title="拖动排序，或按 Alt + 方向键移动" aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" onKeyDown={event => { if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return; event.preventDefault(); const target = active[active.indexOf(item) + (event.key === 'ArrowUp' ? -1 : 1)]; if (target) reorder(item.id, target.id); }} onClick={e => e.stopPropagation()} onPointerDown={e => { if (busy) return; e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); drag.current = { id: item.id, x: e.clientX, y: e.clientY }; }} onPointerMove={e => { if (drag.current && Math.hypot(e.clientX - drag.current.x, e.clientY - drag.current.y) > 6) setDragging(item.id); }} onPointerCancel={() => { drag.current = undefined; setDragging(undefined); }} onPointerUp={e => {
     const start = drag.current; drag.current = undefined; setDragging(undefined);
     if (!start || Math.hypot(e.clientX - start.x, e.clientY - start.y) <= 6) return;
     const target = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-journal-id]')?.dataset.journalId;
     if (target) reorder(start.id, target);
    }}><Equal size={16} strokeWidth={1.5}/></button>}
    {manage ? <button className="journal-card-body journal-edit-row" disabled={busy} aria-label={'编辑 ' + item.name} onClick={() => setEditor({ item })}><span className="journal-emoji">{item.icon}</span><span>{item.name}</span></button> : <><button className="journal-card-body" disabled={busy || !writable || archived || count >= 99 || manage} aria-label={`${item.name}，${count} 次，点击加一次`} onClick={() => record(item, false)}><span className="journal-emoji">{item.icon}</span><span>{item.name}</span></button>
    <button className={'journal-count' + (count ? ' filled' : '')} aria-label={`清空 ${item.name}，当前 ${count} 次`} title={count ? `已记录 ${count} 次，点击清空` : undefined} disabled={busy || !writable || archived || manage || count === 0} onClick={e => { e.stopPropagation(); record(item, true); }}><span className="journal-depth-dot" aria-hidden="true"/></button></>}
    {manage && <JournalItemMenu name={item.name} disabled={busy} actions={[
     { label: '编辑', icon: <Pencil size={17}/>, run: () => setEditor({ item }) },
     ...(!archived ? [
      { label: '上移', icon: <ArrowUp size={17}/>, disabled: active[0]?.id === item.id, run: () => reorder(item.id, active[active.indexOf(item) - 1].id) },
      { label: '下移', icon: <ArrowDown size={17}/>, disabled: active.at(-1)?.id === item.id, run: () => reorder(item.id, active[active.indexOf(item) + 1].id) },
     ] : []),
     { label: archived ? '恢复' : '归档', icon: archived ? <ArchiveRestore size={17}/> : <Archive size={17}/>, run: () => changeItem(item, archived ? 'restore' : 'archive') },
     ...(!item.has_entries ? [{ label: '删除', icon: <Trash2 size={17}/>, danger: true, run: () => changeItem(item, 'delete') }] : []),
    ]}/>}

   </div>;
  })}</div>
  {!items.isPending && !items.error && !visible.length && <p className="muted">{archived ? '没有已归档的日志项。' : '还没有日志项，新增一项开始记录。'}</p>}
  <button type="button" className="journal-add" disabled={busy} onClick={() => setEditor({})}>+ 新增</button>
  {editor && <JournalItemEditor item={editor.item} onClose={() => setEditor(undefined)} onSaved={refresh}/>}
 </section>;
}
