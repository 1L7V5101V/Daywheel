import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TodoResponse } from '../../api/todos';
import { todosApi } from '../../api/todos';
import { activeUndo, formatTodoDate, hasDuplicate, latestUndo, matchesTodo, normalizeTitle, previewNewTodo, pushUndo, sortTodos, todoFailure, type UndoEntry } from '../../lib/todo';
import { LoadError } from '../../components/shared/Feedback';
import NumberPop from '../../components/shared/NumberPop';
import { dissolveElement } from '../../components/shared/SnapDissolve';
import { Plus, X, ListTodo, Search } from 'lucide-react';

export default function TodoPage() {
 const [todos, setTodos] = useState<TodoResponse[]>([]);
 const [query, setQuery] = useState('');
 const [ready, setReady] = useState(false);
 const [error, setError] = useState<Error | null>(null);
 const [more, setMore] = useState(false);
 const [pageFailed, setPageFailed] = useState(false);
 const [exclusive, setExclusive] = useState(false);
 const lock = useRef(false);
 const pending = useRef(new Set<string>());
 const [toggling, setToggling] = useState<ReadonlySet<string>>(new Set());
 const busy = exclusive || toggling.size > 0;
 const offset = useRef(0);
 const [menu, setMenu] = useState<string | null>(null);
 const menuRef = useRef<HTMLDivElement>(null);
 const [editing, setEditing] = useState<string | null>(null);
 const [draft, setDraft] = useState('');
 const [stack, setStack] = useState<UndoEntry[]>([]);
 const [notice, setNotice] = useState('');
 const sentinel = useRef<HTMLDivElement>(null);
 const mounted = useRef(true);
 useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
 const load = useCallback(async (initial = false) => {
  if (lock.current || pending.current.size) return;
  lock.current = true; setExclusive(true);
  try {
   const result = await todosApi.list('', 50, initial ? 0 : offset.current);
   if (!mounted.current) return;
   offset.current = (initial ? 0 : offset.current) + result.completed.length;
   setTodos(previous => initial ? [...result.incomplete, ...result.completed] : [...new Map([...previous, ...result.completed].map(todo => [todo.id, todo])).values()]);
   setMore(result.has_more_completed); setReady(true); setError(null); setPageFailed(false);
  } catch (failure) { if (mounted.current) { setError(failure instanceof Error ? failure : new Error('加载失败')); setPageFailed(true); } }
  finally { lock.current = false; if (mounted.current) setExclusive(false); }
 }, []);
 useEffect(() => { void load(true); }, [load]);
 useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(''), 4000); return () => clearTimeout(timer); }, [notice]);
 const expireUndo = useCallback(() => setStack(previous => activeUndo(previous, Date.now())), []);
 useEffect(() => {
  if (!menu) return;
  const panel = menuRef.current;
  (panel?.querySelector<HTMLButtonElement>('button:not(:disabled)') ?? panel)?.focus();
  const close = (event: PointerEvent) => { if (!menuRef.current?.contains(event.target as Node)) setMenu(null); };
  document.addEventListener('pointerdown', close);
  return () => document.removeEventListener('pointerdown', close);
 }, [menu]);
 const searching = !!normalizeTitle(query);
 useEffect(() => {
  if (!ready || searching || !more || busy || pageFailed || !sentinel.current || typeof IntersectionObserver === 'undefined') return;
  const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) void load(); }, { rootMargin: '120px' });
  observer.observe(sentinel.current); return () => observer.disconnect();
 }, [ready, searching, more, busy, pageFailed, load]);
 const duplicate = searching && hasDuplicate(todos, query);
 // Different rows can finish in either order. Only replace or roll back the affected row.
 const toggle = useCallback(async (todo: TodoResponse) => {
  const { id, completed_at } = todo;
  if (lock.current || pending.current.has(id)) return;
  pending.current.add(id);
  setToggling(new Set(pending.current));
  setMenu(null); setNotice('');
  const replace = (next: TodoResponse) => setTodos(rows => rows.map(row => row.id === id ? next : row));
  const at = new Date().toISOString();
  replace({ ...todo, completed_at: completed_at ? null : at, incomplete_since: completed_at ? at : todo.incomplete_since });
  try {
   const saved = await (completed_at ? todosApi.uncomplete(id) : todosApi.complete(id));
   if (!mounted.current) return;
   replace(saved);
   offset.current = Math.max(0, offset.current + Number(!!saved.completed_at) - Number(!!completed_at));
  } catch (failure) {
   if (!mounted.current) return;
   const feedback = todoFailure(failure, 'toggle');
   setNotice(feedback.message);
   if (feedback.remove) {
    setTodos(rows => rows.filter(row => row.id !== id));
    if (completed_at) offset.current = Math.max(0, offset.current - 1);
   } else replace(todo);
  } finally {
   pending.current.delete(id);
   if (mounted.current) setToggling(new Set(pending.current));
  }
 }, []);
 async function act(operation: 'create' | 'rename' | 'delete' | 'restore', todo?: TodoResponse) {
  if (lock.current || pending.current.size) return;
  if (operation === 'create' && (!searching || duplicate)) return;
  if (operation === 'rename' && !draft.trim()) return;
  if (operation === 'restore' && !activeUndo(stack, Date.now()).some(entry => entry.todo.id === todo?.id)) return;
  lock.current = true; setExclusive(true); setMenu(null); setNotice('');
  const at = new Date().toISOString();
  const title = query.trim();
  const original = todos;
  if (operation === 'create') {
   setTodos([...todos, previewNewTodo(title, at)]);
   setQuery('');
  } else if (todo) {
   if (operation === 'delete') {
    dissolveElement(document.getElementById('todo-' + todo.id));
    setTodos(todos.filter(item => item.id !== todo.id));
   }
   else if (operation === 'restore') setTodos([...todos, { ...todo, deleted_at: null }]);
   else if (operation === 'rename') {
    setTodos(todos.map(item => item.id === todo.id ? { ...item, title: draft.trim(), normalized_title: normalizeTitle(draft) } : item));
    setEditing(null);
   }
  }
  try {
   let result: TodoResponse | undefined;
   if (operation === 'create') result = await todosApi.create(title);
   else if (todo) {
    if (operation === 'delete') await todosApi.delete(todo.id);
    else if (operation === 'rename') result = await todosApi.rename(todo.id, draft.trim());
    else if (operation === 'restore') result = await todosApi.restore(todo.id);
   }
   if (!mounted.current) return;
   if (operation === 'delete' && todo) {
    const time = Date.now(); setStack(previous => pushUndo(previous, todo, time));
    if (todo.completed_at) offset.current = Math.max(0, offset.current - 1);
   } else if (result) {
    const saved = result;
    setTodos([...original.filter(item => item.id !== saved.id), saved]);
    const wasCompleted = operation !== 'restore' && !!todo?.completed_at;
    offset.current = Math.max(0, offset.current + Number(!!saved.completed_at) - Number(wasCompleted));
    if (operation === 'restore') setStack(previous => previous.filter(entry => entry.todo.id !== saved.id));
   }
  } catch (failure) {
   if (!mounted.current) return;
   const feedback = todoFailure(failure, operation); setNotice(feedback.message);
   setTodos(original);
   if (operation === 'create') setQuery(current => current || query);
   if (operation === 'rename' && !feedback.remove) setEditing(todo?.id ?? null);
   if (feedback.remove && todo) {
    setTodos(original.filter(item => item.id !== todo.id)); setEditing(null);
    if (todo.completed_at) offset.current = Math.max(0, offset.current - 1);
   }
  } finally { lock.current = false; if (mounted.current) setExclusive(false); }
 }
 const undo = latestUndo(stack, Date.now());
 const sorted = useMemo(() => sortTodos(todos), [todos]);
 const visible = useMemo(() => searching ? sorted.filter(todo => matchesTodo(todo, query)) : sorted, [sorted, searching, query]);
 return <section className="module-page todo-page"><header className="todo-page-heading"><h1>待办</h1><p className="todo-pending-count" aria-live="polite">{ready ? <><NumberPop value={todos.filter(todo => !todo.completed_at).length} /> 项待完成</> : '正在读取…'}</p></header>
  <form className="todo-search" onSubmit={event => { event.preventDefault(); void act('create'); }}>
   <label className="sr-only" htmlFor="todo-search">搜索或新增待办</label>
   <Search size={19} aria-hidden="true"/>
   <input id="todo-search" value={query} maxLength={200} placeholder="搜索或新增待办" onChange={event => setQuery(event.target.value)} autoComplete="off" />
   <button type={duplicate ? 'button' : 'submit'} disabled={busy || !ready || !searching} aria-label={duplicate ? '清空搜索' : '新增待办'} onClick={duplicate ? () => setQuery('') : undefined}>{duplicate ? <X size={20}/> : <Plus size={20}/>}</button>
  </form>
  {!ready && !error && <p role="status" className="muted">正在加载待办…</p>}
  {error && <LoadError error={error} retry={() => void load(!ready)} />}
  <ul className="todo-list" aria-label="待办事项" aria-busy={busy}>
   {visible.map((todo, index) => <li key={todo.id} className={'todo-item' + (todo.completed_at && (index === 0 || !visible[index - 1].completed_at) ? ' starts-completed' : '')}>
    {todo.completed_at && (index === 0 || !visible[index - 1].completed_at) && <h2 className="todo-group-heading">已完成</h2>}
    {editing === todo.id ? <form className="todo-edit" onSubmit={event => { event.preventDefault(); void act('rename', todo); }} onKeyDown={event => { if (event.key === 'Escape' && !busy) setEditing(null); }}>
     <label className="sr-only" htmlFor={'edit-' + todo.id}>编辑待办标题</label><input id={'edit-' + todo.id} autoFocus maxLength={200} value={draft} onChange={event => setDraft(event.target.value)} disabled={busy} />
     <button type="submit" disabled={busy || !draft.trim()}>保存</button><button type="button" disabled={busy} onClick={() => setEditing(null)}>取消</button>
    </form> : <TodoRow todo={todo} busy={exclusive || toggling.has(todo.id)} toggle={toggle} showMenu={setMenu} />}
    {menu === todo.id && <div ref={menuRef} tabIndex={-1} className="todo-menu" role="group" aria-label="待办操作" onKeyDown={event => { if (event.key === 'Escape') { setMenu(null); document.getElementById('todo-' + todo.id)?.focus(); } }}>
     <button type="button" disabled={busy} onClick={() => { setDraft(todo.title); setEditing(todo.id); setMenu(null); }}>编辑</button><button type="button" className="danger" disabled={busy} onClick={() => void act('delete', todo)}>删除</button>
    </div>}
   </li>)}
  </ul>
  {ready && !visible.length && <div className="todo-empty muted"><ListTodo size={32} aria-hidden="true"/><p>{searching ? '没有匹配的待办' : '暂无待办'}</p></div>}
  {!searching && more && <div ref={sentinel} className="todo-more"><button disabled={busy} onClick={() => void load()}>{busy ? '正在加载…' : '加载更多'}</button></div>}
  <div className="todo-feedback" aria-live="polite" aria-atomic="true">{notice && <p className="feedback" role="status">{notice}</p>}</div>
  {undo && <div className="todo-undo" role="status"><span>已删除 ·</span><button disabled={busy} onClick={() => void act('restore', undo.todo)}>撤销<span className="sr-only"> {undo.todo.title}</span></button><UndoCountdown key={undo.expiresAt} expiresAt={undo.expiresAt} onExpire={expireUndo}/></div>}
 </section>;
}

function UndoCountdown({ expiresAt, onExpire }: { expiresAt: number; onExpire: () => void }) {
 const [seconds, setSeconds] = useState(() => Math.ceil((expiresAt - Date.now()) / 1000));
 useEffect(() => {
  let timer: ReturnType<typeof setTimeout>;
  function tick() {
   const remaining = expiresAt - Date.now();
   if (remaining <= 0) { onExpire(); return; }
   setSeconds(Math.ceil(remaining / 1000));
   timer = setTimeout(tick, remaining % 1000 || 1000);
  }
  tick();
  return () => clearTimeout(timer);
 }, [expiresAt, onExpire]);
 return <span className="muted font-mono-time" aria-hidden="true">{seconds}s</span>;
}

const TodoRow = memo(function TodoRow({ todo, busy, toggle, showMenu }: { todo: TodoResponse; busy: boolean; toggle: (todo: TodoResponse) => void; showMenu: (id: string) => void }) {
 const openMenu = () => showMenu(todo.id);
 const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
 const start = useRef({ x: 0, y: 0 });
 const suppressed = useRef(false);
 const cancel = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; };
 useEffect(() => cancel, []);
 return <button id={'todo-' + todo.id} type="button" className={'todo-row' + (todo.completed_at ? ' is-completed' : '')} disabled={busy} aria-pressed={!!todo.completed_at} aria-label={`${todo.title}，${todo.completed_at ? '取消完成' : '标记完成'}`} aria-haspopup="true"
  onClick={() => { if (!suppressed.current) toggle(todo); suppressed.current = false; }}
  onContextMenu={event => { event.preventDefault(); cancel(); suppressed.current = true; openMenu(); }}
  onKeyDown={event => { if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); cancel(); openMenu(); } else if (event.key === 'Enter' || event.key === ' ') suppressed.current = false; }}
  onPointerDown={event => { cancel(); suppressed.current = false; if (event.button !== 0) return; start.current = { x: event.clientX, y: event.clientY }; timer.current = setTimeout(() => { suppressed.current = true; openMenu(); }, 450); }}
  onPointerMove={event => { if (Math.hypot(event.clientX - start.current.x, event.clientY - start.current.y) > 10) { cancel(); suppressed.current = true; } }} onPointerUp={cancel} onPointerCancel={() => { cancel(); suppressed.current = true; }} onPointerLeave={cancel}>
  <span className="todo-check" aria-hidden="true">{todo.completed_at && <svg className="todo-check-svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path pathLength={1} d="M4.5 12.75l6 6 9-13.5"/></svg>}</span><span className="todo-title" title={todo.title}><span className="todo-title-text">{todo.title}</span></span><time className="font-mono-time" dateTime={todo.created_at}>{formatTodoDate(todo.created_at)}</time>
 </button>;
});
