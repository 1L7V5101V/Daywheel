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
handlers.notificationclick({notification:{data:{target_path:'//evil.test'},close(){}},waitUntil:p=>pending=p});await pending;assert.deepEqual(opened,['https://daywheel.test/timewheel']);
let navigated,focused=false;worker.clients.matchAll=async()=>[{url:'https://daywheel.test/todo',navigate:async url=>{navigated=url;return {focus:async()=>{focused=true;}};}}];
handlers.notificationclick({notification:{data:{target_path:'/journal'},close(){}},waitUntil:p=>pending=p});await pending;assert.equal(navigated,'https://daywheel.test/journal');assert.equal(focused,true);
assert.match(await read('../vite.config.ts'),/ws:\s*true/);
console.log('Realtime and Push contracts passed');
