import { http } from './client';
import type { ApiTimestamp } from './types';
import type { ActivityRecord } from './timewheel';
import type { TodoResponse } from './todos';
import type { JournalEntry } from './journal';

export type OfflineIntentType = 'timewheel.quick' | 'timewheel.backfill' | 'timewheel.mark_unrecorded'
 | 'todo.complete' | 'todo.uncomplete' | 'journal.increment' | 'journal.clear';
export interface OfflineIntentPreview { start_at?: ApiTimestamp | null; end_at?: ApiTimestamp | null }
export interface OfflineIntentInput {
 intent_id: string;
 client_seq: number;
 intent_type: OfflineIntentType;
 triggered_at: ApiTimestamp;
 payload: Record<string, unknown>;
 preview?: OfflineIntentPreview | null;
}
export interface OfflineReplayRequest { intents: OfflineIntentInput[] }
export interface OfflineIntentResult {
 intent_id: string;
 intent_type: OfflineIntentType;
 status: 'applied' | 'adjusted' | 'skipped' | 'conflict';
 adjusted: boolean;
 code: string | null;
 message: string | null;
 record: ActivityRecord | null;
 records: ActivityRecord[] | null;
 todo: TodoResponse | null;
 journal_entry: JournalEntry | { item_id: string; entry_date: string; count: 0 } | null;
}
export interface OfflineReplayResponse {
 synced_count: number;
 adjusted_count: number;
 affected_modules: ('timewheel' | 'todo' | 'journal')[];
 results: OfflineIntentResult[];
}
export const syncApi = {
 replay: (body: OfflineReplayRequest) => http<OfflineReplayResponse>('/sync/replay', 'POST', body),
};
