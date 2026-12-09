import { useCallback, useEffect, useState } from 'react';
import { deviceTimezone } from './theme';
import {
 evaluateTimezonePrompt,
 readObservedSystemTimezone,
 subscribeTimezoneObserver,
 writeObservedSystemTimezone,
} from './timezone';

export function useTimezonePrompt(scope: string, primaryTimezone?: string | null) {
 const [systemTimezone, setSystemTimezone] = useState(deviceTimezone);
 const [observedSystemTimezone, setObservedSystemTimezone] = useState<string | null>(() => readObservedSystemTimezone(scope));

 useEffect(() => {
  setObservedSystemTimezone(readObservedSystemTimezone(scope));
  return subscribeTimezoneObserver(() => {
   setObservedSystemTimezone(readObservedSystemTimezone(scope));
  });
 }, [scope]);

 useEffect(() => {
  const detect = () => {
   const next = deviceTimezone();
   setSystemTimezone(prev => (prev === next ? prev : next));
  };
  const onVisibility = () => {
   if (typeof document === 'undefined' || document.visibilityState === 'visible') detect();
  };
  detect();
  window.addEventListener('focus', detect);
  document.addEventListener('visibilitychange', onVisibility);
  const timer = window.setInterval(detect, 60_000);
  return () => {
   window.removeEventListener('focus', detect);
   document.removeEventListener('visibilitychange', onVisibility);
   window.clearInterval(timer);
  };
 }, []);

 const prompt = evaluateTimezonePrompt({
  primaryTimezone,
  systemTimezone,
  observedSystemTimezone,
 });

 useEffect(() => {
  if (!prompt.shouldRecordObserved) return;
  writeObservedSystemTimezone(scope, systemTimezone);
 }, [prompt.shouldRecordObserved, scope, systemTimezone]);

 const acknowledge = useCallback(() => {
  writeObservedSystemTimezone(scope, systemTimezone);
 }, [scope, systemTimezone]);

 return {
  systemTimezone,
  prompt,
  acknowledge,
 };
}
