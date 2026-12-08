import { useState } from 'react';
import { Check, ExternalLink, Plus } from 'lucide-react';
import type { TodoResponse } from '../api/todos';
import { desktopTodos } from './widgetModel';
import { formatTodoDate } from '../lib/todo';

export default function DesktopTodoWidget({ todos, offline, busy, onToggle, onAdd, onOpen, notice }: {
 todos: TodoResponse[]; offline: boolean; busy: boolean; onToggle: (todo: TodoResponse) => void;
 onAdd: (title: string) => Promise<boolean>; onOpen: () => void; notice: (message: string) => void;
}) {
 const [title, setTitle] = useState('');
 const visible = desktopTodos(todos);
 return <section className="desktop-list-panel" aria-label="待办清单">
  <form className="desktop-todo-add" onSubmit={e => { e.preventDefault(); if (offline) { notice('当前离线，新增待办需要联网'); return; } if (title.trim()) void onAdd(title.trim()).then(ok => { if (ok) setTitle(''); }); }}>
   <input aria-label="新增待办" placeholder={offline ? '联网后可新增待办' : '添加一件小事…'} value={title} disabled={offline || busy} maxLength={200} onChange={e => setTitle(e.target.value)}/>
   <button aria-label="添加待办" disabled={busy} type="submit"><Plus size={17}/></button>
  </form>
  {offline && <p className="desktop-hint">当前离线，新增待办需要联网</p>}
  <div className="desktop-list-scroll">
   {visible.length ? <ul className="desktop-todos">{visible.map((todo, index) => <li key={todo.id} className={todo.completed_at ? 'is-completed' + (index === 0 || !visible[index - 1].completed_at ? ' starts-completed' : '') : ''}>
    <button role="checkbox" aria-checked={!!todo.completed_at} disabled={busy} onClick={() => onToggle(todo)}><i className="todo-check" aria-hidden="true">{todo.completed_at && <Check size={12}/>}</i><span>{todo.title}</span><time className="font-mono-time">{formatTodoDate(todo.created_at)}</time></button>
   </li>)}</ul> : <p className="desktop-empty">暂时没有待办</p>}
  </div>
  <button className="desktop-web-link" onClick={onOpen}>在 Web 端查看全部<ExternalLink size={13}/></button>
 </section>;
}
