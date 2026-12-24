import { lazy, Suspense, useRef, type ComponentPropsWithRef, type MutableRefObject } from 'react';
import TextSwap from './TextSwap';
import { motionAllowed } from './motion';
import { useMagneticButton } from './d3motion';

// Keep the form button usable even if the optional renderer cannot load.
const GlassLayer = lazy(() => import('../../vendor/liquid-glass/glass-layer')
 .catch(() => ({ default: () => <></> })));
const optics = { light: 0.72, rim: 0.68, rimWidth: 0.68, bevel: 0.5, fresnel: 0.52, inner: 0.3, reflection: 0.55, shadow: 0.24, shadowOffset: 0.42 };

type ButtonProps = ComponentPropsWithRef<'button'> & { pull?: boolean; magnetic?: boolean };

// Use the kit's tinted layer with D3 Motion magnetic follow/settle physics and blur-swap labels.
export default function Button({ children, className = '', pull = true, magnetic = true, ref, ...props }: ButtonProps) {
 const innerRef = useRef<HTMLButtonElement | null>(null);
 const labelRef = useRef<HTMLSpanElement | null>(null);
 useMagneticButton(innerRef, labelRef, magnetic && pull && !props.disabled && motionAllowed());
 return <button
  {...props}
  ref={node => {
   innerRef.current = node;
   if (typeof ref === 'function') ref(node);
   else if (ref) (ref as MutableRefObject<HTMLButtonElement | null>).current = node;
  }}
  data-glass-host=""
  data-glass-tempo="quick"
  className={'tinted-button ' + className}
  onPointerDown={event => {
   props.onPointerDown?.(event);
   if (event.button !== 0 || !motionAllowed()) return;
   const button = event.currentTarget, box = button.getBoundingClientRect();
   button.style.setProperty('--glow-x', (event.clientX - box.left) + 'px');
   button.style.setProperty('--glow-y', (event.clientY - box.top) + 'px');
  }}>
  <Suspense fallback={null}><GlassLayer material="tinted" optics={optics} pull={pull}/></Suspense>
  <span ref={labelRef} className="magnetic-label"><TextSwap>{children}</TextSwap></span>
 </button>;
}
