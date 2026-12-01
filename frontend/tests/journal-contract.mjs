import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
const read = path => readFile(new URL(path, import.meta.url), 'utf8');
const moduleUrl = source => 'data:text/javascript;base64,' + Buffer.from(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText).toString('base64');
const clientUrl = moduleUrl((await read('../src/api/client.ts')).replace("'@tanstack/react-query'", JSON.stringify(import.meta.resolve('@tanstack/react-query'))));
const { journalApi } = await import(moduleUrl((await read('../src/api/journal.ts')).replace("'./client'", JSON.stringify(clientUrl))));
const calendarUrl = moduleUrl(await read('../src/lib/calendar.ts'));
const { heatLevel, selectedDate, weekGrid } = await import(calendarUrl);
const { applyJournalEntry, journalWeek, canRecord, countColor, percent, commonOccurrence, toggleJournalItem, journalHref } = await import(moduleUrl((await read('../src/lib/journal.ts')).replace("'./calendar'", JSON.stringify(calendarUrl)).replace("'./palette'", JSON.stringify(moduleUrl(await read('../src/lib/palette.ts'))))));
const item = { id:'a /&', user_id:'u', name:'饮水', normalized_name:'饮水', icon:'💧', color:'#9CB7A0', display_order:0, archived_at:null, created_at:'2026-11-28T00:00:00Z', updated_at:'2026-11-28T00:00:00Z', version:1, has_entries:false };
const entry = { id:'e', user_id:'u', item_id:item.id, entry_date:'2026-11-28', count:99, created_at:item.created_at, updated_at:item.updated_at, version:2 };
const range = { from_date:'2026-11-23', to_date:'2026-11-29', server_today:'2026-11-28', primary_timezone:'Asia/Hong_Kong', entries:[entry], recorded_dates:['2026-11-28'] };
const summary = { elapsed_days:27, items:[{ item_id:item.id, name:item.name, icon:item.icon, color:item.color, archived:false, recorded_days:18, ratio:18/27, longest_streak:4 }], co_occurrence:{ days:9, ratio:9/27 } };
const stats = { month:'2026-11', year:'2026', server_today:range.server_today, primary_timezone:range.primary_timezone, items:[{id:item.id,name:item.name,icon:item.icon,color:item.color,archived:false}], month_days:[{date:'2026-11-28',counts:{[item.id]:99}}],month_max_counts:{[item.id]:99},year_series:[{item_id:item.id,name:item.name,icon:item.icon,color:item.color,archived:false,max_count:99,days:[{date:'2026-11-28',count:99}]}],month_summary:summary,year_summary:summary };
const input = { name:item.name, icon:item.icon, color:item.color };
const cases = [
 [()=>journalApi.items(true),'/journal/items?include_archived=true','GET',undefined,[item]],
 [()=>journalApi.create(input),'/journal/items','POST',input,item],
 [()=>journalApi.patch(item.id,{name:'新名称'}),'/journal/items/a%20%2F%26','PATCH',{name:'新名称'},item],
 [()=>journalApi.order([item.id,'b']),'/journal/items/display-order','PUT',{items:[{id:item.id,display_order:0},{id:'b',display_order:1}]},[item]],
 [()=>journalApi.archive(item.id),'/journal/items/a%20%2F%26/archive','POST',undefined,{...item,archived_at:item.created_at}],
 [()=>journalApi.restore(item.id),'/journal/items/a%20%2F%26/restore','POST',undefined,item],
 [()=>journalApi.delete(item.id),'/journal/items/a%20%2F%26','DELETE',undefined,undefined],
 [()=>journalApi.entries(range.from_date,range.to_date),'/journal/entries?from_date=2026-11-23&to_date=2026-11-29','GET',undefined,range],
 [()=>journalApi.increment(item.id,entry.entry_date),'/journal/entries/increment','POST',{item_id:item.id,entry_date:entry.entry_date},entry],
 [()=>journalApi.clear(item.id,entry.entry_date),'/journal/entries?'+new URLSearchParams({item_id:item.id,entry_date:entry.entry_date}),'DELETE',undefined,{item_id:item.id,entry_date:entry.entry_date,count:0}],
 [()=>journalApi.stats('2026-11','2026',[item.id,'b']),'/journal/stats?'+new URLSearchParams([['month','2026-11'],['year','2026'],['item_ids',item.id],['item_ids','b']]),'GET',undefined,stats],
];
for (const [call,path,method,body,result] of cases) {
 globalThis.fetch = async (url, options) => {
  assert.equal(url,'/api/v1'+path); assert.equal(options.method,method); assert.equal(options.credentials,'include'); assert.equal(options.cache,'no-store'); assert.equal(options.body,body === undefined ? undefined : JSON.stringify(body));
  return result === undefined ? new Response(null,{status:204}) : Response.json(result);
 };
 assert.deepEqual(await call(),result);
}
// Empty ranges defer calendar defaults to the authoritative server, rather than device timezone.
globalThis.fetch = async url => { const params=new URL(url,'https://test.local').searchParams; assert.equal(params.has('month'),false); assert.equal(params.has('year'),false); assert.deepEqual(params.getAll('item_ids'),[]); return Response.json(stats); };
await journalApi.stats('','',[]);
assert.deepEqual(journalWeek('2026-11-29'),['2026-11-23','2026-11-24','2026-11-25','2026-11-26','2026-11-27','2026-11-28','2026-11-29']);
assert.equal(journalWeek('2026-11-23')[0],'2026-11-23');
assert.equal(journalWeek('2027-01-01')[0],'2026-12-28');
assert.equal(weekGrid('2026-11-01','2026-11-30')[0][6],'2026-11-01');
assert.equal(canRecord('2026-11-29',range.server_today),false);
assert.equal(canRecord('2026-11-28',range.server_today),true);
assert.equal(canRecord('2026-11-27',range.server_today),true);
assert.equal(canRecord('2026-11-28'),false);
assert.equal(canRecord('2026-02-30',range.server_today),false);
assert.equal(selectedDate('?date=2026-11-01','2026-11-28'),'2026-11-01');
assert.equal(selectedDate('?date=2026-02-30','2026-11-28'),'2026-11-28');
assert.equal(journalHref('2026-11-01'),'/journal?date=2026-11-01');
for (const max of [0,1]) { assert.equal(heatLevel(0,max),0); assert.equal(heatLevel(1,max),4); assert.equal(countColor(1,max,item.color),`color-mix(in srgb, ${item.color} 100%, var(--surface))`); }
assert.equal(heatLevel(1,4),1);assert.equal(heatLevel(4,4),4);assert.equal(heatLevel(2,4),2);
assert.equal(percent(18/27),'66.7%');assert.equal(percent(0),'0.0%');
assert.equal(commonOccurrence(summary,1),null);
assert.equal(commonOccurrence({...summary,co_occurrence:null},2),null);
assert.deepEqual(commonOccurrence(summary,2),{label:'共同发生天数',days:9,percentage:'33.3%'});
const five=['a','b','c','d','e']; assert.equal(toggleJournalItem(five,'f'),five);assert.deepEqual(toggleJournalItem(five,'a'),['b','c','d','e']);assert.deepEqual(toggleJournalItem(['a'],'b'),['a','b']);assert.deepEqual(toggleJournalItem(['a'],'a'),[]);
for (const call of [()=>journalApi.increment('a','2026-11-28'),()=>journalApi.clear('a','2026-11-28'),()=>journalApi.order(['a'])]) {
 globalThis.fetch=async()=>Response.json({detail:{code:'FUTURE_DATE_NOT_ALLOWED',message:'不能记录未来日期'}},{status:400});
 await assert.rejects(call(),/未保存/);
 globalThis.fetch=async()=>{throw new Error('offline');}; await assert.rejects(call(),/未保存/);
}
const page=await read('../src/features/journal/JournalPage.tsx');const statsPage=await read('../src/features/journal/JournalStatsPage.tsx');
assert.ok(page.includes('<JournalHeader/>') && statsPage.includes('<JournalHeader/>'));
assert.ok(statsPage.includes('<HeatmapGrid') && statsPage.includes('rows={data.year_series.map'));
assert.ok(page.includes('count >= 99') && page.includes('e.stopPropagation()') && page.includes('!item.has_entries'));
console.log('Journal: all 11 endpoint contracts, calendar, future guard, adaptive colors, selections and common-occurrence checks passed');
const otherEntry={...entry,id:'other',item_id:'b',count:1};
assert.equal(applyJournalEntry(range,{...entry,count:2}).entries[0].count,2);
assert.deepEqual(applyJournalEntry(range,{item_id:entry.item_id,entry_date:entry.entry_date,count:0}).recorded_dates,[]);
assert.deepEqual(applyJournalEntry({...range,entries:[entry,otherEntry]},{item_id:entry.item_id,entry_date:entry.entry_date,count:0}).recorded_dates,['2026-11-28']);
assert.equal(applyJournalEntry({...range,entries:[otherEntry]},{...entry,count:1}).entries.length,2);
