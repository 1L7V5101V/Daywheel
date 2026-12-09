export interface StorageLike {
 getItem(key: string): string | null;
 setItem(key: string, value: string): void;
}

export type TimezonePromptReason = 'none' | 'initial-mismatch' | 'system-changed';

export interface TimezonePromptState {
 shouldPrompt: boolean;
 reason: TimezonePromptReason;
 previousSystemTimezone: string | null;
 shouldRecordObserved: boolean;
}

export const TIMEZONE_OBSERVER_PREFIX = 'daywheel.timezone.observer.v1:';

const listeners = new Set<() => void>();
let storageListenerAttached = false;

export const timezoneStorageKey = (scope: string) => `${TIMEZONE_OBSERVER_PREFIX}${scope}`;
export const webTimezoneScope = (userId: string) => `web:${userId}`;
export const desktopTimezoneScope = (serverUrl: string, userId: string) => `desktop:${serverUrl}|${userId}`;

function defaultStorage(): StorageLike | null {
 try {
  return typeof globalThis.localStorage === 'undefined' ? null : globalThis.localStorage;
 } catch {
  return null;
 }
}

function notifySubscribers() {
 listeners.forEach(listener => listener());
}

function ensureStorageListener() {
 if (storageListenerAttached || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
 storageListenerAttached = true;
 window.addEventListener('storage', event => {
  if (event.key === null || event.key.startsWith(TIMEZONE_OBSERVER_PREFIX)) notifySubscribers();
 });
}

export function subscribeTimezoneObserver(listener: () => void): () => void {
 ensureStorageListener();
 listeners.add(listener);
 return () => {
  listeners.delete(listener);
 };
}

export function readObservedSystemTimezone(scope: string, storage: StorageLike | null = defaultStorage()): string | null {
 if (!scope || !storage) return null;
 try {
  const raw = storage.getItem(timezoneStorageKey(scope));
  if (!raw) return null;
  const parsed = JSON.parse(raw) as { lastSystemTimezone?: unknown } | null;
  return parsed && typeof parsed.lastSystemTimezone === 'string' && parsed.lastSystemTimezone
   ? parsed.lastSystemTimezone
   : null;
 } catch {
  return null;
 }
}

export function writeObservedSystemTimezone(
 scope: string,
 systemTimezone: string,
 storage: StorageLike | null = defaultStorage(),
): void {
 if (!scope || !systemTimezone || !storage) return;
 try {
  storage.setItem(timezoneStorageKey(scope), JSON.stringify({ lastSystemTimezone: systemTimezone }));
 } catch {
  return;
 }
 notifySubscribers();
}

/**
 * Inherit the saved primary timezone across sessions until the device/OS system timezone changes
 * to a zone different from the primary timezone (or on first mismatch before any confirmation).
 */
export function evaluateTimezonePrompt({
 primaryTimezone,
 systemTimezone,
 observedSystemTimezone,
}: {
 primaryTimezone?: string | null;
 systemTimezone?: string | null;
 observedSystemTimezone: string | null;
}): TimezonePromptState {
 if (!primaryTimezone || !systemTimezone) {
  return {
   shouldPrompt: false,
   reason: 'none',
   previousSystemTimezone: null,
   shouldRecordObserved: false,
  };
 }

 if (systemTimezone === primaryTimezone) {
  return {
   shouldPrompt: false,
   reason: 'none',
   previousSystemTimezone: null,
   shouldRecordObserved: observedSystemTimezone !== systemTimezone,
  };
 }

 if (observedSystemTimezone === null) {
  return {
   shouldPrompt: true,
   reason: 'initial-mismatch',
   previousSystemTimezone: null,
   shouldRecordObserved: false,
  };
 }

 if (observedSystemTimezone === systemTimezone) {
  return {
   shouldPrompt: false,
   reason: 'none',
   previousSystemTimezone: null,
   shouldRecordObserved: false,
  };
 }

 return {
  shouldPrompt: true,
  reason: 'system-changed',
  previousSystemTimezone: observedSystemTimezone,
  shouldRecordObserved: false,
 };
}
