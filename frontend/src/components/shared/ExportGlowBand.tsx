import { useEffect, useRef, useState } from 'react';
import { motionAllowed } from './motion';

/**
 * WebGL multi-lobe aurora loading band adapted from
 * open-motion/demos/03-webgl-loading (MIT).
 *
 * Displays a calm glowing aurora wave at the bottom of a card while `active` is true,
 * then sweeps gently upward and dissolves when work finishes. Automatically falls back
 * to a CSS radial gradient if WebGL is unavailable, and stays static under reduced motion.
 */

const VERTEX_SHADER = `
  attribute vec2 position;
  varying vec2 uv;
  void main() {
    uv = 0.5 + 0.5 * position;
    gl_Position = vec4(position, 0.0, 1.0);
  }
`;

const FRAGMENT_SHADER = `
  precision mediump float;
  varying vec2 uv;
  uniform float u_time;
  uniform float u_gain;
  uniform float u_lift;
  uniform float u_dark;

  float lobe(vec2 center, vec2 radius, vec2 p) {
    vec2 d = (p - center) / radius;
    return exp(-0.5 * dot(d, d));
  }

  void main() {
    float stretch = 1.0 + 0.55 * smoothstep(0.0, 0.65, u_lift);
    float y = (uv.y - u_lift) / stretch;
    vec2 p = vec2(uv.x, y);

    float l0 = lobe(vec2(0.50 + 0.14 * sin(u_time * 1.15), 0.10), vec2(0.28, 0.14), p);
    float l1 = lobe(vec2(0.26 + 0.12 * cos(u_time * 0.92), 0.13), vec2(0.24, 0.13), p);
    float l2 = lobe(vec2(0.74 + 0.11 * sin(u_time * 1.05 + 1.4), 0.12), vec2(0.25, 0.13), p);
    float l3 = lobe(vec2(0.42 + 0.16 * cos(u_time * 0.78 + 2.3), 0.17), vec2(0.20, 0.11), p);

    // Daywheel blue + cyan + subtle warm coral/amber shimmer
    vec3 c0 = mix(vec3(0.04, 0.40, 0.86), vec3(0.24, 0.62, 1.00), u_dark);
    vec3 c1 = mix(vec3(0.18, 0.68, 0.96), vec3(0.32, 0.80, 1.00), u_dark);
    vec3 c2 = mix(vec3(0.48, 0.52, 0.98), vec3(0.58, 0.56, 1.00), u_dark);
    vec3 c3 = mix(vec3(0.96, 0.56, 0.42), vec3(1.00, 0.64, 0.46), u_dark);

    float total = l0 * 0.85 + l1 * 0.72 + l2 * 0.68 + l3 * 0.45;
    vec3 col = (c0 * l0 * 0.85 + c1 * l1 * 0.72 + c2 * l2 * 0.68 + c3 * l3 * 0.45) / max(0.001, total);
    float alpha = min(1.0, total * 0.62) * u_gain * smoothstep(1.0, 0.55, uv.y);

    gl_FragColor = vec4(col, alpha);
  }
`;

export default function ExportGlowBand({ active }: { active: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef({ active, gain: 0, lift: 0, sweeping: false });
  const [started, setStarted] = useState(false);
  const wake = useRef<(() => void) | null>(null);

  useEffect(() => {
    const s = stateRef.current;
    if (active) {
      if (motionAllowed()) setStarted(true);
      s.active = true;
      s.sweeping = false;
      s.lift = 0;
      wake.current?.();
    } else if (s.active) {
      s.active = false;
      s.sweeping = true;
    }
  }, [active]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!started || !canvas || !motionAllowed()) return;

    const gl = canvas.getContext('webgl', { alpha: true, antialias: false, depth: false, premultipliedAlpha: false });
    if (!gl) return;

    const program = gl.createProgram();
    if (!program) return;

    let ok = true;
    for (const [type, src] of [
      [gl.VERTEX_SHADER, VERTEX_SHADER],
      [gl.FRAGMENT_SHADER, FRAGMENT_SHADER],
    ] as const) {
      const shader = gl.createShader(type);
      if (!shader) {
        ok = false;
        break;
      }
      gl.shaderSource(shader, src);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }

    if (!ok) {
      gl.deleteProgram(program);
      return;
    }

    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return;
    }

    gl.useProgram(program);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const pos = gl.getAttribLocation(program, 'position');
    gl.enableVertexAttribArray(pos);
    gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);

    const uTime = gl.getUniformLocation(program, 'u_time');
    const uGain = gl.getUniformLocation(program, 'u_gain');
    const uLift = gl.getUniformLocation(program, 'u_lift');
    const uDark = gl.getUniformLocation(program, 'u_dark');

    let raf = 0;
    let last = performance.now();
    const t0 = last;

    const tick = (nowMs: number) => {
      const dt = Math.min(0.05, (nowMs - last) / 1000);
      last = nowMs;
      const s = stateRef.current;

      if (!motionAllowed()) {
        s.gain = 0;
        s.sweeping = false;
      } else if (s.active) {
        s.gain = Math.min(1, s.gain + dt * 4.2);
        s.lift = 0;
      } else if (s.sweeping) {
        s.lift = Math.min(1.15, s.lift + dt * 2.1);
        s.gain = Math.max(0, 1 - s.lift * 0.92);
        if (s.gain <= 0.005) {
          s.sweeping = false;
          s.gain = 0;
          s.lift = 0;
        }
      }

      if (s.gain > 0.005) {
        const w = canvas.clientWidth;
        const h = canvas.clientHeight;
        if (w > 0 && h > 0) {
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          const pw = Math.round(w * dpr);
          const ph = Math.round(h * dpr);
          if (canvas.width !== pw || canvas.height !== ph) {
            canvas.width = pw;
            canvas.height = ph;
          }
          gl.viewport(0, 0, pw, ph);
          gl.clearColor(0, 0, 0, 0);
          gl.clear(gl.COLOR_BUFFER_BIT);
          gl.uniform1f(uTime, (nowMs - t0) / 1000);
          gl.uniform1f(uGain, s.gain);
          gl.uniform1f(uLift, s.lift);
          gl.uniform1f(uDark, document.documentElement.classList.contains('dark') ? 1 : 0);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        }
      } else if (canvas.width > 0 && canvas.height > 0) {
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }

      if (motionAllowed() && (s.active || s.sweeping)) {
        raf = requestAnimationFrame(tick);
      } else {
        raf = 0;
      }
    };

    // Build once on first use. The exit sweep continues on the same frame loop.
    wake.current = () => {
      if (raf) return;
      last = performance.now();
      raf = requestAnimationFrame(tick);
    };
    wake.current();

    return () => {
      wake.current = null;
      if (raf) cancelAnimationFrame(raf);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    };
  }, [started]);

  return (
    <div className={`export-glow-band${active ? ' is-active' : ''}`} aria-hidden="true">
      <canvas ref={canvasRef} className="export-glow-canvas" />
    </div>
  );
}
