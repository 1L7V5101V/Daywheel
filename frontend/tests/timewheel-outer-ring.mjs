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
const outerUrl = moduleUrl((await read('../src/components/shared/timewheelOuterRing.ts')).replace("'../../lib/calendar'", JSON.stringify(datesUrl)).replace("'../../lib/calendarGrid'", JSON.stringify(gridUrl)));
const { layoutOuterRingTracks, ringArcPath, upcomingAndTodayEvents } = await import(outerUrl);
const day = '2026-11-29', zone = 'Asia/Hong_Kong';
const base = {
 id: 'one', event_id: 'one', master_id: null, occurrence_date: day, is_recurring: false, is_exception: false,
 read_only: false, calendar_id: 'local', calendar_name: '个人日程', calendar_source_type: 'local', color: '#A3B8D1', title: '科研',
 description: '', location: '', is_all_day: false, start_at: day + 'T01:00:00Z', end_at: day + 'T02:00:00Z',
 start_date: null, end_date: null, event_timezone: zone, recurrence: null, reminders: [], display_from_at: null, display_from_date: null, external_html_link: null, version: 1,
};
const timed = (id, start, end) => ({ ...base, id, event_id: id, start_at: `${day}T${start}:00+08:00`, end_at: `${day}T${end}:00+08:00` });
const allDay = (id = 'all') => ({ ...base, id, event_id: id, is_all_day: true, start_at: null, end_at: null, start_date: day, end_date: day });
let checks = 0;
function check(name, test) { test(); checks++; console.log(`PASS: ${name}`); }
const layout = items => layoutOuterRingTracks(items, day, zone);
function assertBands(result) {
 const bands = new Map(result.tracks.map(arc => [arc.trackIndex, arc]));
 assert.equal(bands.size, result.totalTracks);
 const sorted = [...bands.values()].sort((a,b) => a.trackIndex-b.trackIndex);
 for (const [i, arc] of sorted.entries()) {
  assert.equal(arc.trackCount, result.totalTracks);
  assert.ok(arc.rInner >= 144 && arc.rOuter <= 176 && arc.rOuter > arc.rInner);
  if (i) assert.ok(sorted[i-1].rOuter < arc.rInner, 'radial bands never overlap');
 }
}
check('Empty and single timed ring, adjacent events reuse the same track', () => {
 assert.deepEqual(layout([]), { tracks: [], totalTracks: 0 });
 const single = layout([base]);
 assert.equal(single.totalTracks,1); assert.equal(single.tracks[0].startMin,540); assert.equal(single.tracks[0].endMin,600);
 assert.equal(single.tracks[0].rInner,144); assert.equal(single.tracks[0].rOuter,176);
 const adjacent = layout([timed('later','10:00','11:00'),base]);
 assert.equal(adjacent.totalTracks,1); assert.deepEqual(adjacent.tracks.map(a=>a.trackIndex),[0,0]);
});
check('Two and three overlapping timed events use separate concentric bands', () => {
 for (const count of [2,3]) {
  const result = layout(Array.from({length:count},(_,i)=>({...base,id:String(i),event_id:String(i)})));
  assert.equal(result.totalTracks,count); assertBands(result);
 }
 const packed = layout([base,timed('overlap','09:30','10:30'),timed('after','10:00','11:00')]);
 assert.equal(packed.totalTracks,2); assert.equal(packed.tracks.find(a=>a.key.startsWith('after:')).trackIndex,0);
});
check('Cross-midnight clipping, exclusive end, display_from_at and display_from_date', () => {
 const cross = {...base,start_at:'2026-11-28T23:00:00+08:00',end_at:day+'T01:00:00+08:00'};
 assert.deepEqual(layout([cross]).tracks.map(a=>[a.startMin,a.endMin]),[[0,60]]);
 assert.deepEqual(layoutOuterRingTracks([cross],'2026-11-28',zone).tracks.map(a=>[a.startMin,a.endMin]),[[1380,1440]]);
 assert.equal(layout([{...cross,end_at:day+'T00:00:00+08:00'}]).totalTracks,0);
 assert.deepEqual(layout([{...cross,display_from_at:day+'T00:30:00+08:00'}]).tracks.map(a=>[a.startMin,a.endMin]),[[30,60]]);
 assert.equal(layout([{...cross,display_from_at:cross.end_at}]).totalTracks,0);
 assert.equal(layout([{...base,display_from_date:'2026-11-30'}]).totalTracks,0);
});
check('All-day events each occupy an entire separate ring, alongside timed bands', () => {
 for (const count of [1,2,3]) {
  const items = Array.from({length:count},(_,i)=>allDay('all'+i));
  for (const withTimed of [false,true]) {
   const result = layout(withTimed ? [...items,base] : items);
   assert.equal(result.totalTracks,count+Number(withTimed)); assertBands(result);
   assert.equal(result.tracks.filter(a=>a.isAllDay).length,count);
   result.tracks.filter(a=>a.isAllDay).forEach(a=>{assert.equal(a.startMin,0);assert.equal(a.endMin,1440);});
  }
 }
 const multi = {...allDay(),start_date:'2026-11-28',end_date:'2026-11-30',display_from_date:day};
 assert.equal(layoutOuterRingTracks([multi],'2026-11-28',zone).totalTracks,0);
 assert.equal(layout([multi]).totalTracks,1);
 assert.equal(layoutOuterRingTracks([multi],'2026-11-30',zone).totalTracks,1);
 assert.equal(layoutOuterRingTracks([multi],'2026-12-01',zone).totalTracks,0);
});
check('Crowded days retain positive, disjoint bands and custom ring dimensions', () => {
 const crowded = layout(Array.from({length:40},(_,i)=>allDay('all'+i))); assertBands(crowded);
 const custom = layoutOuterRingTracks([base,allDay()],day,zone,{innerR:100,outerR:120,gap:3});
 assert.equal(custom.tracks[0].rInner,100); assert.equal(custom.tracks[1].rOuter,120);
 assert.equal(custom.tracks[1].rInner-custom.tracks[0].rOuter,3);
 assert.throws(()=>layoutOuterRingTracks([],day,zone,{innerR:176,outerR:144}),RangeError);
});
check('Partial arcs use clockwise outer and counterclockwise inner SVG arcs', () => {
 for (const [angle,large] of [[Math.PI/2,0],[Math.PI*1.5,1]]) {
  const path = ringArcPath(210,210,144,176,0,angle);
  assert.ok(path.startsWith('M210 34 A176 176'));
  assert.ok(path.includes(`A176 176 0 ${large} 1`)); assert.ok(path.includes(`A144 144 0 ${large} 0`));
  assert.equal((path.match(/A/g)||[]).length,2); assert.equal((path.match(/L/g)||[]).length,1); assert.ok(path.endsWith('Z'));
  assert.doesNotMatch(path,/NaN|Infinity/);
 }
});
check('Full 360 degree annulus uses four half arcs without a line through the center', () => {
 for (const start of [0,Math.PI/3]) {
  const path = ringArcPath(210,210,144,176,start,start+Math.PI*2);
  assert.equal((path.match(/A/g)||[]).length,4); assert.equal((path.match(/M/g)||[]).length,2);
  assert.equal((path.match(/Z/g)||[]).length,2); assert.doesNotMatch(path,/L|NaN|Infinity/);
  assert.equal((path.match(/0 0 1/g)||[]).length,2); assert.equal((path.match(/0 0 0/g)||[]).length,2);
 }
});
check('Today highlight selects nearest upcoming before active event and rounds up', () => {
 const now = Date.parse(day+'T09:15:01+08:00'), active=timed('active','09:00','10:00'), next=timed('next','09:30','10:30'), later=timed('later','11:00','12:00');
 const result = upcomingAndTodayEvents([later,active,next,allDay()],day,now,zone);
 assert.equal(result.highlight.occurrence.id,'next'); assert.equal(result.highlight.mode,'upcoming'); assert.equal(result.highlight.minutes,15);
 assert.deepEqual(result.todayList.map(a=>a.id),['all','active','next','later']);
 assert.equal(upcomingAndTodayEvents([next],day,Date.parse(next.start_at)-1,zone).highlight.minutes,1);
});
check('In-progress fallback excludes ended and all-day events, non-today has no highlight', () => {
 const active = timed('active','09:00','10:00');
 const now=Date.parse(day+'T09:45:01+08:00');
 const highlight=upcomingAndTodayEvents([allDay(),active],day,now,zone).highlight;
 assert.equal(highlight.mode,'in_progress'); assert.equal(highlight.minutes,15);
 assert.equal(upcomingAndTodayEvents([active],day,Date.parse(active.end_at),zone).highlight,null);
 assert.equal(upcomingAndTodayEvents([allDay()],day,now,zone).highlight,null);
 const result=upcomingAndTodayEvents([timed('later','11:00','12:00'),active,allDay()],day,now+86400000,zone);
 assert.equal(result.highlight,null); assert.deepEqual(result.todayList.map(a=>a.id),['all','active','later']);
 assert.equal(upcomingAndTodayEvents([{...active,display_from_date:'2026-11-30'}],day,now,zone).todayList.length,0);
});
check('Highlight date follows the supplied timezone or device local timezone', () => {
 const now=Date.parse(day+'T00:30:00+08:00'), early=timed('early','01:00','02:00');
 assert.ok(upcomingAndTodayEvents([early],day,now,zone).highlight);
 assert.equal(upcomingAndTodayEvents([early],day,now,'UTC').highlight,null);
 const previous=process.env.TZ; process.env.TZ=zone;
 try { assert.ok(upcomingAndTodayEvents([early],day,now).highlight); }
 finally { if(previous===undefined) delete process.env.TZ; else process.env.TZ=previous; }
});

const glassSurfaceStub = moduleUrl('export default function GlassSurface(){ return null; }');
const glassEffectsStub = moduleUrl('export function triggerGather(){ return () => {}; }');
const feedbackUrl = moduleUrl((await read('../src/components/shared/Feedback.tsx')).replace("'react'",JSON.stringify(import.meta.resolve('react'))).replace("'./GlassSurface'",JSON.stringify(glassSurfaceStub)).replace("'./glassEffects'",JSON.stringify(glassEffectsStub)));
const {default:Panel} = await import(moduleUrl((await read('../src/features/timewheel/PlannedComparisonPanel.tsx')).replace("'../../components/shared/Feedback'",JSON.stringify(feedbackUrl)).replace("'../../lib/calendar'",JSON.stringify(datesUrl))));
check('Comparison renders API totals, all statuses, all-day chips, durations and breakdowns', () => {
 const timed_items=['upcoming','in_progress','completed_recorded','completed_unrecorded'].map((status,i)=>({event_id:String(i),occurrence_date:day,title:'会议'+i,calendar_name:'个人日程',color:'#9CB7A0',status,clipped_start_at:base.start_at,clipped_end_at:base.end_at,planned_seconds:3600,recorded_during_seconds:1800,unrecorded_during_seconds:300,breakdown:[{activity_type_id:'research',activity_type_name:'科研',category_name:'学习与工作',color:'#9CB7A0',seconds:1800}]}));
 const data={tz:zone,summary:{planned_seconds:3600,actual_recorded_seconds:5400,overlap_recorded_seconds:1800,unplanned_actual_seconds:3600,coverage_ratio:0.5},days:[{date:day,all_day_events:[allDay()],timed_items}]};
 const html=renderToStaticMarkup(createElement(Panel,{data,pending:false,error:null,onRetry(){}}));
 for(const text of ['计划时长','实际记录','计划内记录','执行覆盖率','50%','即将开始','进行中','已记录','未记录','全天 · 科研','学习与工作','科研 · 30 分','未记录 5 分']) assert.ok(html.includes(text),text);
 assert.equal((html.match(/role="progressbar"/g)||[]).length,4); assert.ok(html.includes('width:50%'));
 data.summary.coverage_ratio=null;
 assert.ok(renderToStaticMarkup(createElement(Panel,{data,pending:false,error:null,onRetry(){}})).includes('—'));
});
check('Comparison has loading, empty and retryable error states', () => {
 assert.ok(renderToStaticMarkup(createElement(Panel,{pending:true,error:null,onRetry(){}})).includes('正在读取对比'));
 assert.ok(renderToStaticMarkup(createElement(Panel,{pending:false,error:new Error('offline'),onRetry(){}})).includes('重试'));
 const data={tz:zone,summary:{planned_seconds:0,actual_recorded_seconds:0,overlap_recorded_seconds:0,unplanned_actual_seconds:0,coverage_ratio:null},days:[{date:day,all_day_events:[],timed_items:[]}]};
 assert.ok(renderToStaticMarkup(createElement(Panel,{data,pending:false,error:null,onRetry(){}})).includes('当天没有定时日程'));
});
// Exercise the shipped SVG callbacks with the same hook harness used by calendar-grid.
const hooksUrl = moduleUrl(`
export function useRef(initial) { const h=globalThis.wheelHooks,i=h.index++; return h.values[i] ??= {current:initial}; }
export function useMemo(factory) { return factory(); }
export function useState(initial) { const h=globalThis.wheelHooks,i=h.index++; if(!(i in h.values))h.values[i]=initial; return [h.values[i],value=>{h.values[i]=typeof value==='function'?value(h.values[i]):value;}]; }
export function useEffect() {}
export function useLayoutEffect() {}
`);
const geometryUrl=moduleUrl((await read('../src/components/shared/timewheelGeometry.ts')).replace("'../../lib/timewheel'",JSON.stringify(timeUrl)));
const { wheelLabelPosition, wheelBoundaries } = await import(geometryUrl);
check('Drag limits keep adjacent records, gaps and cross-day neighbours in chronological order', () => {
 const start = Date.parse(day + 'T00:00:00Z'), h = 3600000;
 const row = (id, from, to) => ({ id, start_at: new Date(start + from*h).toISOString(), end_at: new Date(start + to*h).toISOString() });
 const rows = [row('future',13,15), row('after',5,7), row('before',-1,1), row('next',1,3), {...row('deleted',3,4),deleted_at:day}];
 const handles = wheelBoundaries(rows, start, start+24*h, rows[2].start_at, start+12*h);
 assert.deepEqual(handles.map(b=>[(b.ms-start)/h,b.left?.id,b.right?.id,(b.low-start)/h,(b.high-start)/h]), [
  [1,'before','next',-1,3], [3,'next',undefined,1,5], [5,undefined,'after',3,7], [7,'after',undefined,5,12],
 ]);
 assert.equal(rows[0].id,'future');
});
check('Text rectangles balance angular-edge clearance and stay inside the wheel', () => {
 for (const [a,b,width,height] of [[0,Math.PI/2,64,18],[Math.PI/6,Math.PI*2/3,48,18],[Math.PI*5/6,Math.PI*7/6,32,18],[Math.PI/2,Math.PI*3/2,60,18]]) {
  const p=wheelLabelPosition(a,b,width,height), x=p.x-210, y=p.y-210;
  const first=Math.cos(a)*x+Math.sin(a)*y-(Math.abs(Math.cos(a))*width+Math.abs(Math.sin(a))*height)/2;
  const second=-Math.cos(b)*x-Math.sin(b)*y-(Math.abs(Math.cos(b))*width+Math.abs(Math.sin(b))*height)/2;
  assert.ok(Math.abs(first-second)<.00001);
  for (const dx of [-width/2,width/2]) for (const dy of [-height/2,height/2]) assert.ok(Math.hypot(x+dx,y+dy)<=136.00001);
 }
 assert.deepEqual(wheelLabelPosition(0,Math.PI*2,64,18),{x:210,y:210});
});
const motionUrl = moduleUrl('export const motionAllowed = () => true;');
const {default:Wheel}=await import(moduleUrl((await read('../src/components/shared/TimeWheelSvg.tsx')).replace("'./GlassSurface'",JSON.stringify(glassSurfaceStub)).replace("'react'",JSON.stringify(hooksUrl)).replace("'./motion'",JSON.stringify(motionUrl)).replace("'../../lib/timewheel'",JSON.stringify(timeUrl)).replace("'./timewheelGeometry'",JSON.stringify(geometryUrl)).replace("'../../lib/calendarGrid'",JSON.stringify(gridUrl)).replace("'./timewheelOuterRing'",JSON.stringify(outerUrl))));
function wheelHarness() {
 globalThis.wheelHooks={index:0,values:[]};
 const selected=[],planned=[],created=[],boundaries=[],backfills=[];
 const record=(id,start,end)=>({id,activity_type_id:'research',start_at:`${day}T${start}:00Z`,end_at:`${day}T${end}:00Z`,is_unrecorded:false,deleted_at:null});
 const props={day,now:Date.parse(day+'T12:00:00Z'),records:[record('left','01:00','02:00'),record('right','02:00','03:00')],categories:{categories:[{id:'work',color:'#9CB7A0',types:[{id:'research',name:'科研'}]}]},anchor:day+'T01:00:00Z',plannedOccurrences:[base,allDay()],onSelect:s=>selected.push(s),onSelectPlanned:s=>planned.push(s),onCreatePlanned:s=>created.push(s),onBoundary:b=>boundaries.push(b),onBackfillEnd:(ms,commit)=>backfills.push([ms,commit])};
 function render() {
  globalThis.wheelHooks.index=0;const tree=Wheel(props),nodes=[];
  function walk(node){if(Array.isArray(node))return node.forEach(walk);if(!node||typeof node!=='object')return;nodes.push(node);walk(node.props?.children);}
  walk(tree);return nodes;
 }
 const nodes=render(),svg=nodes.find(n=>n.type==='svg');
 svg.props.ref.current={getBoundingClientRect:()=>({left:0,top:0,width:420,height:420}),getScreenCTM:()=>({inverse:()=>({})}),setPointerCapture(){}};
 const pointer=minute=>{const angle=minute/1440*Math.PI*2;return{clientX:210+Math.sin(angle)*160,clientY:210-Math.cos(angle)*160,pointerId:1,buttons:1,currentTarget:svg.props.ref.current,preventDefault(){},stopPropagation(){}};};
 return{props,nodes,svg,render,pointer,selected,planned,created,boundaries,backfills};
}
check('SVG outer clicks snap at 30 minutes, cap at midnight, isolate event clicks and support keys',()=>{
 const oldZone=process.env.TZ,oldPoint=globalThis.DOMPoint;process.env.TZ='UTC';
 globalThis.DOMPoint=class {constructor(x,y){this.x=x;this.y=y;}matrixTransform(){return this;}};
 try {
  const h=wheelHarness(),blank=h.nodes.find(n=>n.props?.className==='planned-ring-background'),arcs=h.nodes.filter(n=>n.props?.className==='planned-ring-arc');
  blank.props.onClick(h.pointer(554));blank.props.onClick(h.pointer(1439));
  assert.deepEqual(h.created,[{startMin:540,endMin:600},{startMin:1410,endMin:1440}]);
  let stopped=false;arcs[0].props.onClick({stopPropagation(){stopped=true;}});
  assert.ok(stopped);assert.equal(h.planned[0].event_id,'one');assert.equal(h.created.length,2);
  arcs[1].props.onKeyDown({key:'Enter',preventDefault(){}});assert.ok(h.planned[1].is_all_day);
  arcs[0].props.onMouseEnter();assert.ok(h.render().find(n=>n.props?.className==='wheel-detail').props.children.includes('[日程] 科研'));
  h.props.disabled=true;
  let nodes=h.render();nodes.find(n=>n.props?.className==='planned-ring-background').props.onClick(h.pointer(600));
  nodes.find(n=>n.props?.className==='planned-ring-arc').props.onClick({stopPropagation(){}});
  assert.equal(h.created.length,2);assert.equal(h.planned.length,2);
  h.props.disabled=false;h.props.backfill={start:Date.parse(day+'T03:00:00Z'),end:Date.parse(day+'T04:00:00Z'),color:'#9CB7A0'};
  h.render().find(n=>n.props?.className==='planned-ring-background').props.onClick(h.pointer(600));assert.equal(h.created.length,2);
 }finally{delete globalThis.wheelHooks;if(oldZone===undefined)delete process.env.TZ;else process.env.TZ=oldZone;if(oldPoint===undefined)delete globalThis.DOMPoint;else globalThis.DOMPoint=oldPoint;}
});
check('SVG inner record/gap selection, shared boundary drag, squeeze endpoint and cancellation remain functional',()=>{
 const previous=process.env.TZ;process.env.TZ='UTC';
 try {
  const h=wheelHarness(),actual=h.nodes.filter(n=>n.type==='path'&&n.props.role==='button'&&!n.props.className);
  actual[0].props.onClick();actual.at(-1).props.onClick();assert.equal(h.selected[0].record.id,'left');assert.equal(h.selected[1].record,undefined);
  const handle=h.nodes.find(n=>n.props?.className==='boundary-handle'&&n.props['aria-label'].includes('02:00'));
  handle.props.onPointerDown(h.pointer(120));h.svg.props.onPointerMove(h.pointer(150));h.svg.props.onPointerUp(h.pointer(150));
  assert.deepEqual(h.boundaries[0],{left_record_id:'left',right_record_id:'right',new_boundary_at:day+'T02:30:00Z'});
  handle.props.onPointerDown(h.pointer(120));h.svg.props.onPointerMove(h.pointer(240));h.svg.props.onPointerUp(h.pointer(240));
  assert.equal(h.boundaries[1].new_boundary_at,day+'T03:00:00Z');
  handle.props.onPointerDown(h.pointer(120));h.svg.props.onPointerCancel();h.svg.props.onPointerUp(h.pointer(180));assert.equal(h.boundaries.length,2);
  const circle=h.nodes.find(n=>n.type==='circle'&&n.props.r==='136');assert.ok(circle);
  assert.equal(h.nodes.filter(n=>n.props?.className==='wheel-hour').length,24);
  const pointer=h.nodes.find(n=>n.type==='line'&&n.props.strokeDasharray==='5 4');assert.equal(pointer.props.y2,388);
 }finally{delete globalThis.wheelHooks;if(previous===undefined)delete process.env.TZ;else process.env.TZ=previous;}
});
check('SVG backfill end-line preview and commit remain separate from planned selection',()=>{
 const previous=process.env.TZ;process.env.TZ='UTC';
 try {
  const h=wheelHarness();h.props.backfill={start:Date.parse(day+'T03:00:00Z'),end:Date.parse(day+'T04:00:00Z'),color:'#9CB7A0'};
  const nodes=h.render(),svg=nodes.find(n=>n.type==='svg');
  svg.props.onPointerDown(h.pointer(300));svg.props.onPointerMove(h.pointer(360));svg.props.onPointerUp(h.pointer(360));
  assert.deepEqual(h.backfills,[[Date.parse(day+'T05:00:00Z'),false],[Date.parse(day+'T06:00:00Z'),false],[Date.parse(day+'T06:00:00Z'),true]]);
  nodes.find(n=>n.props?.className==='planned-ring-arc').props.onClick({stopPropagation(){}});assert.equal(h.planned.length,0);
  nodes.find(n=>n.type==='path'&&n.props.role==='button'&&!n.props.className).props.onClick();assert.equal(h.selected.length,0);
 }finally{delete globalThis.wheelHooks;if(previous===undefined)delete process.env.TZ;else process.env.TZ=previous;}
});
check('SVG movable red line drag, clamp, reset to now, cancel and keyboard adjustments',()=>{
 const previous=process.env.TZ;process.env.TZ='UTC';
 try {
  const h=wheelHarness();
  const redChanges=[];
  h.props.redLineMin=Date.parse(day+'T03:00:00Z');
  h.props.redLineEnd=null;
  h.props.onRedLineChange=ms=>{redChanges.push(ms);h.props.redLineEnd=ms;};
  let nodes=h.render(),svg=nodes.find(n=>n.type==='svg');
  let handle=nodes.find(n=>n.props?.className?.includes('red-line-handle'));
  assert.ok(handle,'red line handle renders when redLineMin < now');
  // Dragging red line to 06:00 commits 06:00 and renders ghost now line + preview wedge
  handle.props.onPointerDown(h.pointer(720));
  svg.props.onPointerMove(h.pointer(360));
  let previewNodes=h.render();
  assert.ok(previewNodes.find(n=>n.props?.className==='red-line-preview'));
  assert.ok(previewNodes.find(n=>n.props?.className==='red-line-now-ghost'));
  svg.props.onPointerUp(h.pointer(360));
  assert.equal(redChanges[0],Date.parse(day+'T06:00:00Z'));
  // Dragging below redLineMin clamps to redLineMin + 1000
  nodes=h.render();handle=nodes.find(n=>n.props?.className?.includes('red-line-handle'));
  handle.props.onPointerDown(h.pointer(360));
  svg.props.onPointerMove(h.pointer(120));
  svg.props.onPointerUp(h.pointer(120));
  assert.equal(redChanges[1],Date.parse(day+'T03:00:00Z')+1000);
  // Dragging past now commits null (restores live current time)
  nodes=h.render();handle=nodes.find(n=>n.props?.className?.includes('red-line-handle'));
  handle.props.onPointerDown(h.pointer(300));
  svg.props.onPointerMove(h.pointer(780));
  svg.props.onPointerUp(h.pointer(780));
  assert.equal(redChanges[2],null);
  // Cancel does not emit change
  nodes=h.render();handle=nodes.find(n=>n.props?.className?.includes('red-line-handle'));
  handle.props.onPointerDown(h.pointer(720));
  svg.props.onPointerMove(h.pointer(480));
  svg.props.onPointerCancel();
  svg.props.onPointerUp(h.pointer(480));
  assert.equal(redChanges.length,3);
  // Keyboard navigation adjusts and resets
  nodes=h.render();handle=nodes.find(n=>n.props?.className?.includes('red-line-handle'));
  handle.props.onKeyDown({key:'ArrowLeft',shiftKey:false,preventDefault(){}});
  assert.equal(redChanges[3],Date.parse(day+'T11:55:00Z'));
  nodes=h.render();handle=nodes.find(n=>n.props?.className?.includes('red-line-handle'));
  handle.props.onKeyDown({key:'ArrowRight',shiftKey:true,preventDefault(){}});
  assert.equal(redChanges[4],Date.parse(day+'T11:56:00Z'));
  nodes=h.render();handle=nodes.find(n=>n.props?.className?.includes('red-line-handle'));
  handle.props.onKeyDown({key:'Escape',shiftKey:false,preventDefault(){}});
  assert.equal(redChanges[5],null);
  // Handle hides during backfill, disabled, or when redLineMin >= now
  h.props.backfill={start:Date.parse(day+'T03:00:00Z'),end:Date.parse(day+'T04:00:00Z'),color:'#9CB7A0'};
  assert.equal(h.render().find(n=>n.props?.className?.includes('red-line-handle')),undefined);
  h.props.backfill=undefined;h.props.disabled=true;
  assert.equal(h.render().find(n=>n.props?.className?.includes('red-line-handle')),undefined);
  h.props.disabled=false;h.props.redLineMin=h.props.now;
  assert.equal(h.render().find(n=>n.props?.className?.includes('red-line-handle')),undefined);
 }finally{delete globalThis.wheelHooks;if(previous===undefined)delete process.env.TZ;else process.env.TZ=previous;}
});
check('Dashboard renders a hollow activity dial with 10-minute ticks, total and independent planned arcs',()=>{
 const previous=process.env.TZ;process.env.TZ='UTC';
 try {
  const h=wheelHarness();h.props.dashboard=true;h.props.totalMs=2*3600000+15*60000;
  const nodes=h.render();
  assert.ok(nodes.find(n=>n.props?.className==='dashboard-wheel-track'));
  const actual=nodes.filter(n=>n.props?.['data-wheel-record']);
  assert.equal(actual.length,2);
  assert.match(actual[0].props.d,/A169 169.*A108 108/);
  assert.equal(actual[0].props.fillRule,'evenodd');
  assert.equal(nodes.filter(n=>n.props?.className==='major-tick').length,24);
  assert.equal(nodes.filter(n=>n.props?.className==='minor-tick').length,120);
  assert.equal(nodes.filter(n=>n.props?.className==='wheel-hour').length,24);
  assert.equal(nodes.find(n=>n.props?.className==='dashboard-wheel-summary').props['aria-label'],'当天已记录 2 小时 15 分');
  assert.ok(nodes.find(n=>n.props?.className==='dashboard-now-label'));
  assert.ok(nodes.find(n=>n.props?.className==='planned-ring-arc').props.d.includes('A'));
  actual[0].props.onClick();assert.equal(h.selected[0].record.id,'left');
  h.props.plannedOccurrences=[];
  assert.ok(h.render().find(n=>n.props?.className==='planned-ring-background dashboard-empty-planned'));
 }finally{delete globalThis.wheelHooks;if(previous===undefined)delete process.env.TZ;else process.env.TZ=previous;}
});
console.log(`TimeWheel outer ring passed: ${checks} geometry, visibility, highlight, comparison and SVG interaction checks.`);
