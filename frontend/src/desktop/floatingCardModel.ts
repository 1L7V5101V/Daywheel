/** Pure FSM: geometry and transitions live here; DOM, timers and native IPC do not. */
export type CardState = 'FLOATING' | 'MAGNETIC_PREVIEW' | 'DOCKED_EXPANDED' | 'DOCKED_AUTO_HIDDEN' | 'DOCKED_COLLAPSED';
export type Edge = 'left' | 'right' | 'top' | 'bottom';
export interface Point { x: number; y: number }
export interface Size { width: number; height: number }
export interface Rect extends Point, Size {}
export const MAGNET_DISTANCE = 24;
export const OVER_DRAG = 40;
export const DETACH_THRESHOLD = 36;
export const HIDE_DELAY = 200;
export const HOTZONE_SIZE = 10;
const EMBED_DEPTH = 5;
const FLOATING_CAPSULE = { width: 68, height: 36 };
const mix = (from: number, to: number, progress: number) => from + (to - from) * progress;
interface Drag {
 pointerId: number;
 start: Point;
 current: Point;
 lastPointTime: number;
 velocity: Point;
 origin: Rect;
 state: CardState;
 edge: Edge | null;
 moved: boolean;
 latched: boolean;
 initialState: CardState;
 initialEdge: Edge | null;
 initialDetachedEdge: { edge: Edge; until: number } | null;
}
export interface CardModel {
 state: CardState;
 rect: Rect;
 viewport: Size;
 preferredSize: Size;
 edge: Edge | null;
 drag: Drag | null;
 detachedEdge: { edge: Edge; until: number } | null;
}
export type CardEvent =
 | { type: 'BEGIN'; point: Point; pointerId: number; time?: number }
 | { type: 'MOVE'; point: Point; pointerId: number; time?: number }
 | { type: 'END'; pointerId?: number; time?: number }
 | { type: 'CANCEL'; pointerId?: number }
 | { type: 'HIDE' | 'REVEAL' | 'EXPAND' | 'COLLAPSE' | 'DETACH' }
 | { type: 'RESIZE'; viewport: Size };

const clamp = (v: number, max: number) => Math.min(Math.max(0, v), Math.max(0, max));
export function fitRect(rect: Rect, viewport: Size): Rect {
 const width = Math.min(rect.width, viewport.width), height = Math.min(rect.height, viewport.height);
 return { x: clamp(rect.x, viewport.width - width), y: clamp(rect.y, viewport.height - height), width, height };
}
export function distances(rect: Rect, viewport: Size): Record<Edge, number> {
 return { left: rect.x, right: viewport.width - rect.x - rect.width, top: rect.y, bottom: viewport.height - rect.y - rect.height };
}
export function nearestEdge(rect: Rect, viewport: Size, preferred: Edge | null = null) {
 const d = distances(rect, viewport);
 const edge = (Object.keys(d) as Edge[]).reduce((a, b) => d[b] < d[a] ? b : a, preferred ?? 'left');
 return { edge, distance: d[edge], distances: d };
}
export function dockRect(rect: Rect, viewport: Size, edge: Edge): Rect {
 const fitted = fitRect(rect, viewport);
 if (edge === 'left') return { ...fitted, x: 0 };
 if (edge === 'right') return { ...fitted, x: viewport.width - fitted.width };
 if (edge === 'top') return { ...fitted, y: 0 };
 return { ...fitted, y: viewport.height - fitted.height };
}
export function createCardModel(viewport: Size, rect: Rect): CardModel {
 return { state: 'FLOATING', rect: fitRect(rect, viewport), preferredSize: { width: rect.width, height: rect.height }, viewport, edge: null, drag: null, detachedEdge: null };
}
/** Positive distance points outside the dock; negative distance points into the viewport. */
function outward(edge: Edge, delta: Point) {
 return edge === 'left' ? -delta.x : edge === 'right' ? delta.x : edge === 'top' ? -delta.y : delta.y;
}
export function cardReducer(model: CardModel, event: CardEvent): CardModel {
 const { drag, viewport } = model;
 switch (event.type) {
  case 'BEGIN':
   if (drag || model.state === 'DOCKED_AUTO_HIDDEN') return model;
   return { ...model, drag: { pointerId: event.pointerId, start: event.point, current: event.point, lastPointTime: event.time ?? 0, velocity: { x: 0, y: 0 }, origin: model.rect, state: model.state, edge: model.edge, moved: false, latched: false, initialState: model.state, initialEdge: model.edge, initialDetachedEdge: model.detachedEdge } };
  case 'MOVE': {
   if (!drag || drag.pointerId !== event.pointerId || drag.latched) return model;
   const delta = { x: event.point.x - drag.start.x, y: event.point.y - drag.start.y };
   const time = event.time ?? drag.lastPointTime + 16;
   const elapsed = Math.max(8, time - drag.lastPointTime);
   const velocity = { x: drag.velocity.x * .55 + ((event.point.x - drag.current.x) / elapsed * 1000) * .45, y: drag.velocity.y * .55 + ((event.point.y - drag.current.y) / elapsed * 1000) * .45 };
   const nextDrag = { ...drag, current: event.point, lastPointTime: time, velocity, moved: drag.moved || Math.hypot(delta.x, delta.y) > 4 };
   if (drag.edge && drag.state.startsWith('DOCKED')) {
    const over = outward(drag.edge, delta);
    if (drag.state === 'DOCKED_COLLAPSED') {
     // Hover never expands this state. Only a deliberate click or inward drag does.
     if (over > -DETACH_THRESHOLD) {
      const slide = drag.edge === 'left' || drag.edge === 'right' ? { x: 0, y: delta.y } : { x: delta.x, y: 0 };
      return { ...model, rect: dockRect({ ...drag.origin, x: drag.origin.x + slide.x, y: drag.origin.y + slide.y }, viewport, drag.edge), drag: nextDrag };
     }
    } else if (over > OVER_DRAG) {
     return { ...model, state: 'DOCKED_COLLAPSED', drag: { ...nextDrag, latched: true } };
    } else if (over >= -DETACH_THRESHOLD) {
     return { ...model, drag: nextDrag };
    }
   }
   const fromCapsule = drag.initialState === 'DOCKED_COLLAPSED';
   const rect = fitRect({ ...drag.origin,
    x: fromCapsule ? event.point.x - drag.origin.width / 2 : drag.origin.x + delta.x,
    y: fromCapsule ? event.point.y - drag.origin.height / 2 : drag.origin.y + delta.y }, viewport);
   const candidate = fromCapsule
    ? fitRect({ x: event.point.x - FLOATING_CAPSULE.width / 2, y: event.point.y - FLOATING_CAPSULE.height / 2, ...FLOATING_CAPSULE }, viewport)
    : rect;
   const nearest = nearestEdge(candidate, viewport, model.edge);
   const detachedEdge = drag.edge && drag.state.startsWith('DOCKED') && overForDrag(drag.edge, delta) < -DETACH_THRESHOLD
    ? { edge: drag.edge, until: time + 260 }
    : model.detachedEdge && time < model.detachedEdge.until ? model.detachedEdge : null;
   const blockedByHysteresis = detachedEdge?.edge === nearest.edge;
   // Once detached, subsequent moves follow the same floating path, including other edges.
   return { ...model, detachedEdge, rect, state: nearest.distance < MAGNET_DISTANCE && !blockedByHysteresis ? 'MAGNETIC_PREVIEW' : 'FLOATING', edge: nearest.distance < MAGNET_DISTANCE && !blockedByHysteresis ? nearest.edge : null,
    drag: { ...nextDrag, state: 'FLOATING', edge: null } };
  }
  case 'END':
  case 'CANCEL': {
   if (!drag || (event.pointerId !== undefined && event.pointerId !== drag.pointerId)) return model;
   if (event.type === 'CANCEL') {
    // Restore the pre-gesture geometry, including a previously collapsed handle.
    return { ...model, rect: drag.origin, state: drag.initialState === 'MAGNETIC_PREVIEW' ? 'FLOATING' : drag.initialState, edge: drag.initialEdge, drag: null, detachedEdge: drag.initialDetachedEdge };
   }
   if (model.state === 'MAGNETIC_PREVIEW' && model.edge) return { ...model, rect: dockRect(model.rect, viewport, model.edge), state: drag.initialState === 'DOCKED_COLLAPSED' ? 'DOCKED_COLLAPSED' : 'DOCKED_EXPANDED', drag: null, detachedEdge: null };
   if (model.state === 'DOCKED_COLLAPSED' && !drag.moved && !drag.latched) return { ...model, state: 'DOCKED_EXPANDED', drag: null };
   if (event.type === 'END' && model.state === 'FLOATING') {
    const time = event.time ?? drag.lastPointTime + 16;
    const predicted = fitRect({ ...model.rect, x: model.rect.x + drag.velocity.x * .12, y: model.rect.y + drag.velocity.y * .12 }, viewport);
    const nearest = nearestEdge(drag.initialState === 'DOCKED_COLLAPSED'
     ? fitRect({ x: drag.current.x + drag.velocity.x * .12 - FLOATING_CAPSULE.width / 2,
      y: drag.current.y + drag.velocity.y * .12 - FLOATING_CAPSULE.height / 2, ...FLOATING_CAPSULE }, viewport)
     : predicted, viewport, model.edge);
    const blocked = model.detachedEdge && time < model.detachedEdge.until && nearest.edge === model.detachedEdge.edge;
    if (nearest.distance < Math.max(MAGNET_DISTANCE + 18, 42) && !blocked) {
     return { ...model, rect: dockRect(predicted, viewport, nearest.edge), state: drag.initialState === 'DOCKED_COLLAPSED' ? 'DOCKED_COLLAPSED' : 'DOCKED_EXPANDED', edge: nearest.edge, drag: null, detachedEdge: null };
    }
    return { ...model, rect: predicted, drag: null, detachedEdge: model.detachedEdge && time < model.detachedEdge.until ? model.detachedEdge : null };
   }
   return { ...model, drag: null };
  }
  case 'HIDE': return model.state === 'DOCKED_EXPANDED' && !drag ? { ...model, state: 'DOCKED_AUTO_HIDDEN' } : model;
  case 'REVEAL': return model.state === 'DOCKED_AUTO_HIDDEN' ? { ...model, state: 'DOCKED_EXPANDED' } : model;
  case 'EXPAND': return model.state === 'DOCKED_COLLAPSED' && !drag ? { ...model, state: 'DOCKED_EXPANDED' } : model;
  case 'COLLAPSE': return model.state === 'DOCKED_EXPANDED' && !drag ? { ...model, state: 'DOCKED_COLLAPSED' } : model;
  case 'DETACH': return { ...model, state: 'FLOATING', edge: null, drag: null, detachedEdge: null, rect: fitRect({ ...model.rect, x: model.rect.x + (model.edge === 'left' ? 56 : model.edge === 'right' ? -56 : 0), y: model.rect.y + (model.edge === 'top' ? 56 : model.edge === 'bottom' ? -56 : 0) }, viewport) };
  case 'RESIZE': {
   const rect = fitRect({ ...model.rect, ...model.preferredSize }, event.viewport);
   const docked = model.state.startsWith('DOCKED') && model.edge;
   return { ...model, viewport: event.viewport, drag: null, rect: docked ? dockRect(rect, event.viewport, docked) : rect,
    state: model.state === 'MAGNETIC_PREVIEW' ? 'FLOATING' : model.state, edge: docked ? model.edge : null };
  }
 }
}

function overForDrag(edge: Edge, delta: Point) { return outward(edge, delta); }

/** The capsule remains compact through the drag. Release reveals the full card in free space. */
export function isCapsule(model: CardModel) {
 return model.state === 'DOCKED_COLLAPSED' || model.drag?.initialState === 'DOCKED_COLLAPSED';
}

function capsuleRect(model: CardModel): Rect {
 const { rect, viewport, edge, drag } = model;
 const side = edge === 'left' || edge === 'right';
 const pull = drag?.edge ? Math.max(0, -outward(drag.edge, { x: drag.current.x - drag.start.x, y: drag.current.y - drag.start.y })) : 0;
 const t = Math.min(1, pull / DETACH_THRESHOLD);
 const morph = edge ? Math.max(0, (t - .35) / .65) : 1;
 const width = mix(side ? 38 : 46, FLOATING_CAPSULE.width, morph);
 const height = mix(side ? 50 : 38, FLOATING_CAPSULE.height, morph);
 const centerX = drag && !drag.edge ? drag.current.x : rect.x + rect.width / 2;
 const centerY = drag && !drag.edge ? drag.current.y : rect.y + rect.height / 2;
 const compact = fitRect({ x: centerX - width / 2, y: centerY - height / 2, width, height }, viewport);
 if (!edge) return compact;
 const docked = dockRect(compact, viewport, edge);
 const offset = (1 - (1 - t) ** 1.55) * (MAGNET_DISTANCE * .46 + EMBED_DEPTH) - EMBED_DEPTH;
 return { ...docked, x: docked.x + (edge === 'left' ? offset : edge === 'right' ? -offset : 0),
  y: docked.y + (edge === 'top' ? offset : edge === 'bottom' ? -offset : 0) };
}

/** Render geometry is separate from the saved expanded rect: collapse never loses its place. */
export function cardVisual(model: CardModel): Rect {
 const { rect, edge, viewport, state } = model;
 if (isCapsule(model)) return capsuleRect(model);
 if (model.drag?.edge && model.drag.state === 'DOCKED_EXPANDED') {
  const delta = { x: model.drag.current.x - model.drag.start.x, y: model.drag.current.y - model.drag.start.y };
  const inward = -outward(model.drag.edge, delta);
  if (inward > 0) {
   const t = Math.min(1, inward / DETACH_THRESHOLD);
   const offset = (1 - (1 - t) ** 1.55) * (MAGNET_DISTANCE * .46);
   return { ...rect,
    x: rect.x + (model.drag.edge === 'left' ? offset : model.drag.edge === 'right' ? -offset : 0),
    y: rect.y + (model.drag.edge === 'top' ? offset : model.drag.edge === 'bottom' ? -offset : 0) };
  }
 }
 if (state === 'DOCKED_AUTO_HIDDEN' && edge) return { ...rect, x: edge === 'left' ? -rect.width : edge === 'right' ? viewport.width : rect.x, y: edge === 'top' ? -rect.height : edge === 'bottom' ? viewport.height : rect.y };
 if (state === 'MAGNETIC_PREVIEW' && edge) {
  const d = distances(rect, viewport)[edge], pull = 10 * (1 - d / MAGNET_DISTANCE) ** 2;
  return { ...rect, x: rect.x + (edge === 'left' ? -pull : edge === 'right' ? pull : 0), y: rect.y + (edge === 'top' ? -pull : edge === 'bottom' ? pull : 0) };
 }
 return rect;
}
export function hotzoneRect(model: CardModel): Rect {
 const { rect, viewport, edge } = model;
 if (edge === 'left' || edge === 'right') return { x: edge === 'left' ? 0 : viewport.width - HOTZONE_SIZE, y: rect.y, width: HOTZONE_SIZE, height: rect.height };
 return { x: rect.x, y: edge === 'top' ? 0 : viewport.height - HOTZONE_SIZE, width: rect.width, height: HOTZONE_SIZE };
}
