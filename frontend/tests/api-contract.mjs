import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
function moduleUrl(source) { return 'data:text/javascript;base64,' + Buffer.from(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText).toString('base64'); }
const clientSource = (await readFile(new URL('../src/api/client.ts', import.meta.url), 'utf8')).replace("'@tanstack/react-query'", JSON.stringify(import.meta.resolve('@tanstack/react-query')));
const clientUrl = moduleUrl(clientSource);
const { http } = await import(clientUrl);
const apiSource = (await readFile(new URL('../src/api/index.ts', import.meta.url), 'utf8')).replace("'./client'", JSON.stringify(clientUrl));
const { api } = await import(moduleUrl(apiSource));
const cases = [
 ['status', [], '/auth/status', 'GET'],
 ['setup', [{username:'admin',password:'password',primary_timezone:'Asia/Hong_Kong'}], '/auth/setup', 'POST', {username:'admin',password:'password',primary_timezone:'Asia/Hong_Kong'}],
 ['login', [{username:'admin',password:'password',remember_me:true}], '/auth/login','POST',{username:'admin',password:'password',remember_me:true}],
 ['loginTotp', ['challenge','123456'], '/auth/login/totp','POST',{totp_challenge_token:'challenge',code:'123456'}],
 ['logout', [], '/auth/logout','POST'],
 ['password', ['old','newpassword'], '/auth/password','POST',{old_password:'old',new_password:'newpassword'}],
 ['totpSetup', [], '/auth/totp/setup','POST'],
 ['totpEnable', ['123456'], '/auth/totp/enable','POST',{code:'123456'}],
 ['totpDisable', ['password'], '/auth/totp/disable','POST',{password:'password'}],
 ['sessions', [], '/auth/sessions','GET'],
 ['revokeSession', ['a/b'], '/auth/sessions/a%2Fb','DELETE'],
 ['tokens', [], '/tokens','GET'],
 ['createToken', [{name:'script',scope:'write',expires_at:'2030-01-01T00:00:00.000Z'}], '/tokens','POST',{name:'script',scope:'write',expires_at:'2030-01-01T00:00:00.000Z'}],
 ['revokeToken', ['token-id'], '/tokens/token-id','DELETE'],
 ['settings', [], '/settings','GET'],
 ['patchSettings', [{theme:'system',primary_timezone:'UTC'}], '/settings','PATCH',{theme:'system',primary_timezone:'UTC'}],
];
for (const [name,args,path,method,body] of cases) {
 globalThis.fetch = async (url,options) => { assert.equal(url, '/api/v1'+path); assert.equal(options.credentials,'include'); assert.equal(options.cache,'no-store'); assert.equal(options.method,method); assert.deepEqual(options.body === undefined ? undefined : JSON.parse(options.body),body); return new Response(null,{status:204}); };
 assert.equal(await api[name](...args), undefined);
}
globalThis.fetch = async () => new Response(JSON.stringify({totp_required:true,totp_challenge_token:'abc'}),{status:200});
assert.deepEqual(await api.login({username:'a',password:'p',remember_me:false}),{totp_required:true,totp_challenge_token:'abc'});
globalThis.fetch = async () => new Response(JSON.stringify({detail:'Account temporarily locked'}),{status:423});
await assert.rejects(http('/auth/login','POST',{}), /临时锁定/);
globalThis.fetch = async () => new Response(JSON.stringify({detail:[{msg:'invalid'}]}),{status:422});
await assert.rejects(http('/settings','PATCH',{}), /未保存/);
globalThis.fetch = async () => { throw new TypeError('network'); };
await assert.rejects(http('/settings','PATCH',{}), /未保存.*连接中断/);
await assert.rejects(http('/settings'), /无法连接服务器/);
console.log('PASS: 16 endpoint contracts, TOTP response, 204, lockout, validation and network failures.');
