import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const source = await readFile(new URL('../src/lib/timezone.ts', import.meta.url), 'utf8');
const url = 'data:text/javascript;base64,' + Buffer.from(ts.transpileModule(source, {
 compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText).toString('base64');

const {
 TIMEZONE_OBSERVER_PREFIX,
 timezoneStorageKey,
 webTimezoneScope,
 desktopTimezoneScope,
 readObservedSystemTimezone,
 writeObservedSystemTimezone,
 evaluateTimezonePrompt,
} = await import(url);

function createMemoryStorage() {
 const map = new Map();
 return {
  getItem: key => (map.has(key) ? map.get(key) : null),
  setItem: (key, value) => { map.set(key, String(value)); },
  raw: map,
 };
}

let checks = 0;
function check(name, fn) {
 fn();
 checks++;
 console.log('PASS: ' + name);
}

check('First entry matching system timezone records baseline without prompting', () => {
 const storage = createMemoryStorage();
 const scope = webTimezoneScope('u1');
 const observed = readObservedSystemTimezone(scope, storage);
 assert.equal(observed, null);
 const state = evaluateTimezonePrompt({
  primaryTimezone: 'Asia/Hong_Kong',
  systemTimezone: 'Asia/Hong_Kong',
  observedSystemTimezone: observed,
 });
 assert.deepEqual(state, {
  shouldPrompt: false,
  reason: 'none',
  previousSystemTimezone: null,
  shouldRecordObserved: true,
 });
 writeObservedSystemTimezone(scope, 'Asia/Hong_Kong', storage);
 assert.equal(readObservedSystemTimezone(scope, storage), 'Asia/Hong_Kong');
});

check('First entry with mismatch prompts once, and dismissing inherits primary timezone thereafter', () => {
 const storage = createMemoryStorage();
 const scope = webTimezoneScope('u1');
 const first = evaluateTimezonePrompt({
  primaryTimezone: 'UTC',
  systemTimezone: 'Asia/Hong_Kong',
  observedSystemTimezone: readObservedSystemTimezone(scope, storage),
 });
 assert.deepEqual(first, {
  shouldPrompt: true,
  reason: 'initial-mismatch',
  previousSystemTimezone: null,
  shouldRecordObserved: false,
 });

 // User clicks "暂不切换" -> records current system timezone
 writeObservedSystemTimezone(scope, 'Asia/Hong_Kong', storage);

 // Subsequent entries on same system timezone inherit UTC without prompting
 const second = evaluateTimezonePrompt({
  primaryTimezone: 'UTC',
  systemTimezone: 'Asia/Hong_Kong',
  observedSystemTimezone: readObservedSystemTimezone(scope, storage),
 });
 assert.deepEqual(second, {
  shouldPrompt: false,
  reason: 'none',
  previousSystemTimezone: null,
  shouldRecordObserved: false,
 });
});

check('Changing primary timezone via Settings or another device does not re-prompt while system timezone is unchanged', () => {
 const storage = createMemoryStorage();
 const scope = desktopTimezoneScope('https://daywheel.il7510n.dpdns.org', 'u1');
 writeObservedSystemTimezone(scope, 'Asia/Hong_Kong', storage);

 const state = evaluateTimezonePrompt({
  primaryTimezone: 'Europe/London',
  systemTimezone: 'Asia/Hong_Kong',
  observedSystemTimezone: readObservedSystemTimezone(scope, storage),
 });
 assert.deepEqual(state, {
  shouldPrompt: false,
  reason: 'none',
  previousSystemTimezone: null,
  shouldRecordObserved: false,
 });
});

check('System timezone change triggers system-changed prompt and accepting persists new default', () => {
 const storage = createMemoryStorage();
 const scope = webTimezoneScope('u1');
 writeObservedSystemTimezone(scope, 'Asia/Hong_Kong', storage);

 // System timezone moves to Asia/Tokyo while primary_timezone is Asia/Hong_Kong
 const moved = evaluateTimezonePrompt({
  primaryTimezone: 'Asia/Hong_Kong',
  systemTimezone: 'Asia/Tokyo',
  observedSystemTimezone: readObservedSystemTimezone(scope, storage),
 });
 assert.deepEqual(moved, {
  shouldPrompt: true,
  reason: 'system-changed',
  previousSystemTimezone: 'Asia/Hong_Kong',
  shouldRecordObserved: false,
 });

 // User accepts switch -> primary_timezone updated to Asia/Tokyo and observed recorded as Asia/Tokyo
 writeObservedSystemTimezone(scope, 'Asia/Tokyo', storage);
 const afterSwitch = evaluateTimezonePrompt({
  primaryTimezone: 'Asia/Tokyo',
  systemTimezone: 'Asia/Tokyo',
  observedSystemTimezone: readObservedSystemTimezone(scope, storage),
 });
 assert.equal(afterSwitch.shouldPrompt, false);

 // Even if user later changes primary_timezone in Settings to UTC while staying in Tokyo, no prompt
 const laterInherit = evaluateTimezonePrompt({
  primaryTimezone: 'UTC',
  systemTimezone: 'Asia/Tokyo',
  observedSystemTimezone: readObservedSystemTimezone(scope, storage),
 });
 assert.equal(laterInherit.shouldPrompt, false);
});

check('Returning system timezone to match primary updates observed baseline so next departure prompts', () => {
 const storage = createMemoryStorage();
 const scope = webTimezoneScope('u1');
 writeObservedSystemTimezone(scope, 'Asia/Tokyo', storage);

 // System timezone returns to Asia/Hong_Kong matching primary_timezone
 const returned = evaluateTimezonePrompt({
  primaryTimezone: 'Asia/Hong_Kong',
  systemTimezone: 'Asia/Hong_Kong',
  observedSystemTimezone: readObservedSystemTimezone(scope, storage),
 });
 assert.equal(returned.shouldPrompt, false);
 assert.equal(returned.shouldRecordObserved, true);
 writeObservedSystemTimezone(scope, 'Asia/Hong_Kong', storage);

 // Later system timezone changes to Europe/Paris -> prompts again
 const departed = evaluateTimezonePrompt({
  primaryTimezone: 'Asia/Hong_Kong',
  systemTimezone: 'Europe/Paris',
  observedSystemTimezone: readObservedSystemTimezone(scope, storage),
 });
 assert.equal(departed.shouldPrompt, true);
 assert.equal(departed.reason, 'system-changed');
 assert.equal(departed.previousSystemTimezone, 'Asia/Hong_Kong');
});

check('Corrupt storage JSON degrades safely and scopes stay isolated', () => {
 const storage = createMemoryStorage();
 const webScope = webTimezoneScope('u1');
 const deskA = desktopTimezoneScope('https://a.example', 'u1');
 const deskB = desktopTimezoneScope('https://b.example', 'u1');
 assert.ok(timezoneStorageKey(webScope).startsWith(TIMEZONE_OBSERVER_PREFIX));
 storage.setItem(timezoneStorageKey(webScope), '{broken-json');
 assert.equal(readObservedSystemTimezone(webScope, storage), null);

 writeObservedSystemTimezone(deskA, 'Asia/Hong_Kong', storage);
 assert.equal(readObservedSystemTimezone(deskA, storage), 'Asia/Hong_Kong');
 assert.equal(readObservedSystemTimezone(deskB, storage), null);
 assert.equal(readObservedSystemTimezone(webScope, storage), null);
});

console.log(`Timezone policy passed: ${checks} transition and storage checks.`);
