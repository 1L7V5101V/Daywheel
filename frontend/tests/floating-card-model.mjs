import assert from 'node:assert/strict';
import { load } from './desktop-test-modules.mjs';
const { createCardModel, cardReducer: reduce, cardVisual, hotzoneRect, nearestEdge } = await load('../src/desktop/floatingCardModel.ts');
const viewport = { width: 1200, height: 900 };
const initial = () => createCardModel(viewport, { x: 400, y: 200, width: 340, height: 540 });
const begin = model => reduce(model, { type: 'BEGIN', point: { x: 500, y: 300 }, pointerId: 1 });
const move = (model, dx, dy) => reduce(model, { type: 'MOVE', point: { x: 500 + dx, y: 300 + dy }, pointerId: 1 });
const end = model => reduce(model, { type: 'END', pointerId: 1 });
for (const [edge, dx, dy, outX, outY] of [
 ['left', -380, 0, -41, 0], ['right', 440, 0, 41, 0],
 ['top', 0, -180, 0, -41], ['bottom', 0, 140, 0, 41],
]) {
 let model = move(begin(initial()), dx, dy);
 assert.equal(model.state, 'MAGNETIC_PREVIEW'); assert.equal(model.edge, edge);
 assert.equal(nearestEdge(model.rect, viewport).distance, 20);
 assert.ok(nearestEdge(cardVisual(model), viewport).distance < 20);
 model = end(model); assert.equal(model.state, 'DOCKED_EXPANDED');
 assert.equal(nearestEdge(model.rect, viewport).distance, 0);
 assert.equal(reduce(begin(model), { type: 'HIDE' }).state, 'DOCKED_EXPANDED');
 const hidden = reduce(model, { type: 'HIDE' }); assert.equal(hidden.state, 'DOCKED_AUTO_HIDDEN');
 const zone = hotzoneRect(hidden); assert.equal(edge === 'left' || edge === 'right' ? zone.width : zone.height, 10);
 assert.equal(reduce(hidden, { type: 'REVEAL' }).state, 'DOCKED_EXPANDED');
 const collapsed = end(move(begin(model), outX, outY)); assert.equal(collapsed.state, 'DOCKED_COLLAPSED');
 assert.equal(reduce(collapsed, { type: 'REVEAL' }).state, 'DOCKED_COLLAPSED');
 assert.equal(reduce(collapsed, { type: 'HIDE' }).state, 'DOCKED_COLLAPSED');
 assert.equal(end(begin(collapsed)).state, 'DOCKED_EXPANDED');
 const handle = cardVisual(collapsed);
 const pointer = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
 const held = reduce(collapsed, { type: 'BEGIN', point: pointer, pointerId: 1 });
 const pull = distance => reduce(held, { type: 'MOVE', point: { x: pointer.x - Math.sign(outX) * distance, y: pointer.y - Math.sign(outY) * distance }, pointerId: 1 });
 assert.equal(pull(25).state, 'DOCKED_COLLAPSED');
 assert.ok(nearestEdge(cardVisual(pull(25)), viewport).distances[edge] > 0);
 assert.equal(end(pull(25)).state, 'DOCKED_COLLAPSED');
 const restored = end(pull(82));
 assert.equal(restored.state, 'FLOATING');
 const cancel = reduce(pull(82), { type: 'CANCEL' });
 assert.equal(cancel.state, 'DOCKED_COLLAPSED'); assert.deepEqual(cancel.rect, collapsed.rect);
 const small = reduce(collapsed, { type: 'RESIZE', viewport: { width: 240, height: 320 } });
 assert.equal(small.state, 'DOCKED_COLLAPSED'); const capsule = cardVisual(small);
 assert.equal(edge === 'left' || edge === 'right' ? capsule.width : capsule.height, 38);
 assert.equal(nearestEdge(capsule, small.viewport).distances[edge], -5);
 const large = reduce(small, { type: 'RESIZE', viewport });
 assert.equal(large.rect.width, 340); assert.equal(large.rect.height, 540);
}
assert.equal(move(begin(initial()), -376, 0).state, 'FLOATING'); // exactly 24 px
assert.equal(move(begin(initial()), -377, 0).state, 'MAGNETIC_PREVIEW');
const dock = end(move(begin(initial()), -380, 0));
assert.equal(move(begin(dock), -40, 0).state, 'DOCKED_EXPANDED');
assert.equal(move(begin(dock), -41, 0).state, 'DOCKED_COLLAPSED');
assert.equal(reduce(begin(initial()), { type: 'MOVE', pointerId: 99, point: { x: 0, y: 0 } }).state, 'FLOATING');
assert.equal(reduce(begin(initial()), { type: 'END', pointerId: 99 }).drag.pointerId, 1);
console.log('PASS floating card: all four edges, strict thresholds, hide/drag exclusion, deliberate recovery, cancellation and resize.');
