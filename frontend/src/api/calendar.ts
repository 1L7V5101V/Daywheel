import { ApiError, http } from './client';
import { toWholeSecondIso } from '../lib/timewheel';

export interface CalendarSource {
 id: string; user_id: string; source_type: 'local' | 'google'; name: string; color: string;
 is_primary_local: boolean; is_selected: boolean; read_only: boolean;
 external_id: string | null; external_summary: string | null; is_google_primary: boolean;
 created_at: string; updated_at: string; version: number;
}
export interface CalendarUpdateInput { name?: string; color?: string; is_selected?: boolean; device_timezone?: string }
export interface RecurrenceRule {
 freq: 'daily' | 'weekly' | 'monthly' | 'yearly'; interval: number;
 end_type: 'never' | 'until' | 'count'; until_date?: string | null; count?: number | null;
}
export interface RecurrenceRulePatch {
 freq: RecurrenceRule['freq']; interval: number;
 end_type?: RecurrenceRule['end_type']; until_date?: string | null; count?: number | null;
}
export type ReminderSpec = { minutes_before: number } | { days_before: number; time_hhmm: string; timezone: string };
export type CalendarReminderStatus = 'pending' | 'sent' | 'snoozed' | 'skipped' | 'cancelled';
export interface CalendarReminderOut {
 id: string; user_id: string; event_id: string; occurrence_date: string;
 occurrence_start_at: string; occurrence_end_at: string; trigger_at: string; snoozed_from_id: string | null;
 status: CalendarReminderStatus; sent_at: string | null; created_at: string; updated_at: string;
}
export type CalendarReminderSnoozeInput = { minutes: number } | { snooze_until: string };
export interface CalendarOccurrence {
 id: string; master_id: string | null; event_id: string; occurrence_date: string;
 is_recurring: boolean; is_exception: boolean; read_only: boolean;
 calendar_id: string; calendar_name: string; calendar_source_type: string; color: string;
 title: string; description: string; location: string; is_all_day: boolean;
 start_at: string | null; end_at: string | null; start_date: string | null; end_date: string | null;
 event_timezone: string; recurrence: RecurrenceRule | null; reminders: ReminderSpec[];
 display_from_at: string | null; display_from_date: string | null; external_html_link: string | null; version: number;
}
export interface CalendarEventsResponse { occurrences: CalendarOccurrence[]; range_start: string; range_end: string; timezone: string }
export interface CalendarEventCreateInput {
 calendar_id?: string | null; title: string; description?: string; location?: string; color?: string | null;
 is_all_day?: boolean; start_at?: string | null; end_at?: string | null; start_date?: string | null; end_date?: string | null;
 event_timezone?: string | null; recurrence?: RecurrenceRule | null; reminders?: ReminderSpec[] | null;
}
export interface CalendarDeleteParams { scope?: 'single' | 'this_and_following'; occurrence_date?: string }
export interface CalendarEventUpdateInput extends Omit<Partial<CalendarEventCreateInput>, 'calendar_id' | 'event_timezone' | 'recurrence'>, CalendarDeleteParams { event_timezone?: string; recurrence?: RecurrenceRulePatch | null }
export interface CalendarEventDetail {
 id: string; user_id: string; calendar_id: string; title: string; description: string; location: string; color: string | null;
 is_all_day: boolean; start_at: string | null; end_at: string | null; start_date: string | null; end_date: string | null;
 event_timezone: string; recurrence: RecurrenceRule | null; reminders: ReminderSpec[];
 recurring_master_id: string | null; original_occurrence_date: string | null; is_cancelled_exception: boolean;
 external_event_id: string | null; external_etag: string | null; external_updated_at: string | null; external_html_link: string | null;
 display_from_at: string | null; display_from_date: string | null; created_at: string; updated_at: string; deleted_at: string | null; version: number;
}
export interface CalendarEventsParams { from: string; to: string; tz?: string | null; calendar_id?: string | null; include_unselected?: boolean | null }
export interface ComparisonActivityBreakdown {
 activity_type_id: string; activity_type_name: string; category_id: string; category_name: string; color: string; seconds: number;
}
export interface ComparisonTimedItem {
 event_id: string; occurrence_date: string; title: string; calendar_id: string; calendar_name: string; color: string;
 read_only: boolean; is_recurring: boolean; start_at: string; end_at: string; clipped_start_at: string; clipped_end_at: string;
 planned_seconds: number; elapsed_seconds: number; recorded_during_seconds: number; unrecorded_during_seconds: number;
 status: 'upcoming' | 'in_progress' | 'completed_recorded' | 'completed_unrecorded'; breakdown: ComparisonActivityBreakdown[];
}
export interface ComparisonAllDayItem {
 event_id: string; occurrence_date: string; title: string; calendar_id: string; calendar_name: string; color: string;
 read_only: boolean; is_recurring: boolean; start_date: string; end_date: string;
}
export interface ComparisonSummary {
 planned_event_count: number; all_day_event_count: number; planned_seconds: number; actual_recorded_seconds: number;
 overlap_recorded_seconds: number; unplanned_actual_seconds: number; elapsed_planned_seconds: number; coverage_ratio: number | null;
}
export interface ComparisonDay {
 date: string; planned_seconds: number; actual_recorded_seconds: number; overlap_recorded_seconds: number;
 unplanned_actual_seconds: number; elapsed_planned_seconds: number; coverage_ratio: number | null;
 all_day_events: ComparisonAllDayItem[]; timed_items: ComparisonTimedItem[];
}
export interface CalendarComparisonResponse {
 from_date: string; to_date: string; tz: string; server_now: string; summary: ComparisonSummary; days: ComparisonDay[];
}
export interface CalendarComparisonParams {
 date?: string; from_date?: string; to_date?: string; tz?: string | null; calendar_id?: string | null;
}
export interface GoogleCalendarStatusItem {
 id: string; name: string; color: string; external_id: string;
 is_google_primary: boolean; is_selected: boolean; sync_status: 'idle' | 'syncing' | 'error';
 last_synced_at: string | null; last_success_at: string | null; last_error: string | null;
}
export interface GoogleStatusResponse {
 configured: boolean; connected: boolean; account_email: string | null;
 connected_at: string | null; disconnected_at: string | null; sync_timezone: string | null;
 calendars: GoogleCalendarStatusItem[];
}
export interface GoogleAuthUrlResponse { auth_url: string; state: string }
export interface GoogleSyncResponse { synced_calendars: number; failed_calendars: number; status: GoogleStatusResponse }
export const googleCalendarApi = {
 status: () => http<GoogleStatusResponse>('/calendar/google/status'),
 authUrl: (device_timezone?: string) => http<GoogleAuthUrlResponse>('/calendar/google/auth-url', 'POST', device_timezone ? { device_timezone } : {}),
 sync: () => http<GoogleSyncResponse>('/calendar/google/sync', 'POST'),
 disconnect: (device_timezone?: string) => http<GoogleStatusResponse>('/calendar/google/disconnect', 'POST', device_timezone ? { device_timezone } : {}),
};
function query(params: object): string {
 const search = new URLSearchParams();
 for (const [key, value] of Object.entries(params)) if (value != null) search.set(key, String(value));
 return search.size ? '?' + search : '';
}
const eventPath = (id: string) => '/calendar/events/' + encodeURIComponent(id);
export const calendarApi = {
 calendars: () => http<CalendarSource[]>('/calendar/calendars'),
 updateCalendar: (id: string, body: CalendarUpdateInput) => http<CalendarSource>('/calendar/calendars/' + encodeURIComponent(id), 'PATCH', body),
 events: (params: CalendarEventsParams) => http<CalendarEventsResponse>('/calendar/events' + query(params)),
 comparison: (params: CalendarComparisonParams = {}) => http<CalendarComparisonResponse>('/calendar/comparison' + query(params)),
 reminders: (status?: CalendarReminderStatus) => http<CalendarReminderOut[]>('/calendar/reminders' + query({ status })),
 snoozeReminder: (id: string, body: CalendarReminderSnoozeInput) => http<CalendarReminderOut>('/calendar/reminders/' + encodeURIComponent(id) + '/snooze', 'POST', 'snooze_until' in body ? { snooze_until: toWholeSecondIso(body.snooze_until) } : body),
 event: (id: string) => http<CalendarEventDetail>(eventPath(id)),
 createEvent: (body: CalendarEventCreateInput) => http<CalendarEventDetail>('/calendar/events', 'POST', body),
 updateEvent: (id: string, body: CalendarEventUpdateInput) => http<CalendarEventDetail>(eventPath(id), 'PATCH', body),
 deleteEvent: (id: string, params: CalendarDeleteParams = {}) => http<void>(eventPath(id) + query(params), 'DELETE'),
};
export function calendarFailure(error: unknown): string {
 if (error instanceof ApiError) {
  if (error.detail?.code === 'GOOGLE_OAUTH_NOT_CONFIGURED') return '未保存：服务端尚未配置 Google Calendar OAuth 凭据。';
  if (error.detail?.code === 'CALENDAR_READ_ONLY') return '未保存：此日历为只读，无法修改日程。';
  if (error.detail?.code === 'RECURRENCE_SCOPE_REQUIRED') return '未保存：请选择仅此次或此次及以后。';
  if (error.detail?.code === 'REMINDER_NOT_SNOOZABLE') return '未保存：该提醒已取消或已跳过，无法延后。';
  if (error.detail?.code === 'EVENT_UNAVAILABLE') return '未保存：关联日程已删除或未显示，无法延后。';
  if (error.status === 0) return '未保存：连接中断，请检查网络并刷新确认结果。';
  if (error.status >= 500) return '未保存：服务器暂时无法处理，请稍后重试。';
  if (error.status === 422) return '未保存：请检查日程日期、时间和重复规则。';
  return error.message.startsWith('未保存：') ? error.message : '未保存：' + error.message;
 }
 return '未保存：操作失败，请检查网络后重试。';
}
