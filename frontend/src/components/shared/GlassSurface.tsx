import { lazy, Suspense, useMemo } from 'react';
import type { GlassOptics } from '../../vendor/liquid-glass/glass-layer';

const GlassLayer = lazy(() => import('../../vendor/liquid-glass/glass-layer')
 .catch(() => ({ default: () => <></> })));

/**
 * Shared frosted pane optics from liquid-glass (Dialog / Popup / Toast):
 * radial rim refraction, soft frost blur, subtle hairline border in light/dark.
 */
const BASE_SURFACE_OPTICS: GlassOptics = {
 bendMode: 'radial',
 borderColor: '#000000',
 borderAlpha: 0.08,
 borderWidth: 0.4,
 frostMix: 0.89,
 frostEdge: 1.15,
 saturation: 1.5,
 refraction: 1,
 bendDepth: 0.7,
 bendCurve: 12,
 dispersion: 0,
 magnify: 0,
 light: 0,
 cursorLight: false,
 shadow: 0,
};

const DARK_SURFACE = {
 tintColor: '#16181e',
 tint: 0.68,
 borderColor: '#ffffff',
 borderAlpha: 0.42,
};

type GlassSurfaceProps = {
 tint?: number;
 blur?: number;
 slack?: number | { x?: number; y?: number; fixedWidth?: boolean };
 disabled?: boolean;
 optics?: GlassOptics;
};

/**
 * First child inside a `[data-glass-host]` overlay (dialog, popover, menu, toast).
 * Draws the WebGL2 refracting frosted glass backdrop and preserves an outer drop shadow.
 */
export default function GlassSurface({ tint = 0.66, blur = 10.25, slack, disabled = false, optics }: GlassSurfaceProps) {
 const merged = useMemo<GlassOptics>(() => ({
  ...BASE_SURFACE_OPTICS,
  ...optics,
  dark: {
   ...DARK_SURFACE,
   ...optics?.dark,
  },
 }), [optics]);

 return <>
  <Suspense fallback={null}>
   <GlassLayer material="clear" tint={tint} blur={blur} slack={slack} swell={false} pull={false} disabled={disabled} optics={merged}/>
  </Suspense>
  <span className="glass-surface-shadow" aria-hidden="true"/>
 </>;
}
