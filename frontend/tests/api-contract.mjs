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
const { dateTime, timestampMilliseconds } = await import(moduleUrl(await readFile(new URL('../src/lib/theme.ts', import.meta.url), 'utf8')));
const iso = '2026-11-28T06:03:35Z';
const ms = Date.parse(iso);
for (const value of [iso, ms / 1000, ms]) {
 assert.equal(timestampMilliseconds(value), ms);
 assert.equal(dateTime(value), new Date(ms).toLocaleString('zh-CN'));
}
assert.equal(dateTime(null), '从未使用');
for (const value of ['', 'invalid', NaN, Infinity]) assert.equal(dateTime(value), '未知时间');
assert.equal(timestampMilliseconds(0), 0);
assert.ok(timestampMilliseconds('2000-01-01T00:00:00Z') < Date.now());
assert.ok(timestampMilliseconds('2099-01-01T00:00:00Z') > Date.now());
const { deviceDisplay } = await import(moduleUrl(await readFile(new URL('../src/lib/device.ts', import.meta.url), 'utf8')));
const chrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';
assert.deepEqual(deviceDisplay(chrome, chrome), { title: 'Chrome · Windows', subtitle: undefined });
assert.equal(deviceDisplay(chrome + ' Edg/131.0', chrome + ' Edg/131.0').title, 'Edge · Windows');
assert.deepEqual(deviceDisplay('办公电脑', chrome), { title: '办公电脑', subtitle: 'Chrome · Windows' });
assert.deepEqual(deviceDisplay('Chrome · Windows', chrome), { title: 'Chrome · Windows', subtitle: undefined });
assert.deepEqual(deviceDisplay('unknown client', 'unknown client'), { title: 'unknown client', subtitle: undefined });
assert.equal(deviceDisplay('', '').title, '浏览器设备');
assert.equal(deviceDisplay('x'.repeat(100), 'unparsed').title.length, 60);
assert.equal(deviceDisplay('', 'Mozilla/5.0 (Macintosh; Intel Mac OS X) AppleWebKit/605.1 Version/18 Safari/605.1').title, 'Safari · macOS');
assert.equal(deviceDisplay('', 'Mozilla/5.0 (iPhone; CPU iPhone OS) AppleWebKit/605.1 CriOS/131 Mobile Safari/604.1').title, 'Chrome · iOS');
console.log('PASS: ISO/local dates, numeric timestamps, invalid dates and concise device display.');
