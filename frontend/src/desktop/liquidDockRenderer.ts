import type { Rect, Size } from './floatingCardModel';

const vertexSource = `
attribute vec2 aPosition;
void main() { gl_Position = vec4(aPosition, 0.0, 1.0); }
`;

const fragmentSource = `
precision highp float;
uniform vec2 uSize;
uniform vec2 uCanvasRes;
uniform float uDpr;
uniform vec2 uCardCenter;
uniform vec2 uCardHalf;
uniform float uCardRadius;
uniform float uSmoothK;
uniform float uOpacity;
uniform vec3 uColor;

float sdRoundedBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

float smin(float a, float b, float k) {
  if (k <= 0.001) return min(a, b);
  float h = max(k - abs(a - b), 0.0) / k;
  return min(a, b) - h * h * k * 0.25;
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, uCanvasRes.y - gl_FragCoord.y) / uCanvasRes * uSize;
  float dCard = sdRoundedBox(p - uCardCenter, uCardHalf, uCardRadius);
  float dWall = -sdRoundedBox(p - uSize * 0.5, uSize * 0.5, 0.0);
  float dScene = smin(dCard, dWall, uSmoothK);
  float aa = 0.75 / max(uDpr, 1.0);
  float aScene = 1.0 - smoothstep(-aa, aa, dScene);
  float aWall = 1.0 - smoothstep(-aa, aa, dWall);
  float shapeAlpha = clamp(aScene - aWall, 0.0, 1.0);
  float alpha = shapeAlpha * uOpacity;
  gl_FragColor = vec4(uColor * alpha, alpha);
}
`;

function compile(gl: WebGLRenderingContext, type: number, source: string) {
 const shader = gl.createShader(type);
 if (!shader) return null;
 gl.shaderSource(shader, source);
 gl.compileShader(shader);
 if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
  gl.deleteShader(shader);
  return null;
 }
 return shader;
}

function parseColor(value: string): [number, number, number] {
 const hex = value.trim().match(/^#([\da-f]{3}|[\da-f]{6})$/i)?.[1];
 if (hex) {
  const expanded = hex.length === 3 ? [...hex].map(part => part + part).join('') : hex;
  return [0, 2, 4].map(index => Number.parseInt(expanded.slice(index, index + 2), 16) / 255) as [number, number, number];
 }
 const rgb = value.match(/[\d.]+/g)?.slice(0, 3).map(Number);
 return rgb?.length === 3 ? rgb.map(channel => channel / 255) as [number, number, number] : [248 / 255, 250 / 255, 253 / 255];
}

/** WebGL SDF renderer: the card and screen wall form one smooth-min silhouette. */
export function createLiquidDockRenderer(canvas: HTMLCanvasElement) {
 const gl = canvas.getContext('webgl', { alpha: true, antialias: false, premultipliedAlpha: true, powerPreference: 'high-performance' });
 if (!gl) return null;
 const vertex = compile(gl, gl.VERTEX_SHADER, vertexSource);
 const fragment = compile(gl, gl.FRAGMENT_SHADER, fragmentSource);
 if (!vertex || !fragment) return null;
 const program = gl.createProgram();
 if (!program) return null;
 gl.attachShader(program, vertex);
 gl.attachShader(program, fragment);
 gl.linkProgram(program);
 if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
 const buffer = gl.createBuffer();
 if (!buffer) return null;
 gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
 gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
 gl.useProgram(program);
 const position = gl.getAttribLocation(program, 'aPosition');
 gl.enableVertexAttribArray(position);
 gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
 const uniforms = Object.fromEntries(['uSize', 'uCanvasRes', 'uDpr', 'uCardCenter', 'uCardHalf', 'uCardRadius', 'uSmoothK', 'uOpacity', 'uColor']
  .map(name => [name, gl.getUniformLocation(program, name)]));
 gl.clearColor(0, 0, 0, 0);

 return {
  render(rect: Rect, viewport: Size, opacity: number, radius: number, smoothK: number, capsuleAlpha: number) {
   const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
   const width = Math.max(1, Math.round(viewport.width * dpr));
   const height = Math.max(1, Math.round(viewport.height * dpr));
   if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
    gl.viewport(0, 0, width, height);
   }
   gl.disable(gl.SCISSOR_TEST);
   gl.clear(gl.COLOR_BUFFER_BIT);
   if (opacity <= .001) return;
   const theme = getComputedStyle(document.documentElement);
   const panel = parseColor(theme.getPropertyValue('--bg'));
   const capsule = parseColor(theme.getPropertyValue('--text'));
   const color = panel.map((channel, index) => channel + (capsule[index] - channel) * capsuleAlpha);
   const margin = Math.ceil(smoothK + 2);
   const left = Math.max(0, Math.floor((rect.x - margin) * dpr));
   const right = Math.min(width, Math.ceil((rect.x + rect.width + margin) * dpr));
   const bottom = Math.max(0, Math.floor((viewport.height - rect.y - rect.height - margin) * dpr));
   const top = Math.min(height, Math.ceil((viewport.height - rect.y + margin) * dpr));
   if (right <= left || top <= bottom) return;
   gl.enable(gl.SCISSOR_TEST);
   gl.scissor(left, bottom, right - left, top - bottom);
   gl.uniform2f(uniforms.uSize, viewport.width, viewport.height);
   gl.uniform2f(uniforms.uCanvasRes, width, height);
   gl.uniform1f(uniforms.uDpr, dpr);
   gl.uniform2f(uniforms.uCardCenter, rect.x + rect.width / 2, rect.y + rect.height / 2);
   gl.uniform2f(uniforms.uCardHalf, rect.width / 2, rect.height / 2);
   gl.uniform1f(uniforms.uCardRadius, Math.min(radius, rect.width / 2, rect.height / 2));
   gl.uniform1f(uniforms.uSmoothK, smoothK);
   gl.uniform1f(uniforms.uOpacity, opacity);
   gl.uniform3f(uniforms.uColor, color[0], color[1], color[2]);
   gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  },
  dispose() {
   gl.deleteBuffer(buffer);
   gl.deleteProgram(program);
   gl.deleteShader(vertex);
   gl.deleteShader(fragment);
  },
 };
}
