import { useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { User } from '../api/types';
import { createOfflineIntentSync } from './offlineIntentSync';

export { journalDateAt, type DesktopSnapshot } from './offlineIntentSync';

/** React only subscribes to the sync module and supplies current display context. */
export function useDesktopData({ user, serverUrl, offline, onConnection, notice, now }: {
 user: User; serverUrl: string; offline: boolean; onConnection: (connected: boolean) => void; notice: (message: string) => void; now: number;
}) {
 const callbacks = useRef({ onConnection, notice });
 callbacks.current = { onConnection, notice };
 const session = useMemo(() => createOfflineIntentSync({
  serverUrl, userId: user.id, offline,
  onConnection: connected => callbacks.current.onConnection(connected),
  notice: message => callbacks.current.notice(message),
 }), [serverUrl, user.id]);
 const observer = useMemo(() => {
  let disconnect = () => {};
  return {
   subscribe(listener: () => void) { disconnect = session.subscribe(listener); return disconnect; },
   disconnect: () => disconnect(),
  };
 }, [session]);
 // Invalidate the old identity during commit, before passive subscription cleanup.
 useLayoutEffect(() => observer.disconnect, [observer]);
 const state = useSyncExternalStore(observer.subscribe, session.getState, session.getState);
 useLayoutEffect(() => { session.updateContext({ offline, now }); }, [session, offline, now, state.snapshot?.settings.primary_timezone]);
 const snapshot = useMemo(() => session.preview(now), [session, state, now]);
 return { snapshot, queue: state.queue, busy: state.busy, act: session.act, addTodo: session.addTodo, refresh: session.sync, sync: session.sync };
}
