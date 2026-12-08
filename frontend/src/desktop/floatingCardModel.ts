/** Pure FSM: geometry and transitions live here; DOM, timers and native IPC do not. */
export type CardState = 'FLOATING' | 'MAGNETIC_PREVIEW' | 'DOCKED_EXPANDED' | 'DOCKED_AUTO_HIDDEN' | 'DOCKED_COLLAPSED';
export type Edge = 'left' | 'right' | 'top' | 'bottom';
export interface Point { x: number; y: number }
export interface Size { width: number; height: number }
export interface Rect extends Point, Size {}
export const MAGNET_DISTANCE = 32;
export const OVER_DRAG = 40;
export const HIDE_DELAY = 200;
export const HOTZONE_SIZE = 10;
interface Drag {
 pointerId: number;
 start: Point;
 origin: Rect;
 state: CardState;
 edge: Edge | null;
 moved: boolean;
 latched: boolean;
 initialState: CardState;
 initialEdge: Edge | null;
}
export interface CardModel {
 state: CardState;
 rect: Rect;
 viewport: Size;
 preferredSize: Size;
 edge: Edge | null;
 drag: Drag | null;
}
export type CardEvent =
 | { type: 'BEGIN'; point: Point; pointerId: number }
 | { type: 'MOVE'; point: Point; pointerId: number }
 | { type: 'END' | 'CANCEL'; pointerId?: number }
 | { type: 'HIDE' | 'REVEAL' | 'EXPAND' | 'DETACH' }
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
 return { state: 'FLOATING', rect: fitRect(rect, viewport), preferredSize: { width: rect.width, height: rect.height }, viewport, edge: null, drag: null };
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
   return { ...model, drag: { pointerId: event.pointerId, start: event.point, origin: model.rect, state: model.state, edge: model.edge, moved: false, latched: false, initialState: model.state, initialEdge: model.edge } };
  case 'MOVE': {
   if (!drag || drag.pointerId !== event.pointerId || drag.latched) return model;
   const delta = { x: event.point.x - drag.start.x, y: event.point.y - drag.start.y };
   const nextDrag = { ...drag, moved: drag.moved || Math.hypot(delta.x, delta.y) > 4 };
   if (drag.edge && drag.state.startsWith('DOCKED')) {
    const over = outward(drag.edge, delta);
    if (drag.state === 'DOCKED_COLLAPSED') {
     // Hover never expands this state. Only a deliberate click or inward drag does.
     if (over >= -OVER_DRAG) return { ...model, drag: nextDrag };
    } else if (over > OVER_DRAG) {
     return { ...model, state: 'DOCKED_COLLAPSED', drag: { ...nextDrag, latched: true } };
    } else if (over >= -MAGNET_DISTANCE) {
     return { ...model, drag: nextDrag };
    }
   }
   const rect = fitRect({ ...drag.origin, x: drag.origin.x + delta.x, y: drag.origin.y + delta.y }, viewport);
   const nearest = nearestEdge(rect, viewport, model.edge);
   // Once detached, subsequent moves follow the same floating path, including other edges.
   return { ...model, rect, state: nearest.distance < MAGNET_DISTANCE ? 'MAGNETIC_PREVIEW' : 'FLOATING', edge: nearest.distance < MAGNET_DISTANCE ? nearest.edge : null,
    drag: { ...nextDrag, state: 'FLOATING', edge: null } };
  }
  case 'END':
  case 'CANCEL': {
   if (!drag || (event.pointerId !== undefined && event.pointerId !== drag.pointerId)) return model;
   if (event.type === 'CANCEL') {
    // Restore the pre-gesture geometry, including a previously collapsed handle.
    return { ...model, rect: drag.origin, state: drag.initialState === 'MAGNETIC_PREVIEW' ? 'FLOATING' : drag.initialState, edge: drag.initialEdge, drag: null };
   }
   if (model.state === 'MAGNETIC_PREVIEW' && model.edge) return { ...model, rect: dockRect(model.rect, viewport, model.edge), state: 'DOCKED_EXPANDED', drag: null };
   if (model.state === 'DOCKED_COLLAPSED' && !drag.moved && !drag.latched) return { ...model, state: 'DOCKED_EXPANDED', drag: null };
   return { ...model, drag: null };
  }
  case 'HIDE': return model.state === 'DOCKED_EXPANDED' && !drag ? { ...model, state: 'DOCKED_AUTO_HIDDEN' } : model;
  case 'REVEAL': return model.state === 'DOCKED_AUTO_HIDDEN' ? { ...model, state: 'DOCKED_EXPANDED' } : model;
  case 'EXPAND': return model.state === 'DOCKED_COLLAPSED' && !drag ? { ...model, state: 'DOCKED_EXPANDED' } : model;
  case 'DETACH': return { ...model, state: 'FLOATING', edge: null, drag: null, rect: fitRect({ ...model.rect, x: model.rect.x + (model.edge === 'left' ? 56 : model.edge === 'right' ? -56 : 0), y: model.rect.y + (model.edge === 'top' ? 56 : model.edge === 'bottom' ? -56 : 0) }, viewport) };
  case 'RESIZE': {
   const rect = fitRect({ ...model.rect, ...model.preferredSize }, event.viewport);
   const docked = model.state.startsWith('DOCKED') && model.edge;
   return { ...model, viewport: event.viewport, drag: null, rect: docked ? dockRect(rect, event.viewport, docked) : rect,
    state: model.state === 'MAGNETIC_PREVIEW' ? 'FLOATING' : model.state, edge: docked ? model.edge : null };
  }
 }
}

/** Render geometry is separate from the saved expanded rect: collapse never loses its place. */
export function cardVisual(model: CardModel): Rect {
 const { rect, edge, viewport, state } = model;
 if (state === 'DOCKED_COLLAPSED' && edge) {
  const side = edge === 'left' || edge === 'right';
  const compact = fitRect({ x: rect.x + (rect.width - (side ? 28 : 104)) / 2, y: rect.y + (rect.height - (side ? 104 : 28)) / 2, width: side ? 28 : 104, height: side ? 104 : 28 }, viewport);
  return dockRect(compact, viewport, edge);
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
