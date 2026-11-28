import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
const read = path => readFile(new URL(path, import.meta.url), 'utf8');
const moduleUrl = source => 'data:text/javascript;base64,' + Buffer.from(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText).toString('base64');
const clientUrl = moduleUrl((await read('../src/api/client.ts')).replace("'@tanstack/react-query'", JSON.stringify(import.meta.resolve('@tanstack/react-query'))));
const { ApiError } = await import(clientUrl);
const { todosApi } = await import(moduleUrl((await read('../src/api/todos.ts')).replace("'./client'", JSON.stringify(clientUrl))));
const { normalizeTitle, matchesTodo, hasDuplicate, formatTodoDate, sortTodos, pushUndo, activeUndo, latestUndo, todoFailure } = await import(moduleUrl(await read('../src/lib/todo.ts')));
const todo = (id, overrides = {}) => ({ id, user_id:'u', title:'Read PDF', normalized_title:'read pdf', created_at:'2026-11-27T00:00:00Z', completed_at:null, incomplete_since:'2026-11-27T00:00:00Z', updated_at:'2026-11-27T00:00:00Z', deleted_at:null, version:1, ...overrides });
const item = todo('a /&');
const listing = { incomplete:[item], completed:[], completed_total:0, has_more_completed:false };
const cases = [
 [() => todosApi.list(), '/todos?q=&completed_limit=50&completed_offset=0', 'GET', undefined, listing],
 [() => todosApi.list(' A &中 ',50,50), '/todos?' + new URLSearchParams({q:' A &中 ',completed_limit:'50',completed_offset:'50'}), 'GET', undefined, listing],
 [() => todosApi.create('Read PDF'), '/todos', 'POST', {title:'Read PDF'}, item],
 [() => todosApi.rename(item.id,'new'), '/todos/a%20%2F%26', 'PATCH', {title:'new'}, item],
 [() => todosApi.complete(item.id), '/todos/a%20%2F%26/complete', 'POST', undefined, item],
 [() => todosApi.uncomplete(item.id), '/todos/a%20%2F%26/uncomplete', 'POST', undefined, item],
 [() => todosApi.delete(item.id), '/todos/a%20%2F%26', 'DELETE', undefined, undefined],
 [() => todosApi.restore(item.id), '/todos/a%20%2F%26/restore', 'POST', undefined, item],
];
for (const [call,path,method,body,result] of cases) {
 globalThis.fetch = async (url, options) => {
  assert.equal(url,'/api/v1'+path); assert.equal(options.method,method); assert.equal(options.credentials,'include'); assert.equal(options.cache,'no-store');
  assert.equal(options.body,body === undefined ? undefined : JSON.stringify(body));
  return result === undefined ? new Response(null,{status:204}) : Response.json(result);
 };
 assert.deepEqual(await call(),result);
}
assert.equal(normalizeTitle(' Read PDF '),'read pdf');
assert.equal(hasDuplicate([item],' read pdf '),true);
assert.equal(hasDuplicate([todo('b',{completed_at:'2026-11-28T00:00:00Z'})],'Read PDF'),false);
assert.equal(hasDuplicate([todo('b',{deleted_at:'2026-11-28T00:00:00Z'})],'Read PDF'),false);
assert.equal(hasDuplicate([item],'Read  PDF'),false);
assert.equal(matchesTodo(item,' PDF '),true); assert.equal(matchesTodo(item,'Rd PDF'),false);
assert.equal(matchesTodo(todo('c',{title:' 买牛奶 '}),'牛奶'),true);
assert.equal(matchesTodo(todo('c',{title:'买牛奶'}),'买奶'),false);
assert.equal(matchesTodo(todo('c',{completed_at:'2026-11-28T00:00:00Z'}),'pdf'),false);
assert.equal(formatTodoDate(new Date(2026,10,27).toISOString(),new Date(2026,11,1)),'11/27');
assert.equal(formatTodoDate(new Date(2025,0,2).toISOString(),new Date(2026,11,1)),'2025/01/02');
// Use local date constructors to verify device-zone year boundaries, independently of the host TZ.
assert.equal(formatTodoDate(new Date(2027,0,1,0,1).toISOString(),new Date(2026,11,31,23,59)),'2027/01/01');
const a = todo('a'), b = todo('b',{incomplete_since:'2026-11-28T00:00:00Z'}), c = todo('c',{completed_at:'2026-11-28T00:00:00Z'});
assert.deepEqual(sortTodos([c,a,b]).map(t=>t.id),['b','a','c']);
let stack = pushUndo([], a,1000); stack = pushUndo(stack,b,4000);
assert.deepEqual(stack.map(entry=>entry.expiresAt),[9000,12000]);
assert.equal(latestUndo(stack,5000).todo.id,'b');
stack = stack.filter(entry=>entry.todo.id !== 'b');
assert.equal(latestUndo(stack,8000).todo.id,'a'); assert.equal(latestUndo(stack,9000),undefined);
stack = pushUndo(pushUndo([],a,1000),b,4000);
assert.deepEqual(activeUndo(stack,9000).map(entry=>entry.todo.id),['b']);
assert.equal(latestUndo(stack,12000),undefined);
// Restoring the original server timestamps restores its position without resetting its age.
assert.deepEqual(sortTodos([b,c,a]).map(t=>t.id),['b','a','c']);
for (const operation of ['create','rename','toggle','restore']) {
 globalThis.fetch = async () => Response.json({detail:{code:'TODO_DUPLICATE_TITLE',message:'duplicate'}},{status:409});
 const call = operation === 'create' ? () => todosApi.create('x') : operation === 'rename' ? () => todosApi.rename('a','x') : operation === 'toggle' ? () => todosApi.uncomplete('a') : () => todosApi.restore('a');
 await assert.rejects(call(),error => { assert.ok(error instanceof ApiError); const feedback=todoFailure(error,operation); assert.equal(feedback.remove,false); assert.equal(feedback.message,operation==='rename' ? '已有同名待办' : operation==='create' ? '未保存：已有同名的未完成待办' : '已有同名的未完成待办'); return true; });
}
for (const [operation,call] of [['toggle',()=>todosApi.complete('a')],['toggle',()=>todosApi.uncomplete('a')],['rename',()=>todosApi.rename('a','x')]]) {
 globalThis.fetch = async () => Response.json({detail:{code:'TODO_DELETED',message:'deleted'}},{status:410});
 await assert.rejects(call(),error => { assert.deepEqual(todoFailure(error,operation),{remove:true,message:'该待办已删除'}); return true; });
}
globalThis.fetch = async () => { throw new Error('offline'); };
await assert.rejects(todosApi.create('x'),error => { assert.match(todoFailure(error,'create').message,/未保存/); return true; });
assert.equal(todoFailure(new ApiError(409,'other',{code:'OTHER'}),'rename').remove,false);
console.log('Todo contracts passed: 7 endpoints, search, dates, sorting, independent undo deadlines, 409/410 and network failure.');
