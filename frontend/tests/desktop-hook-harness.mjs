// A synchronous hook runner for exercising the real data hook without a browser.
// State updates are visible on render(); effects run and clean up on dependency changes.
let current;
const same = (a, b) => a && b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
export function useRef(initial) {
 const index = current.index++;
 return current.slots[index] ??= { current: initial };
}
export function useState(initial) {
 const owner = current, index = owner.index++;
 if (!(index in owner.slots)) owner.slots[index] = typeof initial === 'function' ? initial() : initial;
 return [owner.slots[index], value => {
  if (owner.unmounted) throw new Error('State update after unmount');
  owner.slots[index] = typeof value === 'function' ? value(owner.slots[index]) : value;
 }];
}
export function useMemo(factory, deps) {
 const index = current.index++, previous = current.slots[index];
 if (!previous || !same(previous.deps, deps)) current.slots[index] = { deps, value: factory() };
 return current.slots[index].value;
}
export const useCallback = (callback, deps) => useMemo(() => callback, deps);
export function useEffect(setup, deps) {
 const owner = current, index = owner.index++, previous = owner.slots[index];
 if (!previous || !same(previous.deps, deps)) owner.effects.push(() => {
  previous?.cleanup?.();
  owner.slots[index] = { deps, cleanup: setup() };
 });
}
export function createHookHarness(hook, initialProps) {
 const owner = { slots: [], effects: [], index: 0, unmounted: false };
 let props = initialProps, value;
 const render = (nextProps = props) => {
  props = nextProps;
  owner.index = 0;
  current = owner;
  try { value = hook(props); } finally { current = undefined; }
  owner.effects.splice(0).forEach(effect => effect());
  return value;
 };
 return {
  render,
  get value() { return value; },
  unmount() { owner.slots.forEach(slot => slot?.cleanup?.()); owner.unmounted = true; },
 };
}
