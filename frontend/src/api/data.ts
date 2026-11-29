import { ApiError, http } from './client';

export type DataModule = 'timewheel' | 'todo' | 'journal';
export type DataFormat = 'json' | 'csv';
export type ExportFormat = 'json' | 'csv' | 'ics';
export interface DateRange { from?: string; to?: string }
export interface ImportSummary { categories: number; types: number; records: number; todos: number; journal_items: number; journal_entries: number }
export interface ImportConflict { row_index: number; kind: 'activity_record' | 'todo_item' | 'journal_entry'; reason: string; detail: string }
export interface ImportPreview { preview_token: string; format: DataFormat; is_empty_instance: boolean; importable_count: number; conflict_count: number; summary: ImportSummary; conflicts: ImportConflict[] }
export interface ImportResult { imported_count: number; skipped_conflict_count: number; summary: ImportSummary }
export type ImportInput = { format: 'json'; content: string } | { format: 'csv'; module: DataModule; content: string };

export function exportUrl(format: ExportFormat, range: DateRange = {}, module: DataModule = 'timewheel') {
 const params = new URLSearchParams();
 if (format === 'csv') params.set('module', module);
 if (range.from) params.set('from', range.from);
 if (range.to) params.set('to', range.to);
 return '/api/v1/data/export/' + format + (params.size ? '?' + params : '');
}

export async function downloadExport(format: ExportFormat, range: DateRange = {}, module: DataModule = 'timewheel') {
 let response: Response;
 try { response = await fetch(exportUrl(format, range, module), { credentials: 'include', cache: 'no-store' }); }
 catch { throw new ApiError(0, '无法连接服务器，导出失败，请重试。'); }
 if (!response.ok) {
  if (response.status === 401) window.dispatchEvent(new Event('daywheel:unauthorized'));
  throw new ApiError(response.status, response.status === 401 ? '登录已过期，请重新登录。' : '导出失败，请检查日期范围与访问权限后重试。');
 }
 const blob = await response.blob();
 const url = URL.createObjectURL(blob);
 const link = document.createElement('a');
 try {
  link.href = url;
  link.download = format === 'ics' ? 'daywheel-calendar.ics' : format === 'json' ? 'daywheel-export.json' : `daywheel-${module}.csv`;
  document.body.append(link);
  link.click();
 } finally {
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
 }
}

async function importRequest<T>(path: string, body: unknown): Promise<T> {
 try { return await http<T>(path, 'POST', body); }
 catch (error) {
  if (error instanceof ApiError && [400, 404, 422].includes(error.status)) {
   throw new ApiError(error.status, path.endsWith('/confirm') ? '导入未完成：预览已失效或文件不再适用，请重新预览后确认。' : '预览失败：请检查文件格式、CSV 模块与文件内容。', error.detail);
  }
  throw error;
 }
}
export const dataApi = {
 preview: (body: ImportInput) => importRequest<ImportPreview>('/data/import/preview', body),
 confirm: (preview_token: string) => importRequest<ImportResult>('/data/import/confirm', { preview_token }),
};
