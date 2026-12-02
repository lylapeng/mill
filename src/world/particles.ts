import * as THREE from 'three';
import { mulberry32 } from '../util';
import type { Palette } from './palette';

// Motes drift through the yard: dust at first, pollen later, fireflies at the end.
// Petals fall once the trees blossom. Both are single draw calls.

const moteVert = /* glsl */ `
uniform float uTime;
uniform float uSize;
uniform float uPixelRatio;
uniform float uWind;
attribute vec4 aSeed;
varying float vBlink;
void main() {
  vec3 p = position;
  float t = uTime * (0.15 + aSeed.x * 0.2) * (0.7 + 0.3 * uWind);
  p.x += sin(t + aSeed.y * 6.28) * 1.6 + uTime * max(0.0, uWind - 1.0) * 0.7;
  p.x = mod(p.x + 26.0, 52.0) - 26.0;
  p.z += cos(t * 0.8 + aSeed.z * 6.28) * 1.6;
  p.y += sin(t * 1.3 + aSeed.w * 6.28) * 0.5;
  vBlink = 0.5 + 0.5 * sin(uTime * (1.2 + aSeed.x * 2.0) + aSeed.y * 40.0);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_PointSize = uSize * uPixelRatio * (0.6 + aSeed.w) * (10.0 / -mv.z);
  gl_Position = projectionMatrix * mv;
}`;

const moteFrag = /* glsl */ `
uniform vec3 uColor;
uniform float uGlow;
uniform float uOpacity;
varying float vBlink;
void main() {
  float d = length(gl_PointCoord - 0.5);
  float a = 1.0 - smoothstep(0.0, 0.5, d);
  a = mix(a * 0.35, a * (0.15 + 0.85 * vBlink * vBlink), uGlow);
  gl_FragColor = vec4(uColor * (1.0 + uGlow * 2.5), a * uOpacity);
}`;

const petalVert = /* glsl */ `
uniform float uTime;
uniform float uPixelRatio;
uniform float uWind;
attribute vec4 aSeed;
varying float vSpin;
void main() {
  vec3 p = position;
  float fall = mod(p.y - uTime * (0.35 + aSeed.x * 0.3), 9.0);
  p.y = fall;
  p.x += sin(uTime * 0.7 + aSeed.y * 6.28) * 1.2 + uTime * 0.25 * uWind;
  p.z += cos(uTime * 0.5 + aSeed.z * 6.28) * 1.0;
  p.x = mod(p.x + 26.0, 52.0) - 26.0;
  vSpin = uTime * (1.0 + aSeed.w * 2.0) + aSeed.y * 6.28;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_PointSize = uPixelRatio * (2.0 + aSeed.w * 1.5) * (10.0 / -mv.z);
  gl_Position = projectionMatrix * mv;
}`;

const petalFrag = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
varying float vSpin;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float s = sin(vSpin), co = cos(vSpin);
  c = mat2(co, -s, s, co) * c;
  c.x *= 2.2 * (0.6 + 0.4 * abs(sin(vSpin * 0.7)));
  float a = 1.0 - smoothstep(0.35, 0.5, length(c));
  if (a < 0.01) discard;
  gl_FragColor = vec4(uColor * (0.9 + 0.2 * c.y), a * uOpacity);
}`;

// Christmas snowfall: flakes drift down and sway; the near ones are capped in size so a
// flake passing the eye doesn't fill the screen.
const snowVert = /* glsl */ `
uniform float uTime;
uniform float uPixelRatio;
uniform float uAmount;
uniform vec3 uCenter;
attribute vec4 aSeed;
varying float vFade;
void main() {
  // light snow is fewer flakes, not fainter ones
  if (aSeed.z > uAmount) { gl_PointSize = 0.0; gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec3 p = position;
  float speed = 0.55 + aSeed.x * 0.5;
  p.y = mod(p.y - uTime * speed, 12.0);
  float sway = uTime * (0.4 + aSeed.w * 0.5) + aSeed.y * 6.28;
  p.x += sin(sway) * 0.6 + uTime * 0.12;
  p.z += cos(sway * 0.8 + aSeed.z * 6.28) * 0.5;
  // a 52 m box of flakes that wraps around uCenter, so it can follow a running camera
  p.xz = uCenter.xz + mod(p.xz - uCenter.xz + 26.0, 52.0) - 26.0;
  p.y += uCenter.y;
  // fade in at the top and out at the ground, so the wrap can't be seen
  vFade = smoothstep(0.0, 0.6, p.y - uCenter.y) * (1.0 - smoothstep(10.5, 12.0, p.y - uCenter.y));
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_PointSize = min(uPixelRatio * (2.6 + aSeed.w * 2.6) * (10.0 / -mv.z), 16.0 * uPixelRatio);
  gl_Position = projectionMatrix * mv;
}`;

const snowFrag = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
varying float vFade;
void main() {
  float d = length(gl_PointCoord - 0.5);
  float a = 1.0 - smoothstep(0.2, 0.5, d);
  if (a < 0.01) discard;
  gl_FragColor = vec4(uColor, a * uOpacity * vFade);
}`;

// Daily rain shower: thin slanted streaks falling fast through the yard, one draw call.
const rainVert = /* glsl */ `
uniform float uTime;
uniform float uPixelRatio;
uniform float uAmount;
uniform float uWind;
uniform vec3 uCenter;
attribute vec4 aSeed;
varying float vFade;
void main() {
  if (aSeed.z > uAmount) { gl_PointSize = 0.0; gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec3 p = position;
  float speed = 10.5 + aSeed.x * 5.0;
  p.y = mod(p.y - uTime * speed, 14.0);
  p.x += (14.0 - p.y) * 0.09 * uWind + uTime * 0.45 * uWind;
  p.xz = uCenter.xz + mod(p.xz - uCenter.xz + 20.0, 40.0) - 20.0;
  p.y += uCenter.y;
  vFade = smoothstep(0.0, 0.9, p.y - uCenter.y) * (1.0 - smoothstep(11.5, 14.0, p.y - uCenter.y));
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_PointSize = min(uPixelRatio * (7.0 + aSeed.w * 4.5) * (10.0 / -mv.z), 30.0 * uPixelRatio);
  gl_Position = projectionMatrix * mv;
}`;

const rainFrag = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
varying float vFade;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  // subtle wind slant (~7 deg)
  c = mat2(0.992, 0.122, -0.122, 0.992) * c;
  float along = 1.0 - smoothstep(0.05, 0.48, abs(c.y));
  float across = 1.0 - smoothstep(0.0, 0.055, abs(c.x));
  float a = along * across;
  if (a < 0.01) discard;
  gl_FragColor = vec4(uColor, a * uOpacity * vFade);
}`;

const tmp = new THREE.Color();
const WHITE = new THREE.Color('#ffffff');

function cloud(count: number, radius: number, yMin: number, yMax: number, seed: number) {
  const rand = mulberry32(seed);
  const pos = new Float32Array(count * 3);
  const seeds = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const a = rand() * Math.PI * 2;
    const r = 2 + Math.sqrt(rand()) * radius;
    pos.set([Math.cos(a) * r, yMin + rand() * (yMax - yMin), Math.sin(a) * r], i * 3);
    seeds.set([rand(), rand(), rand(), rand()], i * 4);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
  return geo;
}

/** Falling snow, one draw call. Follows `center` (the yard leaves it at the origin). */
export class Snowfall {
  readonly points: THREE.Points;
  readonly center = new THREE.Vector3();
  private material: THREE.ShaderMaterial;

  constructor(time: { value: number }, pixelRatio: { value: number }) {
    this.material = new THREE.ShaderMaterial({
      vertexShader: snowVert,
      fragmentShader: snowFrag,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: time,
        uPixelRatio: pixelRatio,
        uCenter: { value: this.center },
        uColor: { value: new THREE.Color() },
        uOpacity: { value: 0.9 },
        uAmount: { value: 0 },
      },
    });
    this.points = new THREE.Points(cloud(1800, 26, 0, 12, 31), this.material);
    this.points.frustumCulled = false;
    this.points.visible = false;
  }

  /** `amount` 0..1: the share of flakes that fall */
  set(color: THREE.Color, amount: number) {
    this.material.uniforms.uColor.value.copy(color);
    this.material.uniforms.uAmount.value = amount;
    this.points.visible = amount > 0.01;
  }
}

/** Falling rain streaks, one draw call. */
export class Rainfall {
  readonly points: THREE.Points;
  readonly center = new THREE.Vector3();
  private material: THREE.ShaderMaterial;

  constructor(time: { value: number }, pixelRatio: { value: number }, wind: { value: number }) {
    this.material = new THREE.ShaderMaterial({
      vertexShader: rainVert,
      fragmentShader: rainFrag,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: time,
        uPixelRatio: pixelRatio,
        uWind: wind,
        uCenter: { value: this.center },
        uColor: { value: new THREE.Color() },
        uOpacity: { value: 0.42 },
        uAmount: { value: 0 },
      },
    });
    this.points = new THREE.Points(cloud(1400, 20, 0, 14, 47), this.material);
    this.points.frustumCulled = false;
    this.points.visible = false;
  }

  set(color: THREE.Color, amount: number) {
    this.material.uniforms.uColor.value.copy(color);
    this.material.uniforms.uAmount.value = amount;
    this.points.visible = amount > 0.01;
  }
}

export class Particles {
  readonly group = new THREE.Group();
  private moteMat: THREE.ShaderMaterial;
  private petalMat: THREE.ShaderMaterial;
  private snow: Snowfall;
  private rain: Rainfall;
  private time = { value: 0 };
  private pixelRatio = { value: 1 };
  private wind = { value: 1 };

  constructor() {
    this.moteMat = new THREE.ShaderMaterial({
      vertexShader: moteVert,
      fragmentShader: moteFrag,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: this.time,
        uPixelRatio: this.pixelRatio,
        uWind: this.wind,
        uSize: { value: 2 },
        uColor: { value: new THREE.Color() },
        uGlow: { value: 0 },
        uOpacity: { value: 1 },
      },
    });
    const motes = new THREE.Points(cloud(520, 24, 0.2, 5, 11), this.moteMat);
    motes.frustumCulled = false;

    this.petalMat = new THREE.ShaderMaterial({
      vertexShader: petalVert,
      fragmentShader: petalFrag,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: this.time,
        uPixelRatio: this.pixelRatio,
        uWind: this.wind,
        uColor: { value: new THREE.Color() },
        uOpacity: { value: 0 },
      },
    });
    const petals = new THREE.Points(cloud(320, 24, 0, 9, 23), this.petalMat);
    petals.frustumCulled = false;
    this.snow = new Snowfall(this.time, this.pixelRatio);
    this.rain = new Rainfall(this.time, this.pixelRatio, this.wind);
    this.group.add(motes, petals, this.snow.points, this.rain.points);
  }

  setPixelRatio(r: number) {
    this.pixelRatio.value = r;
  }

  applyPalette(p: Palette) {
    const m = this.moteMat.uniforms;
    m.uColor.value.copy(p.mote);
    m.uSize.value = p.moteSize;
    m.uGlow.value = p.moteGlow;
    this.wind.value = p.wind;
    this.petalMat.uniforms.uColor.value.copy(p.blossom);
    this.petalMat.uniforms.uOpacity.value = p.petals * 0.9;
    this.snow.set(tmp.copy(p.snow).lerp(p.hemiSky, 0.15), p.snowfall);
    this.rain.set(tmp.copy(p.skyHorizon).lerp(WHITE, 0.45), p.rain);
  }

  update(time: number) {
    this.time.value = time;
  }
}
