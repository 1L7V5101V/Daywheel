import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
function moduleUrl(source){return 'data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString('base64');}
const load=async path=>readFile(new URL(path,import.meta.url),'utf8');
const timeUrl=moduleUrl(await load('../src/lib/timewheel.ts'));
const {toWholeSecondIso,dayRange,localDate}=await import(timeUrl);
assert.equal(toWholeSecondIso(new Date('2026-11-28T06:00:00.999Z')),'2026-11-28T06:00:00Z');
assert.equal(toWholeSecondIso(Date.parse('2026-11-28T06:00:00.123Z')),'2026-11-28T06:00:00Z');
assert.equal(toWholeSecondIso('2026-11-28T14:00:00.321+08:00'),'2026-11-28T06:00:00Z');
assert.equal(toWholeSecondIso(-1),'1969-12-31T23:59:59Z');
assert.throws(()=>toWholeSecondIso(NaN),RangeError);
const clientUrl=moduleUrl((await load('../src/api/client.ts')).replace("'@tanstack/react-query'",JSON.stringify(import.meta.resolve('@tanstack/react-query'))));
const {ApiError,http}=await import(clientUrl);
const apiUrl=moduleUrl((await load('../src/api/timewheel.ts')).replace("'./client'",JSON.stringify(clientUrl)).replace("'../lib/timewheel'",JSON.stringify(timeUrl)));
const {timewheelApi:api}=await import(apiUrl);
const input='2026-11-28T06:00:00.987Z', iso='2026-11-28T06:00:00Z';
const selection={activity_type_id:'t',is_unrecorded:false,note:'备注'};
const cases=[
 ['categories',[true],'/categories?include_archived=true','GET'],
 ['categories',[],'/categories?include_archived=false','GET'],
 ['createCategory',[{name:'工作',color:'#A3B8D1'}],'/categories','POST',{name:'工作',color:'#A3B8D1'}],
 ['patchCategory',['a/b',{name:'学习'}],'/categories/a%2Fb','PATCH',{name:'学习'}],
 ['archiveCategory',['a'],'/categories/a/archive','POST'],['restoreCategory',['a'],'/categories/a/restore','POST'],
 ['createType',[{name:'科研',category_id:'c'}],'/types','POST',{name:'科研',category_id:'c'}],
 ['patchType',['t',{category_id:'d'}],'/types/t','PATCH',{category_id:'d'}],
 ['archiveType',['t'],'/types/t/archive','POST'],['restoreType',['t'],'/types/t/restore','POST'],
 ['displayOrder',[[{id:'t',display_order:2}]],'/types/display-order','PUT',{items:[{id:'t',display_order:2}]}],
 ['records',[new Date(input),Date.parse(input)],'/records?'+new URLSearchParams({from:iso,to:iso}),'GET'],
 ['createRecord',[{...selection,start_at:input,end_at:input}],'/records','POST',{...selection,start_at:iso,end_at:iso}],
 ['quick',['t'],'/records/quick','POST',{activity_type_id:'t'}],
 ['backfill',[{...selection,end_at:input}],'/records/backfill','POST',{...selection,end_at:iso}],
 ['markUnrecorded',[],'/records/mark-unrecorded','POST'],
 ['patchRecord',['a/b',{start_at:input,end_at:input,note:'test'}],'/records/a%2Fb','PATCH',{start_at:iso,end_at:iso,note:'test'}],
 ['adjustBoundary',[{left_record_id:'l',right_record_id:'r',new_boundary_at:input,confirm_delete_record_id:'r'}],'/records/adjust-boundary','POST',{left_record_id:'l',right_record_id:'r',new_boundary_at:iso,confirm_delete_record_id:'r'}],
 ['deleteRecord',['r'],'/records/r','DELETE'],
];
for(const [name,args,path,method,body] of cases){globalThis.fetch=async(url,options)=>{assert.equal(url,'/api/v1/timewheel'+path);assert.equal(options.method,method);assert.equal(options.credentials,'include');assert.deepEqual(options.body?JSON.parse(options.body):undefined,body);return new Response(null,{status:204});};await api[name](...args);}
for(const [code,pattern,extra] of [['FIRST_RECORD_NOT_STARTED',/先单击一个活动开始记录/,{}],['PLACEHOLDER_ACTIVE',/后可继续记录/,{available_at:iso}],['RECORD_OVERLAP',/重叠/,{}],['SQUEEZE_DELETE_CONFIRM_REQUIRED',/确认/,{target_record_id:'r'}]]){globalThis.fetch=async()=>new Response(JSON.stringify({detail:{code,...extra}}),{status:409});await assert.rejects(http('/timewheel/records/quick','POST',{}),e=>e instanceof ApiError&&e.detail.code===code&&pattern.test(e.message)&&e.message.startsWith('未保存'));}
globalThis.fetch=async()=>{throw new TypeError('offline');};await assert.rejects(api.quick('t'),/未保存/);
const geometryUrl=moduleUrl((await load('../src/components/shared/timewheelGeometry.ts')).replace("'../../lib/timewheel'",JSON.stringify(timeUrl)));
const {splitDay}=await import(geometryUrl);
const day='2026-11-28';const [start,end]=dayRange(day);const H=3600000;
const row=(id,from,to,extra={})=>({id,start_at:toWholeSecondIso(from),end_at:toWholeSecondIso(to),activity_type_id:'t',is_unrecorded:false,is_placeholder:false,deleted_at:null,note:'',...extra});
const cross=row('cross',start-H,start+H);const late=row('late',start+3*H,end+H);
let segments=splitDay([late,cross],day,toWholeSecondIso(start-H),end+2*H);
assert.deepEqual(segments.map(s=>[s.start,s.end,s.record?.id]),[[start,start+H,'cross'],[start+H,start+3*H,undefined],[start+3*H,end,'late']]);
assert.equal(cross.start_at,toWholeSecondIso(start-H));
segments=splitDay([row('placeholder',start+H,start+2*H,{is_placeholder:true})],day,toWholeSecondIso(start+H),start+1.5*H);
assert.equal(segments.length,1);assert.equal(segments[0].end,start+1.5*H);
assert.deepEqual(splitDay([],day,null,start+H),[]);
assert.deepEqual(splitDay([],day,toWholeSecondIso(start+2*H),start+H),[]);
assert.deepEqual(splitDay([],day,toWholeSecondIso(start+H),start+2*H),[{start:start+H,end:start+2*H}]);
segments=splitDay([row('gray',start+H,start+2*H,{is_unrecorded:true})],day,toWholeSecondIso(start+H),start+3*H);
assert.equal(segments[0].record.is_unrecorded,true);assert.equal(segments[1].record,undefined);
assert.deepEqual(splitDay([row('gone',start,start+H,{deleted_at:iso})],day,null,end),[]);
const prior=localDate(new Date(start-1));assert.equal(splitDay([cross],prior,toWholeSecondIso(start-H),end)[0].end,start);
process.env.TZ='America/New_York';
assert.equal((dayRange('2026-03-08')[1]-dayRange('2026-03-08')[0])/H,23);
assert.equal((dayRange('2026-11-01')[1]-dayRange('2026-11-01')[0])/H,25);
console.log(`PASS: ${cases.length} timewheel endpoint contracts, whole-second UTC, structured conflicts, offline writes, cross-day clipping, anchors, gaps, placeholders and DST days.`);
