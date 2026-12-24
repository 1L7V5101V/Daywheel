import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
const read = path => readFile(new URL(path, import.meta.url),'utf8');
const moduleUrl = source => 'data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString('base64');
const realtime = await import(moduleUrl(await read('../src/api/realtime.ts')));
assert.equal(realtime.websocketUrl({protocol:'https:',host:'daywheel.test:8443'}),'wss://daywheel.test:8443/api/v1/ws');
assert.equal(realtime.websocketUrl({protocol:'http:',host:'localhost:5173'}),'ws://localhost:5173/api/v1/ws');
assert.deepEqual([0,1,2,3,4,5,99].map(realtime.reconnectDelay),[1000,2000,4000,8000,16000,30000,30000]);
const invalidations=[], notices=[];
const cache={invalidateQueries:filters=>invalidations.push(filters)};
for(const [module,key] of Object.entries({timewheel:'timewheel',todo:'todos',journal:'journal',calendar:'calendar',settings:'settings'})) {
 realtime.handleRealtimeMessage(JSON.stringify({type:'sync.changed',module}),cache,r=>notices.push(r));
 assert.deepEqual(invalidations.at(-1),{queryKey:[key]});
}
for(const raw of ['{','null','{}','{"type":"sync.changed","module":"__proto__"}']) realtime.handleRealtimeMessage(raw,cache,r=>notices.push(r));
assert.equal(invalidations.length,5);
const reminder={type:'notification.reminder',reminder_type:'journal_daily',title:'日志提醒',body:'记一下今天',target_path:'/journal',timestamp:'2026-11-28T12:00:00Z'};
realtime.handleRealtimeMessage(JSON.stringify(reminder),cache,r=>notices.push(r));
assert.deepEqual(notices,[reminder]);
const calendarReminder={...reminder,reminder_type:'calendar_event',title:'日程提醒',reminder_id:'r1',event_id:'e1',occurrence_date:'2026-11-29',snooze_options:[5,10,15,30],target_path:'/calendar?view=week&date=2026-11-29'};
realtime.handleRealtimeMessage(JSON.stringify(calendarReminder),cache,r=>notices.push(r));
assert.deepEqual(notices.at(-1),calendarReminder);
assert.equal(realtime.reminderPath(calendarReminder.target_path),calendarReminder.target_path);
for(const [snooze_options,expected] of [
 [[5,'10',0,-1,1.5,null,{},true,10,5,30],[5,10,30]],
 [[0,-5,'5',2.5,null],undefined], [[],undefined], ['5,10',undefined], [null,undefined], [{minutes:5},undefined],
]) {
 realtime.handleRealtimeMessage(JSON.stringify({...calendarReminder,snooze_options}),cache,r=>notices.push(r));
 const {snooze_options:ignored,...rest}=calendarReminder;
 assert.deepEqual(notices.at(-1),expected?{...rest,snooze_options:expected}:rest);
}
realtime.handleRealtimeMessage(JSON.stringify({...calendarReminder,reminder_id:7,event_id:null,occurrence_date:[]}),cache,r=>notices.push(r));
for(const key of ['reminder_id','event_id','occurrence_date']) assert.equal(Object.hasOwn(notices.at(-1),key),false);
const noticeCount=notices.length;
for(const key of ['reminder_type','title','body','target_path','timestamp']) {
 realtime.handleRealtimeMessage(JSON.stringify({...calendarReminder,[key]:null}),cache,r=>notices.push(r));
 const invalid={...calendarReminder};delete invalid[key];
 realtime.handleRealtimeMessage(JSON.stringify(invalid),cache,r=>notices.push(r));
}
assert.equal(notices.length,noticeCount);
assert.equal(realtime.handleRealtimeMessage('{"type":"pong"}',cache,()=>{}),true);
for(const path of ['//evil.test','/\\evil.test','https://evil.test']) assert.equal(realtime.reminderPath(path),'/timewheel');
// Deterministic socket/timer lifecycle, including reconnect refresh and logout cleanup.
const timers=new Map(),intervals=new Map();let timerId=0,unauthorized=0;
const originals={setTimeout,clearTimeout,setInterval,clearInterval};
globalThis.setTimeout=(fn,delay)=>{const id=++timerId;timers.set(id,{fn,delay});return id;};
globalThis.clearTimeout=id=>timers.delete(id);
globalThis.setInterval=(fn,delay)=>{const id=++timerId;intervals.set(id,{fn,delay});return id;};
globalThis.clearInterval=id=>intervals.delete(id);
const sockets=[];
globalThis.window={location:{protocol:'https:',host:'daywheel.test'}};
globalThis.WebSocket=class {constructor(url){this.url=url;this.sent=[];sockets.push(this);}send(data){this.sent.push(JSON.parse(data));}close(){this.closed=true;this.onclose?.({code:1000});}};
const stop=realtime.connectRealtime(cache,r=>notices.push(r),()=>unauthorized++);
let socket=sockets.at(-1);socket.onopen();
assert.equal(intervals.values().next().value.delay,30000);
intervals.values().next().value.fn();assert.deepEqual(socket.sent,[{type:'ping'}]);
socket.onmessage({data:'{"type":"pong"}'});intervals.values().next().value.fn();assert.equal(socket.closed,undefined);
socket.close();assert.equal(intervals.size,0);assert.equal(timers.values().next().value.delay,1000);
let retry=timers.values().next().value;timers.clear();retry.fn();socket=sockets.at(-1);socket.onclose({code:1006});assert.equal(timers.values().next().value.delay,2000);
retry=timers.values().next().value;timers.clear();retry.fn();socket=sockets.at(-1);socket.onopen();
assert.deepEqual(invalidations.slice(-5).map(x=>x.queryKey[0]),['timewheel','todos','journal','calendar','settings']);
assert.ok(invalidations.slice(-5).every(x=>x.refetchType==='active'));
socket.onclose({code:4401});assert.equal(unauthorized,1);assert.equal(timers.size,0);stop();assert.equal(intervals.size,0);
const cleanup=realtime.connectRealtime(cache,()=>{},()=>{});socket=sockets.at(-1);socket.onopen();socket.close();assert.equal(timers.size,1);cleanup();assert.equal(timers.size,0);assert.equal(socket.onclose,null);
Object.assign(globalThis,originals);
const clientUrl=moduleUrl((await read('../src/api/client.ts')).replace("'@tanstack/react-query'",JSON.stringify(import.meta.resolve('@tanstack/react-query'))));
const push=await import(moduleUrl((await read('../src/api/push.ts')).replace("'./client'",JSON.stringify(clientUrl))));
assert.deepEqual([...push.vapidKeyBytes('-_8')],[251,255]);assert.deepEqual([...push.vapidKeyBytes('AQIDBA==')],[1,2,3,4]);
const body={endpoint:'https://push.test/a?b=1&c=2',p256dh:'public',auth:'secret'};
for(const [call,path,method,payload,result] of [
 [()=>push.pushApi.publicKey(),'/push/vapid-public-key','GET',undefined,{configured:false,public_key:null}],
 [()=>push.pushApi.subscribe(body),'/push/subscriptions','POST',body,{endpoint:body.endpoint}],
 [()=>push.pushApi.unsubscribe(body.endpoint),'/push/subscriptions?endpoint='+encodeURIComponent(body.endpoint),'DELETE',undefined,undefined],
]) {
 globalThis.fetch=async(url,options)=>{assert.equal(url,'/api/v1'+path);assert.equal(options.method,method);assert.equal(options.credentials,'include');assert.equal(options.body,payload?JSON.stringify(payload):undefined);return result?Response.json(result):new Response(null,{status:204});};
 assert.deepEqual(await call(),result);
}
assert.equal(push.pushSupported(),false);assert.equal(await push.enablePush(),null);
// Execute worker handlers to verify payload and click routing.
const handlers={};const shown=[];const opened=[];
const worker={location:{origin:'https://daywheel.test'},addEventListener:(name,fn)=>handlers[name]=fn,registration:{showNotification:async(...args)=>shown.push(args)},clients:{matchAll:async()=>[],openWindow:async url=>opened.push(url)}};
vm.runInNewContext(await read('../public/sw.js'),{self:worker,URL});
let pending;handlers.push({data:{json:()=>reminder},waitUntil:p=>pending=p});await pending;
assert.equal(shown[0][0],reminder.title);assert.equal(shown[0][1].data.target_path,'/journal');
assert.equal(shown[0][1].tag,undefined);
handlers.push({data:{json:()=>calendarReminder},waitUntil:p=>pending=p});await pending;
assert.equal(shown.at(-1)[1].tag,calendarReminder.reminder_id);
assert.equal(shown.at(-1)[1].data.target_path,calendarReminder.target_path);
for(const reminder_id of ['',42,null]) {
 handlers.push({data:{json:()=>({...calendarReminder,reminder_id})},waitUntil:p=>pending=p});await pending;
 assert.equal(shown.at(-1)[1].tag,undefined);
}
handlers.notificationclick({notification:{data:{target_path:'//evil.test'},close(){}},waitUntil:p=>pending=p});await pending;assert.deepEqual(opened,['https://daywheel.test/timewheel']);
let navigated,focused=false;worker.clients.matchAll=async()=>[{url:'https://daywheel.test/todo',navigate:async url=>{navigated=url;return {focus:async()=>{focused=true;}};}}];
handlers.notificationclick({notification:{data:{target_path:'/journal'},close(){}},waitUntil:p=>pending=p});await pending;assert.equal(navigated,'https://daywheel.test/journal');assert.equal(focused,true);
focused=false;
handlers.notificationclick({notification:{data:{target_path:calendarReminder.target_path},close(){}},waitUntil:p=>pending=p});await pending;
assert.equal(navigated,'https://daywheel.test/calendar?view=week&date=2026-11-29');assert.equal(focused,true);
worker.clients.matchAll=async()=>[];
handlers.notificationclick({notification:{data:{target_path:calendarReminder.target_path},close(){}},waitUntil:p=>pending=p});await pending;
assert.equal(opened.at(-1),'https://daywheel.test/calendar?view=week&date=2026-11-29');
for(const target_path of ['/\\evil.test','https://evil.test','//evil.test']) {
 handlers.notificationclick({notification:{data:{target_path},close(){}},waitUntil:p=>pending=p});await pending;
 assert.equal(opened.at(-1),'https://daywheel.test/timewheel');
}
assert.match(await read('../vite.config.ts'),/ws:\s*true/);
// Exercise the shipped notice handlers with isolated hook state for each notice.
const timeUrl=moduleUrl(await read('../src/lib/timewheel.ts'));
const {calendarFailure}=await import(moduleUrl((await read('../src/api/calendar.ts')).replace("'./client'",JSON.stringify(clientUrl)).replace("'../lib/timewheel'",JSON.stringify(timeUrl))));
const {ApiError}=await import(clientUrl);
let hookState,hookIndex,deliver,resolveSnooze,rejectSnooze;
const snoozes=[],uiInvalidations=[];
const hooks={
 useState(initial){const state=hookState,index=hookIndex++;if(!Object.hasOwn(state,index))state[index]=initial;return [state[index],value=>{state[index]=typeof value==='function'?value(state[index]):value;}];},
 useRef(initial){const state=hookState,index=hookIndex++;if(!Object.hasOwn(state,index))state[index]={current:initial};return state[index];},
 useEffect(effect){const index=hookIndex++;if(!Object.hasOwn(hookState,index)){hookState[index]=true;effect();}},
};
const jsx=(type,props)=>({type,props});
const dependencies={
 react:hooks,'react/jsx-runtime':{jsx,jsxs:jsx},'react-router-dom':{Link:'a'},'lucide-react':{X:'svg'},
 '../shared/GlassSurface':{default:()=>null},
 '../shared/glassEffects':{triggerGather:()=>()=>{}},
 '../../api/realtime':{...realtime,connectRealtime:(_cache,onReminder)=>{deliver=onReminder;return ()=>{};}},
 '../../api/client':{queryClient:{invalidateQueries:filters=>uiInvalidations.push(filters)}},
 '../../api/calendar':{calendarFailure,calendarApi:{snoozeReminder:(id,body)=>{snoozes.push({id,body});return new Promise((resolve,reject)=>{resolveSnooze=resolve;rejectSnooze=reject;});}}},
};
const componentModule={exports:{}};
vm.runInNewContext(ts.transpileModule(await read('../src/components/layout/RealtimeReminders.tsx'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,{
 exports:componentModule.exports,require:name=>{assert.ok(Object.hasOwn(dependencies,name),name);return dependencies[name];},
});
const render=(component,props,state)=>{hookState=state;hookIndex=0;return component(props);};
const nodes=tree=>!tree||typeof tree!=='object'?[]:Array.isArray(tree)?tree.flatMap(nodes):[tree,...nodes(tree.props?.children)];
const snoozeButtons=tree=>nodes(tree).filter(node=>node.type==='button'&&node.props['aria-label']?.startsWith('稍后 '));
const stackState=[];
const stack=()=>render(componentModule.exports.default,{},stackState);
stack();deliver(calendarReminder);deliver({...calendarReminder,reminder_id:'r2',snooze_options:[]});deliver(reminder);
let [first,second,journal]=stack().props.children;
const firstState=[],secondState=[];
const notice=()=>render(first.type,first.props,firstState);
const otherNotice=()=>render(second.type,second.props,secondState);
assert.deepEqual(snoozeButtons(notice()).map(node=>node.props['aria-label']),[5,10,15,30].map(minutes=>`稍后 ${minutes} 分钟提醒`));
assert.deepEqual(snoozeButtons(otherNotice()).map(node=>node.props['aria-label']),[5,10,30].map(minutes=>`稍后 ${minutes} 分钟提醒`));
assert.equal(snoozeButtons(render(journal.type,journal.props,[])).length,0);
assert.equal(snoozeButtons(render(first.type,{...first.props,reminder:{...calendarReminder,reminder_id:undefined}},[])).length,0);
snoozeButtons(notice())[1].props.onClick();
assert.equal(snoozes.at(-1).id,'r1');assert.equal(snoozes.at(-1).body.minutes,10);
assert.ok(snoozeButtons(notice()).every(node=>node.props.disabled));
assert.ok(snoozeButtons(otherNotice()).every(node=>!node.props.disabled));
snoozeButtons(notice())[0].props.onClick();assert.equal(snoozes.length,1);
for(const error of [new ApiError(409,'internal',{code:'REMINDER_NOT_SNOOZABLE'}),new Error('offline')]) {
 rejectSnooze(error);await new Promise(setImmediate);
 assert.equal(stack().props.children.length,3);
 assert.equal(nodes(notice()).find(node=>node.props.role==='alert').props.children,calendarFailure(error));
 assert.ok(snoozeButtons(notice()).every(node=>!node.props.disabled));assert.equal(uiInvalidations.length,0);
 snoozeButtons(notice())[0].props.onClick();
 assert.equal(nodes(notice()).some(node=>node.props.role==='alert'),false);
}
resolveSnooze({id:'snoozed'});await new Promise(setImmediate);
assert.equal(stack().props.children.length,2);
assert.equal(uiInvalidations.length,1);assert.equal(uiInvalidations[0].queryKey[0],'calendar');
const close=nodes(otherNotice()).find(node=>node.type==='button'&&node.props['aria-label']?.startsWith('关闭'));
close.props.onClick();assert.equal(stack().props.children.length,1);
console.log('Realtime and Push contracts passed');
