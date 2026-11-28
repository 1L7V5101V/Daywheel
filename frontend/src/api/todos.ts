import { http } from './client';
export interface TodoResponse {
 id: string; user_id: string; title: string; normalized_title: string;
 created_at: string; completed_at: string | null; incomplete_since: string;
 updated_at: string; deleted_at: string | null; version: number;
}
export interface TodosResponse {
 incomplete: TodoResponse[]; completed: TodoResponse[];
 completed_total: number; has_more_completed: boolean;
}
const path = (id: string) => '/todos/' + encodeURIComponent(id);
export const todosApi = {
 list: (q = '', completed_limit = 50, completed_offset = 0) => http<TodosResponse>('/todos?' + new URLSearchParams({ q, completed_limit: String(completed_limit), completed_offset: String(completed_offset) })),
 create: (title: string) => http<TodoResponse>('/todos', 'POST', { title }),
 rename: (id: string, title: string) => http<TodoResponse>(path(id), 'PATCH', { title }),
 complete: (id: string) => http<TodoResponse>(path(id) + '/complete', 'POST'),
 uncomplete: (id: string) => http<TodoResponse>(path(id) + '/uncomplete', 'POST'),
 delete: (id: string) => http<void>(path(id), 'DELETE'),
 restore: (id: string) => http<TodoResponse>(path(id) + '/restore', 'POST'),
};
