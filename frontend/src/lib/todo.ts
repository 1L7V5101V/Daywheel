import type { TodoResponse } from '../api/todos';
export const normalizeTitle = (title: string) => title.trim().toLowerCase();
export function previewNewTodo(title: string, at: string): TodoResponse {
 return { id: 'pending:todo', user_id: '', title, normalized_title: normalizeTitle(title), created_at: at,
  completed_at: null, incomplete_since: at, updated_at: at, deleted_at: null, version: 0 };
}
export const matchesTodo = (todo: TodoResponse, query: string) => !todo.deleted_at && !todo.completed_at && normalizeTitle(todo.title).includes(normalizeTitle(query));
export const hasDuplicate = (todos: TodoResponse[], title: string) => todos.some(todo => !todo.deleted_at && !todo.completed_at && normalizeTitle(todo.title) === normalizeTitle(title));
export function formatTodoDate(value: string, now = new Date()) {
 const date = new Date(value);
 const short = `${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}`;
 return date.getFullYear() === now.getFullYear() ? short : `${date.getFullYear()}/${short}`;
}
export function sortTodos(todos: TodoResponse[]) {
 const desc = (a: string, b: string) => a < b ? 1 : a > b ? -1 : 0;
 return todos.filter(todo => !todo.deleted_at).slice().sort((a, b) => {
  if (!!a.completed_at !== !!b.completed_at) return a.completed_at ? 1 : -1;
  return a.completed_at && b.completed_at ? desc(a.completed_at, b.completed_at) || desc(a.id, b.id) : desc(a.incomplete_since, b.incomplete_since) || desc(a.created_at, b.created_at) || desc(a.id, b.id);
 });
}
export const UNDO_WINDOW_MS = 8000;
export interface UndoEntry { todo: TodoResponse; expiresAt: number }
export const activeUndo = (stack: UndoEntry[], now: number) => stack.filter(entry => entry.expiresAt > now);
export const pushUndo = (stack: UndoEntry[], todo: TodoResponse, now: number) => [...activeUndo(stack, now).filter(entry => entry.todo.id !== todo.id), { todo, expiresAt: now + UNDO_WINDOW_MS }];
export const latestUndo = (stack: UndoEntry[], now: number) => activeUndo(stack, now).at(-1);
export function todoFailure(error: unknown, operation: 'create' | 'rename' | 'toggle' | 'delete' | 'restore') {
 const failure = error as { status?: number; detail?: { code?: string }; message?: string } | null;
 if (failure?.status === 410 && failure.detail?.code === 'TODO_DELETED') return { remove: true, message: '该待办已删除' };
 if (failure?.status === 409 && failure.detail?.code === 'TODO_DUPLICATE_TITLE') return { remove: false, message: operation === 'rename' ? '已有同名待办' : operation === 'create' ? '未保存：已有同名的未完成待办' : '已有同名的未完成待办' };
 return { remove: false, message: failure?.message?.startsWith('未保存') ? failure.message : '未保存：' + (failure?.message || '请求失败，请重试') };
}
