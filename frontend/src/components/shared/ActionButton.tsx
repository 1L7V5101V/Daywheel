import { lazy, Suspense, useEffect, useRef, useState, type ComponentPropsWithRef, type CSSProperties, type ReactNode } from 'react';
import TextSwap from './TextSwap';

const GlassLayer = lazy(() => import('../../vendor/liquid-glass/glass-layer')
 .catch(() => ({ default: () => <></> })));

const OPTICS = { light: 0.94, rim: 1.15, shadow: 0.52, shadowOffset: 0.72, inner: 0.8 };

const svg = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const;
const Arrow = () => (
 <svg {...svg} strokeWidth="2">
  <path d="M4 12h14"/>
  <path d="m11 5 7 7-7 7"/>
 </svg>
);
const Spinner = () => (
 <svg {...svg} strokeWidth="2.5" data-glass-spin="">
  <path d="M21 12a9 9 0 1 1-6.22-8.56"/>
 </svg>
);
const CheckMark = () => (
 <svg {...svg} strokeWidth="2.5">
  <path data-glass-draw="" d="M4.5 12.75l6 6 9-13.5"/>
 </svg>
);

export type ActionButtonStatus = 'idle' | 'pending' | 'success';

type Props = Omit<ComponentPropsWithRef<'button'>, 'children'> & {
 children: string;
 pendingLabel?: string;
 successLabel?: string;
 status: ActionButtonStatus;
 icon?: ReactNode;
};

/**
 * Gooey droplet action button adapted from liquid-glass/glass-action-button.tsx (MIT).
 * Idle: trailing arrow floats as a separated liquid glass droplet.
 * Pending / Success: droplet melts smoothly into the button body, showing spinner -> check + pulse.
 */
export default function ActionButton({
 children,
 pendingLabel,
 successLabel,
 status,
 icon,
 className = '',
 disabled,
 ...rest
}: Props) {
 const [pulse, setPulse] = useState(0);
 const prevStatus = useRef<ActionButtonStatus>(status);
 useEffect(() => {
  if (prevStatus.current !== 'success' && status === 'success') setPulse(n => n + 1);
  prevStatus.current = status;
 }, [status]);

 const label = status === 'pending' ? (pendingLabel ?? children) : status === 'success' ? (successLabel ?? children) : children;
 const merged = status !== 'idle';

 return (
  <button
   {...rest}
   disabled={disabled}
   data-glass-host=""
   data-glass-tempo="quick"
   data-action-state={status}
   className={'tinted-button glass-action-btn ' + className}
  >
   <Suspense fallback={null}>
    <GlassLayer
     material="tinted"
     optics={OPTICS}
     droplet={merged ? 'merged' : 'apart'}
     pulse={pulse}
     pulseHold={0.65}
    />
   </Suspense>
   <span className="glass-action-label" style={{ scale: 'var(--glass-bend, 1)' } as CSSProperties}>
    <TextSwap>{label}</TextSwap>
   </span>
   <span className="glass-action-spacer" aria-hidden="true"/>
   {!merged && <span data-glass-fallback="" className="glass-action-divider" aria-hidden="true"/>}
   <span data-glass-drop="" className="glass-action-drop" aria-hidden="true" style={{ scale: 'var(--glass-bend, 1)' } as CSSProperties}>
    {status === 'pending' ? <Spinner/> : status === 'success' ? <CheckMark/> : (icon ?? <Arrow/>)}
   </span>
  </button>
 );
}
