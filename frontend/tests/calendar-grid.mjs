import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');
const moduleUrl = source => 'data:text/javascript;base64,' + Buffer.from(ts.transpileModule(source, {
 compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText.replaceAll('"react/jsx-runtime"', JSON.stringify(import.meta.resolve('react/jsx-runtime')))).toString('base64');
const datesUrl = moduleUrl(await read('../src/lib/calendar.ts'));
const timeUrl = moduleUrl(await read('../src/lib/timewheel.ts'));
const eventsUrl = moduleUrl((await read('../src/lib/calendarEvents.ts')).replace("'./calendar'", JSON.stringify(datesUrl)).replace("'./timewheel'", JSON.stringify(timeUrl)));
const gridUrl = moduleUrl((await read('../src/lib/calendarGrid.ts')).replace("'./calendar'", JSON.stringify(datesUrl)).replace("'./calendarEvents'", JSON.stringify(eventsUrl)).replace("'./timewheel'", JSON.stringify(timeUrl)));
const { parseCalendarView, viewRangeBounds, shiftAnchor, occurrenceKey, clipTimedOccurrenceToDay, layoutDaySegments, snapMinutes, computeRescheduledRange } = await import(gridUrl);
let checks = 0;
function check(name, test) { test(); checks++; console.log(`PASS: ${name}`); }
const item = {
 id: 'series', event_id: 'series', master_id: null, occurrence_date: '2026-11-23', is_recurring: false, is_exception: false,
 read_only: false, calendar_id: 'local', calendar_name: '个人日程', calendar_source_type: 'local', color: '#A3B8D1', title: '日程',
 description: '', location: '', is_all_day: false, start_at: '2026-11-23T01:00:00Z', end_at: '2026-11-23T02:00:00Z',
 start_date: null, end_date: null, event_timezone: 'Asia/Hong_Kong', recurrence: null, reminders: [], display_from_at: null, display_from_date: null, external_html_link: null, version: 1,
};

check('URL views and validated date fallback', () => {
 for (const view of ['day', 'week', 'month']) assert.deepEqual(parseCalendarView(`?view=${view}&date=2024-02-29`, '2026-11-23'), { view, date: '2024-02-29' });
 for (const date of ['2026-02-29', '2026-02-30', 'nope', '', '2026-1-01']) assert.deepEqual(parseCalendarView(`?view=unknown&date=${date}`, '2026-11-23'), { view: 'week', date: '2026-11-23' });
 assert.deepEqual(parseCalendarView('', '2026-11-23'), { view: 'week', date: '2026-11-23' });
});
check('Day and Monday-first week UTC boundaries', () => {
 const day = viewRangeBounds('day', '2026-11-23', '+08:00');
 assert.deepEqual(day.days, ['2026-11-23']); assert.equal(day.fromUtc, '2026-11-22T16:00:00Z'); assert.equal(day.toUtc, '2026-11-23T16:00:00Z'); assert.equal(day.label, '2026-11-23');
 const week = viewRangeBounds('week', '2026-11-29', 'Z');
 assert.equal(week.days.length, 7); assert.equal(week.days[0], '2026-11-23'); assert.equal(week.days.at(-1), '2026-11-29');
 assert.equal(week.fromUtc, '2026-11-23T00:00:00Z'); assert.equal(week.toUtc, '2026-11-30T00:00:00Z'); assert.match(week.label, /2026-11-23.*2026-11-29/);
 for (const view of ['day', 'week', 'month']) assert.throws(() => viewRangeBounds(view, '2026-02-30'), RangeError);
});
check('Full month grids are 35 or 42 days, including a four-week February', () => {
 for (const [anchor, length, first, last] of [['2026-11-15',42,'2026-10-26','2026-12-06'], ['2026-04-01',35,'2026-03-30','2026-05-03'], ['2021-02-10',35,'2021-02-01','2021-03-07']]) {
  const month = viewRangeBounds('month', anchor, '+08:00');
  assert.equal(month.month, anchor.slice(0,7)); assert.equal(month.days.length, length); assert.equal(month.days[0], first); assert.equal(month.days.at(-1), last);
  assert.equal(month.fromUtc, new Date(first + 'T00:00:00+08:00').toISOString().replace('.000Z','Z'));
  assert.equal((Date.parse(month.toUtc)-Date.parse(month.fromUtc))/86400000, length);
  month.days.forEach((day, index) => assert.equal((new Date(day).getUTCDay()+6)%7, index%7));
 }
});
check('Anchor shifts clamp month ends across leap years and year boundaries', () => {
 assert.equal(shiftAnchor('day','2026-12-31',1),'2027-01-01'); assert.equal(shiftAnchor('week','2026-11-23',-1),'2026-11-16');
 assert.equal(shiftAnchor('month','2026-01-31',1),'2026-02-28'); assert.equal(shiftAnchor('month','2024-01-31',1),'2024-02-29');
 assert.equal(shiftAnchor('month','2026-12-31',1),'2027-01-31'); assert.equal(shiftAnchor('month','2026-03-31',-1),'2026-02-28');
 assert.throws(() => shiftAnchor('month','bad',1),RangeError);
});
check('Occurrence keys distinguish virtual instances with shared event IDs', () => {
 assert.equal(occurrenceKey(item),'series:2026-11-23'); assert.notEqual(occurrenceKey(item),occurrenceKey({...item,occurrence_date:'2026-11-30'}));
});
check('Timed clipping: ordinary, cross-midnight, exclusive midnight and visibility cutoffs', () => {
 const clip = (event, day = '2026-11-23') => clipTimedOccurrenceToDay(event,day,'Asia/Hong_Kong');
 assert.deepEqual(clip(item), {startMin:540,endMin:600,startsBeforeDay:false,endsAfterDay:false});
 const crossing = {...item,start_at:'2026-11-23T15:00:00Z',end_at:'2026-11-23T17:00:00Z'};
 assert.deepEqual(clip(crossing),{startMin:1380,endMin:1440,startsBeforeDay:false,endsAfterDay:true});
 assert.deepEqual(clip(crossing,'2026-11-24'),{startMin:0,endMin:60,startsBeforeDay:true,endsAfterDay:false});
 assert.equal(clip({...crossing,end_at:'2026-11-23T16:00:00Z'},'2026-11-24'),null);
 assert.deepEqual(clip({...crossing,display_from_at:'2026-11-23T16:30:00Z'},'2026-11-24'),{startMin:30,endMin:60,startsBeforeDay:false,endsAfterDay:false});
 assert.equal(clip({...crossing,display_from_at:'2026-11-23T16:30:00Z'}),null);
 assert.equal(clip({...item,display_from_date:'2026-11-24'}),null);
 assert.equal(clip({...item,display_from_at:item.end_at}),null); assert.equal(clip({...item,is_all_day:true}),null);
});
check('DST wall-clock clipping handles spring gaps and autumn folds', () => {
 const spring = {...item,start_at:'2026-03-08T06:30:00Z',end_at:'2026-03-08T07:30:00Z'};
 assert.deepEqual(clipTimedOccurrenceToDay(spring,'2026-03-08','America/New_York'),{startMin:90,endMin:210,startsBeforeDay:false,endsAfterDay:false});
 const fall = clipTimedOccurrenceToDay({...item,start_at:'2026-11-01T05:45:00Z',end_at:'2026-11-01T06:15:00Z'},'2026-11-01','America/New_York');
 assert.ok(fall.endMin > fall.startMin); assert.ok(fall.endMin <= 1440);
 const full = clipTimedOccurrenceToDay({...item,start_at:'2026-11-01T04:00:00Z',end_at:'2026-11-02T05:00:00Z'},'2026-11-01','America/New_York');
 assert.deepEqual(full,{startMin:0,endMin:1440,startsBeforeDay:false,endsAfterDay:false});
});
check('Interval layout packs disjoint, 2-way and connected 3-way clusters without mutating input', () => {
 const segment = (key,startMin,endMin) => ({key,startMin,endMin});
 assert.deepEqual(layoutDaySegments([]),[]);
 const disjoint = [segment('a',0,30),segment('b',30,60)];
 assert.deepEqual(layoutDaySegments(disjoint).map(({colIndex,colCount}) => [colIndex,colCount]),[[0,1],[0,1]]);
 assert.deepEqual(layoutDaySegments([segment('b',20,50),segment('a',0,30)]).map(({colIndex,colCount}) => [colIndex,colCount]),[[0,2],[1,2]]);
 const cluster = [segment('a',0,60),segment('b',15,90),segment('c',30,45),segment('d',60,120),segment('e',150,180)];
 const original = structuredClone(cluster), layout = layoutDaySegments(cluster);
 assert.deepEqual(layout.map(({colCount}) => colCount),[3,3,3,3,1]); assert.deepEqual(cluster,original);
 for (const a of layout) for (const b of layout) if (a !== b && a.item.startMin < b.item.endMin && b.item.startMin < a.item.endMin) assert.notEqual(a.colIndex,b.colIndex);
});
check('Minute snapping and deterministic rescheduling clamp, snap and emit whole-second UTC', () => {
 assert.deepEqual([-10,7,8,22,23,1439,1500].map(value=>snapMinutes(value)),[0,0,15,15,30,1440,1440]); assert.equal(snapMinutes(46,30),60);
 assert.throws(()=>snapMinutes(10,0),RangeError);
 assert.deepEqual(computeRescheduledRange({targetDay:'2026-11-23',startMin:548,endMin:601,offset:'+08:00'}),{start_at:'2026-11-23T01:15:00Z',end_at:'2026-11-23T02:00:00Z'});
 assert.deepEqual(computeRescheduledRange({targetDay:'2026-11-23',startMin:600,endMin:500,offset:'Z'}),{start_at:'2026-11-23T10:00:00Z',end_at:'2026-11-23T10:15:00Z'});
 assert.deepEqual(computeRescheduledRange({targetDay:'2026-11-23',startMin:1600,endMin:1600,offset:'Z'}),{start_at:'2026-11-23T23:45:00Z',end_at:'2026-11-24T00:00:00Z'});
 assert.deepEqual(computeRescheduledRange({targetDay:'2026-11-23',startMin:-10,endMin:0,offset:'Z'}),{start_at:'2026-11-23T00:00:00Z',end_at:'2026-11-23T00:15:00Z'});
 assert.throws(()=>computeRescheduledRange({targetDay:'bad',startMin:0,endMin:15}),RangeError);
});
check('IANA timezone rescheduling resolves DST gaps/folds and midnight independently', () => {
 const spring = computeRescheduledRange({targetDay:'2026-03-08',startMin:90,endMin:210,timeZone:'America/New_York'});
 assert.deepEqual(spring,{start_at:'2026-03-08T06:30:00Z',end_at:'2026-03-08T07:30:00Z'});
 const gap = computeRescheduledRange({targetDay:'2026-03-08',startMin:150,endMin:180,timeZone:'America/New_York'});
 assert.equal(gap.start_at,'2026-03-08T07:30:00Z'); assert.ok(Date.parse(gap.end_at)>Date.parse(gap.start_at));
 const fold = computeRescheduledRange({targetDay:'2026-11-01',startMin:90,endMin:150,timeZone:'America/New_York'});
 assert.deepEqual(fold,{start_at:'2026-11-01T05:30:00Z',end_at:'2026-11-01T07:30:00Z'});
 assert.deepEqual(computeRescheduledRange({targetDay:'2026-03-08',startMin:1380,endMin:1440,timeZone:'America/New_York'}),{start_at:'2026-03-09T03:00:00Z',end_at:'2026-03-09T04:00:00Z'});
 const previous = process.env.TZ;
 try {
  process.env.TZ = 'America/New_York';
  assert.deepEqual(computeRescheduledRange({targetDay:'2026-03-08',startMin:90,endMin:210}),spring);
  const day = viewRangeBounds('day','2026-03-08'); assert.equal((Date.parse(day.toUtc)-Date.parse(day.fromUtc))/3600000,23);
 } finally { if(previous === undefined) delete process.env.TZ; else process.env.TZ=previous; }
});
const chipUrl = moduleUrl((await read('../src/features/calendar/CalendarEventChip.tsx')).replace("'lucide-react'",JSON.stringify(import.meta.resolve('lucide-react'))).replace("'../../lib/timewheel'",JSON.stringify(timeUrl)));
const {eventTime} = await import(chipUrl);
const {groupOccurrencesByDay} = await import(eventsUrl);
check('Local clipping, grouping and labels track device zone changes and DST', () => {
 const previous = process.env.TZ;
 try {
  for (const [zone, day, start_at, end_at, label] of [
   ['America/New_York','2026-03-08','2026-03-08T06:30:00Z','2026-03-08T07:30:00Z','01:30–03:30'],
   ['America/New_York','2026-11-01','2026-11-01T05:45:00Z','2026-11-01T06:15:00Z','01:45–01:15'],
   ['Asia/Hong_Kong','2026-11-01','2026-11-01T15:30:00Z','2026-11-01T16:00:00Z','23:30–00:00'],
   ['UTC','2026-11-01','2026-11-01T15:30:00Z','2026-11-01T16:00:00Z','15:30–16:00'],
  ]) {
   process.env.TZ = zone;
   const event = {...item, start_at, end_at}, days = [day, shiftAnchor('day', day, 1)];
   assert.equal(eventTime(event), label);
   assert.deepEqual(groupOccurrencesByDay([event], days), groupOccurrencesByDay([event], days, zone));
   for (const date of days) assert.deepEqual(clipTimedOccurrenceToDay(event, date), clipTimedOccurrenceToDay(event, date, zone));
  }
 } finally { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; }
});
const monthUrl = moduleUrl((await read('../src/features/calendar/MonthGridView.tsx')).replace("'../../lib/calendarEvents'",JSON.stringify(eventsUrl)).replace("'../../lib/calendarGrid'",JSON.stringify(gridUrl)).replace("'../../lib/timewheel'",JSON.stringify(timeUrl)).replace("'./CalendarEventChip'",JSON.stringify(chipUrl)));
const {default:MonthGridView} = await import(monthUrl);
check('Month chip contracts: all-day first, overflow, isolated event click and week navigation', () => {
 const previous = process.env.TZ; process.env.TZ = 'Asia/Hong_Kong';
 try {
 const picked=[],opened=[],day='2026-11-23';
 const items=[item,{...item,occurrence_date:'2026-11-24',title:'第二场'}, {...item,event_id:'all',is_all_day:true,start_at:null,end_at:null,start_date:day,end_date:day}, {...item,event_id:'four'}, {...item,event_id:'five'}];
 const props={days:[day],month:'2026-11',occurrences:items,onSelectDay:day=>picked.push(day),onOpen:item=>opened.push(occurrenceKey(item)),disabled:false};
 const html=renderToStaticMarkup(createElement(MonthGridView,props)); assert.match(html,/\+2 更多/); assert.match(html,/calendar-month-blank/);
 const tree=MonthGridView(props),nodes=[];
 function walk(node){if(Array.isArray(node))return node.forEach(walk);if(!node||typeof node!=='object')return;nodes.push(node);walk(node.props?.children);}
 walk(tree);
 const chips=nodes.filter(node=>node.type?.name==='CalendarEventChip'); assert.equal(chips.length,3); assert.equal(chips[0].props.item.is_all_day,true);
 assert.equal(new Set(chips.map(node=>node.key)).size,3);
 const chip=chips[1].type(chips[1].props); let stopped=false; chip.props.onClick({stopPropagation(){stopped=true;}}); assert.equal(stopped,true); assert.equal(opened.length,1); assert.equal(picked.length,0);
 nodes.find(node=>node.props?.className==='calendar-month-blank').props.onClick(); assert.deepEqual(picked,[day]);
 } finally { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; }
});

// Exercise actual component callbacks with stable hook storage and DOM geometry.
// This is an event contract test; native browser capture/scroll remains a browser check.
const hooksUrl = moduleUrl(`
export function useRef(initial) { const h=globalThis.calendarHooks,i=h.index++; return h.values[i] ??= {current:initial}; }
export function useMemo(compute,deps) {
 const h=globalThis.calendarHooks,i=h.index++,cached=h.values[i];
 if(!cached||deps.some((dep,j)=>!Object.is(dep,cached.deps[j])))h.values[i]={deps,value:compute()};
 return h.values[i].value;
}
export function useState(initial) { const h=globalThis.calendarHooks,i=h.index++; if(!(i in h.values))h.values[i]=typeof initial==='function'?initial():initial; return [h.values[i],value=>{h.values[i]=typeof value==='function'?value(h.values[i]):value;}]; }
export function useEffect() {}
`);
const timeGridUrl = moduleUrl((await read('../src/features/calendar/TimeGridView.tsx')).replace("'react'",JSON.stringify(hooksUrl)).replace("'lucide-react'",JSON.stringify(import.meta.resolve('lucide-react'))).replace("'../../lib/calendar'",JSON.stringify(datesUrl)).replace("'../../lib/calendarEvents'",JSON.stringify(eventsUrl)).replace("'../../lib/calendarGrid'",JSON.stringify(gridUrl)).replace("'../../lib/timewheel'",JSON.stringify(timeUrl)).replace("'./CalendarEventChip'",JSON.stringify(chipUrl)));
const {default:TimeGridView,HOUR_HEIGHT,TOUCH_LONG_PRESS_MS} = await import(timeGridUrl);
function gridHarness() {
 const created=[],opened=[],dropped=[],days=['2026-11-23','2026-11-24'];
 globalThis.calendarHooks={index:0,values:[]};
 const props={days,occurrences:[item,{...item,event_id:'readonly',title:'只读会议',read_only:true,start_at:'2026-11-23T03:00:00Z',end_at:'2026-11-23T04:00:00Z'}],disabled:false,canCreate:true,onCreate:value=>created.push(value),onOpen:value=>opened.push(value),onReschedule:(value,patch)=>dropped.push({key:occurrenceKey(value),patch})};
 function render(){globalThis.calendarHooks.index=0;const tree=TimeGridView(props),nodes=[];function walk(node){if(Array.isArray(node))return node.forEach(walk);if(!node||typeof node!=='object')return;nodes.push(node);walk(node.props?.children);}walk(tree);return nodes;}
 const nodes=render(),grid=nodes.find(node=>node.props?.className==='calendar-time-grid');
 const columns=nodes.filter(node=>node.props?.['data-day']);
 const captures=new Set();
 grid.props.ref.current={querySelectorAll:()=>days.map((day,index)=>({dataset:{day},getBoundingClientRect:()=>({left:index*100,right:(index+1)*100,top:0})})),setPointerCapture:id=>captures.add(id),hasPointerCapture:id=>captures.has(id),releasePointerCapture:id=>captures.delete(id)};
 const pointer=(minute,day=0,extra={})=>({button:0,pointerId:1,clientX:day*100+50,clientY:minute/60*HOUR_HEIGHT,preventDefault(){},stopPropagation(){},...extra});
 const bodies=nodes.filter(node=>node.props?.className==='calendar-event-body');
 return {created,opened,dropped,props,grid,columns,bodies,nodes,render,pointer,captures};
}
check('Keyboard targets stay mounted during a drag and update when the date or permissions change',()=>{
 const previous=process.env.TZ;process.env.TZ='UTC';
 try {
  const h=gridHarness(), slots=nodes=>nodes.filter(node=>node.props?.className==='calendar-slot');
  const initial=slots(h.nodes);
  assert.equal(initial.length,96);
  assert.equal(initial[18].props.tabIndex,0);
  h.bodies[0].props.onPointerDown(h.pointer(75));
  h.grid.props.onPointerMove(h.pointer(135,1));
  assert.equal(slots(h.render())[18],initial[18]);
  h.grid.props.onPointerCancel(h.pointer(135,1));
  let focused;
  initial[18].props.onKeyDown({key:'ArrowDown',preventDefault(){},currentTarget:{parentElement:{querySelectorAll:()=>initial.map((_,i)=>({focus(){focused=i;}}))}}});
  assert.equal(focused,19);
  initial[19].props.onClick({detail:0});
  assert.equal(h.created[0].start_at,'2026-11-23T09:30:00Z');
  h.props.days=['2026-11-25'];
  slots(h.render())[47].props.onClick({detail:0});
  assert.equal(h.created[1].end_at,'2026-11-26T00:00:00Z');
  h.props.canCreate=false;
  const locked=slots(h.render())[18];
  assert.equal(locked.props.disabled,true);
  locked.props.onClick({detail:0});
  assert.equal(h.created.length,2);
 } finally {delete globalThis.calendarHooks;if(previous===undefined)delete process.env.TZ;else process.env.TZ=previous;}
});
check('Time-grid previews only change on a new snapped slot and include cross-column movement',()=>{
 const previous=process.env.TZ;process.env.TZ='UTC';
 try {
  const h=gridHarness(), grid=h.grid.props;
  for (const target of [h.columns[0],h.bodies[0],h.nodes.find(node=>node.props?.className==='calendar-resize')]) {
   target.props.onPointerDown(h.pointer(75));
   grid.onPointerMove(h.pointer(135));
   const before=globalThis.calendarHooks.values.slice();
   for (const minute of [136,137,140]) grid.onPointerMove(h.pointer(minute));
   globalThis.calendarHooks.values.forEach((value,i)=>assert.equal(value,before[i]));
   grid.onPointerMove(h.pointer(140,1));
   grid.onPointerUp(h.pointer(140,1));
  }
  assert.equal(h.created[0].end_at,'2026-11-23T02:15:00Z');
  assert.equal(h.dropped[0].patch.start_at,'2026-11-24T02:00:00Z');
  assert.equal(h.dropped[1].patch.end_at,'2026-11-24T02:15:00Z');
 } finally {delete globalThis.calendarHooks;if(previous===undefined)delete process.env.TZ;else process.env.TZ=previous;}
});
check('Time-grid event contracts: blank click, live 15m selection, reverse selection and cancellation',()=>{
 const previous=process.env.TZ;process.env.TZ='UTC';
 try {
  const h=gridHarness();
  h.columns[0].props.onPointerDown(h.pointer(550));h.grid.props.onPointerUp(h.pointer(550));
  assert.equal(h.created[0].start_at,'2026-11-23T09:00:00Z');assert.equal(h.created[0].end_at,'2026-11-23T10:00:00Z');
  h.columns[0].props.onPointerDown(h.pointer(600));h.grid.props.onPointerMove(h.pointer(675));
  assert.ok(h.render().some(node=>node.props?.className==='calendar-selection'));
  h.grid.props.onPointerUp(h.pointer(675));assert.equal(h.created[1].start_at,'2026-11-23T10:00:00Z');assert.equal(h.created[1].end_at,'2026-11-23T11:15:00Z');
  h.columns[0].props.onPointerDown(h.pointer(675));h.grid.props.onPointerMove(h.pointer(600));h.grid.props.onPointerUp(h.pointer(600));
  assert.equal(h.created[2].start_at,'2026-11-23T10:00:00Z');assert.equal(h.created[2].end_at,'2026-11-23T11:15:00Z');
  h.columns[0].props.onPointerDown(h.pointer(600));h.grid.props.onPointerMove(h.pointer(690));h.grid.props.onPointerCancel(h.pointer(690));assert.equal(h.created.length,3);assert.equal(h.captures.size,0);
 } finally {delete globalThis.calendarHooks;if(previous===undefined)delete process.env.TZ;else process.env.TZ=previous;}
});
check('Time-grid event contracts: click, cross-column drag, unchanged duration and suppressed drag click',()=>{
 const previous=process.env.TZ;process.env.TZ='UTC';
 try {
  const h=gridHarness(),body=h.bodies[0];
  body.props.onPointerDown(h.pointer(75));h.grid.props.onPointerUp(h.pointer(75));body.props.onClick({detail:1,stopPropagation(){}});assert.equal(h.opened.length,1);
  body.props.onPointerDown(h.pointer(75));h.grid.props.onPointerMove(h.pointer(135,1));h.grid.props.onPointerUp(h.pointer(135,1));body.props.onClick({detail:1,stopPropagation(){}});
  assert.equal(h.opened.length,1);assert.equal(h.dropped.length,1);assert.equal(h.dropped[0].key,occurrenceKey(item));
  assert.deepEqual(h.dropped[0].patch,{start_at:'2026-11-24T02:00:00Z',end_at:'2026-11-24T03:00:00Z'});
  assert.equal(Date.parse(h.dropped[0].patch.end_at)-Date.parse(h.dropped[0].patch.start_at),3600000);
  h.bodies[1].props.onPointerDown(h.pointer(190));h.bodies[1].props.onClick({detail:1,stopPropagation(){}});assert.equal(h.opened.length,2);assert.equal(h.opened[1].read_only,true);
  body.props.onClick({detail:0,stopPropagation(){}});assert.equal(h.opened.length,3);
 } finally {delete globalThis.calendarHooks;if(previous===undefined)delete process.env.TZ;else process.env.TZ=previous;}
});
check('Time-grid event contracts: resize preserves start and enforces minimum duration',()=>{
 const previous=process.env.TZ;process.env.TZ='UTC';
 try {
  const h=gridHarness(),resize=h.nodes.find(node=>node.props?.className==='calendar-resize');
  resize.props.onPointerDown(h.pointer(120));h.grid.props.onPointerMove(h.pointer(180));h.grid.props.onPointerUp(h.pointer(180));
  assert.deepEqual(h.dropped[0].patch,{start_at:item.start_at,end_at:'2026-11-23T03:00:00Z'});
  resize.props.onPointerDown(h.pointer(120));h.grid.props.onPointerMove(h.pointer(30));h.grid.props.onPointerUp(h.pointer(30));assert.equal(h.dropped[1].patch.end_at,'2026-11-23T01:15:00Z');
  h.props.disabled=true;const nodes=h.render();nodes.find(node=>node.props?.className==='calendar-event-body').props.onPointerDown(h.pointer(75));h.grid.props.onPointerMove(h.pointer(135));h.grid.props.onPointerUp(h.pointer(135));assert.equal(h.dropped.length,2);
 } finally {delete globalThis.calendarHooks;if(previous===undefined)delete process.env.TZ;else process.env.TZ=previous;}
});
check('Time-grid touch contracts: scroll cancels cleanly, quick tap opens/creates and long-press arms drag',()=>{
 const previous=process.env.TZ,origSetTimeout=globalThis.setTimeout,origClearTimeout=globalThis.clearTimeout;
 process.env.TZ='UTC';
 const timers=new Map(); let nextId=1;
 globalThis.setTimeout=(fn,delay)=>{const id=nextId++;timers.set(id,{fn,delay});return id;};
 globalThis.clearTimeout=id=>{timers.delete(id);};
 try {
  const h=gridHarness();
  let prevented=0;
  h.columns[0].props.onPointerDown(h.pointer(600,0,{pointerType:'touch',preventDefault(){prevented++;}}));
  assert.equal(prevented,0); assert.equal(h.captures.size,0); assert.equal(timers.size,1);
  assert.equal([...timers.values()][0].delay,TOUCH_LONG_PRESS_MS);
  h.grid.props.onPointerMove(h.pointer(615,0,{pointerType:'touch'}));
  assert.equal(timers.size,0);
  h.grid.props.onPointerUp(h.pointer(615,0,{pointerType:'touch'}));
  assert.equal(h.created.length,0); assert.equal(h.captures.size,0);
  h.columns[0].props.onPointerDown(h.pointer(550,0,{pointerType:'touch'}));
  h.grid.props.onPointerUp(h.pointer(550,0,{pointerType:'touch'}));
  assert.equal(h.created.length,1); assert.equal(timers.size,0);
  h.bodies[0].props.onPointerDown(h.pointer(75,0,{pointerType:'touch'}));
  h.grid.props.onPointerUp(h.pointer(75,0,{pointerType:'touch'}));
  h.bodies[0].props.onClick({detail:1,stopPropagation(){}});
  assert.equal(h.opened.length,1);
  h.bodies[0].props.onPointerDown(h.pointer(75,0,{pointerType:'touch'}));
  const timer=[...timers.values()][0]; timer.fn();
  assert.ok(h.captures.has(1));
  assert.ok(h.render().some(node=>node.props?.className==='calendar-time-grid is-touch-dragging'));
  h.grid.props.onPointerMove(h.pointer(135,1,{pointerType:'touch'}));
  h.grid.props.onPointerUp(h.pointer(135,1,{pointerType:'touch'}));
  assert.equal(h.dropped.length,1);
  assert.deepEqual(h.dropped[0].patch,{start_at:'2026-11-24T02:00:00Z',end_at:'2026-11-24T03:00:00Z'});
  assert.equal(h.captures.size,0);
  assert.ok(h.render().some(node=>node.props?.className==='calendar-time-grid'));
 } finally {
  globalThis.setTimeout=origSetTimeout; globalThis.clearTimeout=origClearTimeout;
  delete globalThis.calendarHooks;
  if(previous===undefined)delete process.env.TZ;else process.env.TZ=previous;
 }
});
console.log(`Calendar grid passed: ${checks} groups covering pure exports, DST, month and pointer interaction contracts.`);
