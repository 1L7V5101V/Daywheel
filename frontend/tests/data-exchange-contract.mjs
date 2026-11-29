import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
const read = path => readFile(new URL(path, import.meta.url), 'utf8');
const moduleUrl = source => 'data:text/javascript;base64,' + Buffer.from(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText).toString('base64');
const clientUrl = moduleUrl((await read('../src/api/client.ts')).replace("'@tanstack/react-query'", JSON.stringify(import.meta.resolve('@tanstack/react-query'))));
const { dataApi, exportUrl, downloadExport } = await import(moduleUrl((await read('../src/api/data.ts')).replace("'./client'", JSON.stringify(clientUrl))));
assert.equal(exportUrl('json'), '/api/v1/data/export/json');
assert.equal(exportUrl('json', { from: '', to: '' }), '/api/v1/data/export/json');
assert.equal(exportUrl('json', { from: '2026-11-01' }), '/api/v1/data/export/json?from=2026-11-01');
assert.equal(exportUrl('json', { to: '2026-11-28' }), '/api/v1/data/export/json?to=2026-11-28');
for (const module of ['timewheel', 'todo', 'journal']) {
 assert.equal(exportUrl('csv', { from: '2026-11-01', to: '2026-11-28' }, module), `/api/v1/data/export/csv?module=${module}&from=2026-11-01&to=2026-11-28`);
}
assert.equal(exportUrl('ics', { from: '2026-11-01', to: '2026-11-30' }), '/api/v1/data/export/ics?from=2026-11-01&to=2026-11-30');
assert.equal(exportUrl('ics'), '/api/v1/data/export/ics');
assert.equal(exportUrl('ics', { from: '2026-11-01', to: '2026-11-30' }, 'journal'), '/api/v1/data/export/ics?from=2026-11-01&to=2026-11-30');
const summary = { categories: 1, types: 2, records: 3, todos: 4, journal_items: 5, journal_entries: 6 };
const preview = { preview_token: 'opaque-token', format: 'json', is_empty_instance: true, importable_count: 13, conflict_count: 1, summary, conflicts: [{ row_index: 2, kind: 'todo_item', reason: 'duplicate_title', detail: 'todo_items row 2: duplicate_title' }] };
const result = { imported_count: 12, skipped_conflict_count: 2, summary };
for (const input of [{ format: 'json', content: '{"format_version":1}' }, ...['timewheel', 'todo', 'journal'].map(module => ({ format: 'csv', module, content: 'title\n读书' }))]) {
 globalThis.fetch = async (url, options) => {
  assert.equal(url, '/api/v1/data/import/preview');
  assert.equal(options.method, 'POST'); assert.equal(options.credentials, 'include'); assert.equal(options.cache, 'no-store');
  assert.equal(options.headers['Content-Type'], 'application/json'); assert.deepEqual(JSON.parse(options.body), input);
  return Response.json(preview);
 };
 assert.deepEqual(await dataApi.preview(input), preview);
}
globalThis.fetch = async (url, options) => {
 assert.equal(url, '/api/v1/data/import/confirm'); assert.equal(options.method, 'POST');
 assert.deepEqual(JSON.parse(options.body), { preview_token: preview.preview_token });
 return Response.json(result);
};
assert.deepEqual(await dataApi.confirm(preview.preview_token), result);
for (const [status, call, message] of [
 [400, () => dataApi.preview({ format: 'json', content: 'bad' }), /预览失败/],
 [422, () => dataApi.preview({ format: 'csv', module: 'todo', content: '' }), /预览失败/],
 [400, () => dataApi.confirm('expired'), /重新预览/],
 [404, () => dataApi.confirm('consumed'), /重新预览/],
 [403, () => dataApi.confirm('read-only'), /未保存/],
 [500, () => dataApi.confirm('failure'), /未保存/],
]) {
 globalThis.fetch = async () => Response.json({ detail: 'Invalid request' }, { status });
 await assert.rejects(call, error => error.status === status && message.test(error.message));
}
const events = [];
globalThis.window = { dispatchEvent: event => events.push(event.type) };
globalThis.fetch = async () => Response.json({ detail: 'Login required' }, { status: 401 });
await assert.rejects(() => dataApi.confirm('token'), error => error.status === 401);
await assert.rejects(() => downloadExport('json'), error => error.status === 401);
assert.deepEqual(events, ['daywheel:unauthorized', 'daywheel:unauthorized']);
globalThis.fetch = async () => { throw new TypeError('offline'); };
await assert.rejects(() => dataApi.preview({ format: 'json', content: '{}' }), /未保存/);
await assert.rejects(() => downloadExport('json'), /导出失败/);
globalThis.fetch = async () => new Response('gateway error', { status: 502 });
await assert.rejects(() => downloadExport('csv', {}, 'todo'), error => error.status === 502);
// Download the response bytes and release each temporary object URL after clicking.
const originalCreate = URL.createObjectURL, originalRevoke = URL.revokeObjectURL, originalTimeout = globalThis.setTimeout;
try {
 let clicked = 0, removed = 0, revoked = 0;
 URL.createObjectURL = blob => { assert.equal(blob.size, 7); return 'blob:test'; };
 URL.revokeObjectURL = url => { assert.equal(url, 'blob:test'); revoked++; };
 globalThis.setTimeout = callback => { callback(); return 0; };
 for (const [format, module, filename] of [['json', 'timewheel', 'daywheel-export.json'], ['ics', 'timewheel', 'daywheel-calendar.ics'], ...['timewheel', 'todo', 'journal'].map(module => ['csv', module, `daywheel-${module}.csv`])]) {
  const link = { click() { assert.equal(this.download, filename); assert.equal(this.href, 'blob:test'); clicked++; }, remove() { removed++; } };
  globalThis.document = { createElement: tag => { assert.equal(tag, 'a'); return link; }, body: { append: node => assert.equal(node, link) } };
  const range = format === 'ics' ? { from: '2026-11-01', to: '2026-11-30' } : {};
  globalThis.fetch = async (url, options) => { assert.equal(url, exportUrl(format, range, module)); assert.equal(options.credentials, 'include'); return new Response('payload'); };
  await downloadExport(format, range, module);
 }
 assert.equal(clicked, 5); assert.equal(removed, 5); assert.equal(revoked, 5);
} finally { URL.createObjectURL = originalCreate; URL.revokeObjectURL = originalRevoke; globalThis.setTimeout = originalTimeout; }
console.log('Data exchange contract tests passed');
