import * as THREE from 'three';
import { WALK_RADIUS } from '../config';
import { winter } from '../season';
import { clamp, damp, mulberry32 } from '../util';

// A stray tuft of fresh grass (or dried winter straw) blown onto the edge of the mill path.
// Stopping beside it lets the animal bend down for a bite.

const BLADES = 18;
const MOTES = 12;

const tuftMoteVert = /* glsl */ `
uniform float uTime;
attribute float aSeed;
varying float vFade;
void main() {
  vec3 p = position;
  float life = mod(uTime * (0.22 + aSeed * 0.14) + aSeed * 5.7, 1.0);
  p.x += sin(uTime * 1.1 + aSeed * 15.0) * 0.05;
  p.z += cos(uTime * 0.9 + aSeed * 12.0) * 0.05;
  p.y += life * 0.48;
  vFade = smoothstep(0.0, 0.25, life) * (1.0 - smoothstep(0.7, 1.0, life));
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_PointSize = min((2.2 + aSeed * 2.2) * (6.0 / max(1.0, -mv.z)), 7.0);
  gl_Position = projectionMatrix * mv;
}`;

const tuftMoteFrag = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
varying float vFade;
void main() {
  float d = length(gl_PointCoord - 0.5);
  float a = 1.0 - smoothstep(0.0, 0.5, d);
  a = a * a * vFade * uOpacity;
  if (a < 0.004) discard;
  gl_FragColor = vec4(uColor, a);
}`;

export type TuftKind = 'grass' | 'hay';

export class PathTuft {
  readonly group = new THREE.Group();
  /** angle on the mill circle where the tuft sits */
  angle = 0;
  kind: TuftKind = 'grass';
  private active = false;
  private scale = 0;
  private sway = new THREE.Group();
  private bladeMat: THREE.MeshStandardMaterial;
  private motes: THREE.Points;
  private moteMat: THREE.ShaderMaterial;
  private readonly snowy = winter();

  constructor() {
    const snowy = this.snowy;
    const rand = mulberry32(41);
    const bladeGeo = new THREE.ConeGeometry(0.032, 0.34, 4);
    bladeGeo.translate(0, 0.17, 0);
    this.bladeMat = new THREE.MeshStandardMaterial({
      color: snowy ? '#c9b382' : '#78a852',
      roughness: 0.85,
      flatShading: true,
    });
    const blades = new THREE.InstancedMesh(bladeGeo, this.bladeMat, BLADES);
    blades.castShadow = true;
    const dummy = new THREE.Object3D();
    for (let i = 0; i < BLADES; i++) {
      const a = (i / BLADES) * Math.PI * 2 + rand() * 0.4;
      const r = 0.03 + rand() * 0.14;
      dummy.position.set(Math.cos(a) * r, 0, Math.sin(a) * r);
      dummy.rotation.set((rand() - 0.5) * 0.45, rand() * Math.PI * 2, (rand() - 0.5) * 0.45);
      dummy.scale.setScalar(0.7 + rand() * 0.65);
      dummy.updateMatrix();
      blades.setMatrixAt(i, dummy.matrix);
    }
    this.sway.add(blades);

    // a tiny bloom of clover/flower tip so it catches the eye against stone or dirt
    if (!snowy) {
      const tipGeo = new THREE.IcosahedronGeometry(0.038, 0);
      const tipMat = new THREE.MeshStandardMaterial({
        color: '#f4e0a3',
        emissive: '#a68b44',
        emissiveIntensity: 0.25,
        roughness: 0.6,
        flatShading: true,
      });
      for (let i = 0; i < 3; i++) {
        const tip = new THREE.Mesh(tipGeo, tipMat);
        const a = (i / 3) * Math.PI * 2 + 0.5;
        tip.position.set(Math.cos(a) * 0.1, 0.26 + i * 0.03, Math.sin(a) * 0.1);
        this.sway.add(tip);
      }
    }

    // a few gentle floating soft motes above the tuft
    const pos = new Float32Array(MOTES * 3);
    const seeds = new Float32Array(MOTES);
    for (let i = 0; i < MOTES; i++) {
      const a = rand() * Math.PI * 2;
      const r = 0.06 + rand() * 0.2;
      pos[i * 3] = Math.cos(a) * r;
      pos[i * 3 + 1] = 0.14 + rand() * 0.24;
      pos[i * 3 + 2] = Math.sin(a) * r;
      seeds[i] = rand();
    }
    const moteGeo = new THREE.BufferGeometry();
    moteGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    moteGeo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
    this.moteMat = new THREE.ShaderMaterial({
      vertexShader: tuftMoteVert,
      fragmentShader: tuftMoteFrag,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uColor: { value: new THREE.Color(snowy ? '#f3e7cc' : '#f3d79a') },
        uOpacity: { value: 0 },
      },
    });
    this.motes = new THREE.Points(moteGeo, this.moteMat);
    this.group.add(this.sway, this.motes);
    this.group.visible = false;
  }

  get shown() {
    return this.active;
  }

  /** Place the tuft slightly outside the animal's hooves so it sits cleanly in view. */
  spawn(angle: number, kind: TuftKind = 'grass') {
    this.angle = angle;
    this.kind = kind;
    this.bladeMat.color.set(kind === 'hay' ? '#dfb968' : this.snowy ? '#c9b382' : '#78a852');
    (this.moteMat.uniforms.uColor.value as THREE.Color).set(kind === 'hay' ? '#ffe49e' : this.snowy ? '#f3e7cc' : '#f3d79a');
    const r = WALK_RADIUS + 0.55;
    this.group.position.set(Math.cos(angle) * r, 0, Math.sin(angle) * r);
    this.group.rotation.y = angle;
    this.active = true;
    this.scale = 0.01;
    this.group.scale.setScalar(0.01);
    this.group.visible = true;
  }

  clear() {
    this.active = false;
  }

  update(dt: number, time: number) {
    const target = this.active ? 1 : 0;
    this.scale = damp(this.scale, target, this.active ? 4 : 6, dt);
    if (this.scale < 0.005 && !this.active) {
      this.group.visible = false;
      return;
    }
    this.group.visible = true;
    this.group.scale.setScalar(clamp(this.scale, 0.001, 1));
    this.sway.rotation.z = Math.sin(time * 2.1 + this.angle) * 0.08;
    this.sway.rotation.x = Math.cos(time * 1.6) * 0.05;
    this.moteMat.uniforms.uTime.value = time;
    this.moteMat.uniforms.uOpacity.value = 0.72 * this.scale;
  }
}
