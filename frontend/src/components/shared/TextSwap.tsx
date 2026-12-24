import { isValidElement, useState, type CSSProperties, type ReactNode } from 'react';

function sameLook(a: ReactNode, b: ReactNode): boolean {
 if (Object.is(a, b)) return true;
 if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, i) => sameLook(item, b[i]));
 if (!isValidElement(a) || !isValidElement(b)) return false;
 if (a.type !== b.type || a.key !== b.key) return false;
 const pa = a.props as Record<string, unknown>;
 const pb = b.props as Record<string, unknown>;
 for (const key of new Set([...Object.keys(pa), ...Object.keys(pb)])) {
  const x = pa[key];
  const y = pb[key];
  if (key === 'children') {
   if (!sameLook(x as ReactNode, y as ReactNode)) return false;
  } else if (
   key === 'icon' ||
   ((x === null || typeof x !== 'object') && typeof x !== 'function') ||
   ((y === null || typeof y !== 'object') && typeof y !== 'function')
  ) {
   if (!Object.is(x, y) && !(typeof x === 'function' && typeof y === 'function')) return false;
  }
 }
 return true;
}

/**
 * Lightweight port of liquid-glass's GlassSwap without pulling in the WebGL2 engine chunk.
 * Plain text transitions letter-by-letter out of a soft blur; icons rise smoothly.
 */
export default function TextSwap({ children }: { children?: ReactNode }) {
 const [shown, setShown] = useState({ look: children, turn: 0 });
 const many = Array.isArray(children);
 if (!many && !sameLook(shown.look, children)) setShown({ look: children, turn: shown.turn + 1 });
 if (many) return <>{children.map((child, i) => <TextSwap key={i}>{child}</TextSwap>)}</>;
 if (shown.turn === 0 || children === null || children === undefined || typeof children === 'boolean') return <>{children}</>;
 if (typeof children === 'string' || typeof children === 'number') {
  const text = String(children);
  return <>
   <span key={shown.turn} aria-hidden="true">
    {Array.from(text, (char, i) => (
     <span
      key={i}
      data-glass-letter=""
      style={{ display: char === ' ' ? undefined : 'inline-block', '--glass-c': i } as CSSProperties}
     >
      {char}
     </span>
    ))}
   </span>
   <span className="sr-only">{text}</span>
  </>;
 }
 return <span key={shown.turn} data-glass-in="" style={{ display: 'inline-flex', alignItems: 'center' }}>{children}</span>;
}
