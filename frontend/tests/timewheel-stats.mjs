import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const load = async path => readFile(new URL(path, import.meta.url), 'utf8');
const moduleUrl = source => 'data:text/javascript;base64,' + Buffer.from(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText.replaceAll('"react/jsx-runtime"', JSON.stringify(import.meta.resolve('react/jsx-runtime')))).toString('base64');
const calendarUrl = moduleUrl(await load('../src/lib/calendar.ts'));
const { weekGrid, heatLevel, heatColor, monthRange, shiftMonth, selectedDate, dayHref, validDate, hours } = await import(calendarUrl);
assert.deepEqual(weekGrid('2026-11-01', '2026-11-02'), [[null,null,null,null,null,null,'2026-11-01'],['2026-11-02',null,null,null,null,null,null]]);
for (const year of [1, 2024, 2025, 2026, 9999]) {
 const yearKey = String(year).padStart(4, '0');
 const weeks = weekGrid(`${yearKey}-01-01`, `${yearKey}-12-31`);
 const dates = weeks.flat().filter(Boolean);
 assert.equal(dates.length, year === 2024 ? 366 : 365);
 assert.equal(new Set(dates).size, dates.length);
 for (const week of weeks) week.forEach((day, index) => { if (day) assert.equal((new Date(day).getUTCDay() + 6) % 7, index); });
}
assert.deepEqual(monthRange('2024-02'), ['2024-02-01','2024-02-29']);
assert.deepEqual(monthRange('2026-02'), ['2026-02-01','2026-02-28']);
assert.equal(shiftMonth('2026-12',1),'2027-01');
assert.equal(shiftMonth('2026-01',-1),'2025-12');
assert.deepEqual(weekGrid('2026-11-02','2026-11-01'),[]);
assert.deepEqual([0,1,2,3,4].map(value => heatLevel(value,4)),[0,1,2,3,4]);
assert.equal(heatLevel(0,0),0); assert.equal(heatLevel(1,1),4); assert.equal(heatLevel(0.5,1),4);
assert.equal(heatLevel(1,100),1); assert.equal(heatLevel(100,100),4);
assert.match(heatColor(0,'#9CB7A0'),/hover/); assert.match(heatColor(4,'#9CB7A0'),/#9CB7A0 100%/);
assert.equal(selectedDate('?date=2024-02-29','fallback'),'2024-02-29');
for (const value of ['2026-02-29','2026-02-30','2026-13-01','2026-1-01','nope','']) assert.equal(selectedDate('?date='+value,'fallback'),'fallback');
assert.equal(selectedDate('?other=x','fallback'),'fallback');
assert.equal(selectedDate(dayHref('2026-11-28').split('?')[1],'fallback'),'2026-11-28');
assert.equal(validDate('2024-02-29'),true); assert.equal(hours(10080),'2.8 小时');
const timeUrl = moduleUrl(await load('../src/lib/timewheel.ts'));
const clientUrl = moduleUrl((await load('../src/api/client.ts')).replace("'@tanstack/react-query'",JSON.stringify(import.meta.resolve('@tanstack/react-query'))));
const apiUrl = moduleUrl((await load('../src/api/timewheel.ts')).replace("'./client'",JSON.stringify(clientUrl)).replace("'../lib/timewheel'",JSON.stringify(timeUrl)));
const {getMonthStats, getHeatmapStats, deviceTimeZone} = await import(apiUrl);
const calls = [
 [() => getMonthStats('2026-11','Asia/Hong_Kong'), {month:'2026-11',tz:'Asia/Hong_Kong'},'month'],
 [() => getMonthStats('2026-11'), {month:'2026-11',tz:deviceTimeZone()},'month'],
 [() => getHeatmapStats('2026-01-01','2026-12-31'), {from:'2026-01-01',to:'2026-12-31',tz:deviceTimeZone()},'heatmap'],
 [() => getHeatmapStats('2026-11-01','2026-11-30',{category_id:'c /&'},'America/New_York'), {from:'2026-11-01',to:'2026-11-30',tz:'America/New_York',category_id:'c /&'},'heatmap'],
 [() => getHeatmapStats('2026-11-01','2026-11-30',{type_id:'t /&'},'UTC'), {from:'2026-11-01',to:'2026-11-30',tz:'UTC',type_id:'t /&'},'heatmap'],
];
for (const [call, params, endpoint] of calls) {
 globalThis.fetch = async (url, options) => { const parsed = new URL(url,'https://daywheel.test'); assert.equal(parsed.pathname,'/api/v1/timewheel/stats/'+endpoint); assert.deepEqual(Object.fromEntries(parsed.searchParams),params); assert.equal(options.method,'GET'); assert.equal(options.credentials,'include'); return Response.json({month:'2026-11'}); };
 assert.deepEqual(await call(),{month:'2026-11'});
}
const yearNavigationUrl = moduleUrl((await load('../src/components/shared/YearNavigation.tsx')).replace("'react'", JSON.stringify(import.meta.resolve('react'))).replace("'lucide-react'", JSON.stringify(import.meta.resolve('lucide-react'))));
const componentUrl = moduleUrl((await load('../src/components/shared/HeatmapGrid.tsx')).replace("'react'", JSON.stringify(import.meta.resolve('react'))).replace("'./YearNavigation'",JSON.stringify(yearNavigationUrl)).replace("'../../lib/calendar'",JSON.stringify(calendarUrl)).replace("'../../lib/timewheel'",JSON.stringify(timeUrl)));
const {default:HeatmapGrid} = await import(componentUrl);
const rows = [{id:'sleep',name:'睡前阅读',color:'#9CB7A0',days:[{date:'2026-11-01',value:1}]},{id:'water',name:'饮水',color:'#A3B8D1',days:[{date:'2026-11-01',value:4}]}];
const html = renderToStaticMarkup(createElement(HeatmapGrid, {from:'2026-11-01',to:'2026-11-03',today:'2026-11-02',rows,onSelectDate:()=>{},formatValue:value=>`${value} 次`}));
assert.equal((html.match(/class="heatmap-months"/g)||[]).length,1);
assert.equal((html.match(/class="heatmap-row"/g)||[]).length,2);
assert.equal((html.match(/class="heatmap-cell"/g)||[]).length,6);
assert.equal((html.match(/disabled=""/g)||[]).length,2);
assert.match(html,/grid-column:1;grid-row:7/); assert.match(html,/grid-column:2;grid-row:1/);
assert.match(html,/2026-11-01 · 1 次/); assert.match(html,/#9CB7A0 100%/);
console.log('PASS: stats request contracts, Monday grid, leap years, adaptive scales, URL date validation, shared-axis stacked heatmaps, future-day guard and formatted tooltips.');
// The mini wheel must retain local clock positions on 23- and 25-hour days.
const { clockPeriods, clockArcs } = await import(calendarUrl);
const previousTZ = process.env.TZ;
process.env.TZ = 'America/New_York';
const spring = clockPeriods('2026-03-08', 23 * 3600);
assert.deepEqual(spring, [{from:0,to:7200,wallStart:0},{from:7200,to:82800,wallStart:10800}]);
assert.deepEqual(clockArcs(spring,11*3600,12*3600),[{start:43200,end:46800}]);
assert.deepEqual(clockArcs(spring,5400,9000),[{start:5400,end:7200},{start:10800,end:12600}]);
const autumn = clockPeriods('2026-11-01', 25 * 3600);
assert.deepEqual(clockArcs(autumn,13*3600,14*3600),[{start:43200,end:46800}]);
assert.deepEqual(clockArcs(autumn,5400,8100),[{start:5400,end:7200},{start:3600,end:4500}]);
assert.deepEqual(clockArcs(clockPeriods('2026-11-02',86400),0,86400),[{start:0,end:86400}]);
if (previousTZ === undefined) delete process.env.TZ; else process.env.TZ = previousTZ;
const miniUrl = moduleUrl((await load('../src/components/shared/MiniTimeWheel.tsx')).replace("'../../lib/calendar'",JSON.stringify(calendarUrl)));
const {default:MiniTimeWheel} = await import(miniUrl);
const mini = renderToStaticMarkup(MiniTimeWheel({day:{date:'2026-11-28',day_duration_seconds:86400,recorded_seconds:3600,unrecorded_seconds:3600,segments:[{start_offset_seconds:21600,end_offset_seconds:25200,kind:'activity',color:'#9CB7A0'},{start_offset_seconds:25200,end_offset_seconds:28800,kind:'unrecorded',color:'#B6B7BA'}]}}));
assert.equal((mini.match(/<circle/g)||[]).length,3);
assert.match(mini,/rotate\(-90 24 24\)/); assert.match(mini,/stroke="var\(--gray\)"/);
console.log('PASS: mini-wheel wall-clock positioning, DST skipped/repeated hours, segment order and grey unrecorded arcs.');
const { elapsedTime } = await import(calendarUrl);
assert.equal(elapsedTime(1),'1 秒'); assert.equal(elapsedTime(120),'2 分');
assert.equal(elapsedTime(10080),'2 小时 48 分'); assert.equal(hours(1),'1 秒');
// Exercise the actual cell callbacks as well as their rendered disabled state.
const tree = HeatmapGrid({from:'2026-11-01',to:'2026-11-03',today:'2026-11-02',rows,onSelectDate:date=>picked.push(date)});
const picked = [];
const cells = [];
function walk(node) { if (Array.isArray(node)) { node.forEach(walk); return; } if (!node || typeof node !== 'object') return; if (node.props?.className === 'heatmap-cell') cells.push(node); walk(node.props?.children); }
walk(tree);
for (const cell of cells) if (!cell.props.disabled) cell.props.onClick();
assert.deepEqual(picked,['2026-11-01','2026-11-02','2026-11-01','2026-11-02']);
