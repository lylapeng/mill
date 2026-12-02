import * as THREE from 'three';
import type { AnimalId } from '../config';
import { Animal, hasModel } from './models';
import { clamp, mulberry32, smoothstep, yardHeight } from '../util';

// A previously freed animal that emerges from a wisp of mist outside the yard,
// strolls a few paces along the fence, pauses to watch you turn the mill,
// and fades back into mist as it walks away.

const START_RADIUS = 19.5;
const FENCE_RADIUS = 9.7;
const APPROACH_SPEED = 2.2;
const STROLL_SPEED = 1.45;
const STROLL_DURATION = 3.8;
const WATCH_DURATION = 20;
const MIST_COUNT = 72;

const mistVert = /* glsl */ `
uniform float uTime;
attribute float aSeed;
varying float vFade;
void main() {
  vec3 p = position;
  float life = mod(uTime * (0.28 + aSeed * 0.22) + aSeed * 7.3, 1.0);
  p.x += sin(uTime * 0.8 + aSeed * 18.0) * 0.22;
  p.z += cos(uTime * 0.7 + aSeed * 14.0) * 0.22;
  p.y += life * 1.15;
  vFade = smoothstep(0.0, 0.25, life) * (1.0 - smoothstep(0.65, 1.0, life));
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_PointSize = min((2.6 + aSeed * 3.4) * (12.0 / max(1.0, -mv.z)), 10.0);
  gl_Position = projectionMatrix * mv;
}`;

const mistFrag = /* glsl */ `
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

export type CompanionPhase = 'idle' | 'approach' | 'stroll' | 'watch' | 'leave';

export class CompanionVisit {
  readonly group = new THREE.Group();
  phase: CompanionPhase = 'idle';
  angle = 0;
  animalId: AnimalId | null = null;
  /** whether this visit already loosened the player's rope */
  loosened = false;
  /** callback fired once when the companion finishes watching and turns to leave */
  onLeave: ((angle: number, loosened: boolean) => void) | null = null;

  private actor: Animal | null = null;
  private mats: THREE.Material[] = [];
  private radius = START_RADIUS;
  private timer = 0;
  private alpha = 0;
  private mistTime = 0;
  private mist: THREE.Points;
  private mistMat: THREE.ShaderMaterial;

  constructor() {
    const rand = mulberry32(73);
    const pos = new Float32Array(MIST_COUNT * 3);
    const seeds = new Float32Array(MIST_COUNT);
    for (let i = 0; i < MIST_COUNT; i++) {
      const a = rand() * Math.PI * 2;
      const r = 0.12 + rand() * 0.95;
      pos[i * 3] = Math.cos(a) * r;
      pos[i * 3 + 1] = 0.15 + rand() * 1.35;
      pos[i * 3 + 2] = Math.sin(a) * r;
      seeds[i] = rand();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
    this.mistMat = new THREE.ShaderMaterial({
      vertexShader: mistVert,
      fragmentShader: mistFrag,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uColor: { value: new THREE.Color('#f7f1e6') },
        uOpacity: { value: 0 },
      },
    });
    this.mist = new THREE.Points(geo, this.mistMat);
    this.mist.visible = false;
    this.group.add(this.mist);
  }

  get active() {
    return this.phase !== 'idle';
  }

  /** True once the companion has reached the fence (strolling beside it or pausing to watch). */
  get watching() {
    return this.phase === 'stroll' || this.phase === 'watch';
  }

  /** True once close enough to naturally draw the player's gaze without a sudden snap. */
  get inView() {
    return (this.phase === 'approach' && this.radius < 15.5) || this.phase === 'stroll' || this.phase === 'watch';
  }

  get pos() {
    return this.actor ? this.actor.root.position : this.group.position;
  }

  /** Pick a previously freed animal (preferring a different species from the current runner). */
  pickKind(freed: AnimalId[], current: AnimalId): AnimalId | null {
    const valid: AnimalId[] = [];
    for (let i = 0; i < freed.length; i++) {
      const id = freed[i];
      if (hasModel(id) && valid.indexOf(id) < 0) valid.push(id);
    }
    if (!valid.length) return null;
    const others = valid.filter((id) => id !== current);
    const pool = others.length ? others : valid;
    return pool[Math.floor(Math.random() * pool.length)];
  }

  /** Begin a visit from the outer mist toward `angle` outside the fence. */
  spawn(angle: number, kind: AnimalId) {
    this.clear();
    if (!hasModel(kind)) return;
    this.animalId = kind;
    // start slightly behind the target spot so it walks diagonally into the yard edge
    this.angle = angle - 0.35;
    this.radius = START_RADIUS;
    this.timer = 0;
    this.alpha = 0;
    this.mistTime = 0;
    this.loosened = false;
    this.phase = 'approach';

    const a = new Animal(kind);
    // clone materials so fading this visitor never affects the player's Rider or other instances
    this.mats = [];
    a.model.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      if (Array.isArray(o.material)) {
        const cloned = o.material.map((m) => m.clone());
        o.material = cloned;
        for (let i = 0; i < cloned.length; i++) this.mats.push(cloned[i]);
      } else if (o.material) {
        const cloned = o.material.clone();
        o.material = cloned;
        this.mats.push(cloned);
      }
    });
    a.castShadow = false;
    a.play('Walk', 0);
    a.pace = 0.95;
    this.actor = a;
    this.group.add(a.root);
    this.applyFade(0);
    const yaw = this.velocityYaw(-APPROACH_SPEED, 0.35);
    this.placeActor(yaw);
  }

  clear() {
    if (this.actor) {
      this.group.remove(this.actor.root);
      this.actor = null;
    }
    for (let i = 0; i < this.mats.length; i++) this.mats[i].dispose();
    this.mats = [];
    this.mist.visible = false;
    this.mistMat.uniforms.uOpacity.value = 0;
    this.phase = 'idle';
    this.animalId = null;
    this.loosened = false;
    this.alpha = 0;
  }

  update(dt: number, playerAngle: number) {
    if (this.phase === 'idle' || !this.actor) return;
    this.mistTime += dt;

    if (this.phase === 'approach') {
      const prevR = this.radius;
      this.radius = Math.max(FENCE_RADIUS, this.radius - APPROACH_SPEED * dt);
      const tangSpeed = 0.65;
      this.angle += (tangSpeed * dt) / Math.max(FENCE_RADIUS, prevR);
      const wantYaw = this.velocityYaw(-APPROACH_SPEED, tangSpeed);
      this.placeActor(this.turnToward(wantYaw, dt * 3));
      // emerge softly from mist between 19.5 m and 13.5 m
      const fade = smoothstep(START_RADIUS, START_RADIUS - 6, this.radius);
      this.applyFade(fade);
      if (this.radius <= FENCE_RADIUS + 0.01) {
        this.radius = FENCE_RADIUS;
        this.applyFade(1);
        this.phase = 'stroll';
        this.timer = STROLL_DURATION;
        this.actor.play('Walk', 0.35);
        this.actor.pace = 0.85;
      }
    } else if (this.phase === 'stroll') {
      this.timer -= dt;
      // walk a few unhurried steps along the outside of the fence in the same direction as the mill
      this.angle += (STROLL_SPEED * dt) / this.radius;
      const wantYaw = this.velocityYaw(0, STROLL_SPEED);
      this.placeActor(this.turnToward(wantYaw, dt * 3.5));
      if (this.timer <= 0) {
        this.phase = 'watch';
        this.timer = WATCH_DURATION;
        this.actor.play('Idle', 0.5);
        this.actor.pace = 1;
      }
    } else if (this.phase === 'watch') {
      this.timer -= dt;
      // gently turn toward the player walking along the circle
      const px = Math.cos(playerAngle) * 3.1;
      const pz = Math.sin(playerAngle) * 3.1;
      const ax = Math.cos(this.angle) * this.radius;
      const az = Math.sin(this.angle) * this.radius;
      const wantYaw = Math.atan2(px - ax, pz - az);
      this.actor.root.rotation.y = this.turnToward(wantYaw, dt * 2.0);
      if (this.timer <= 0) {
        this.phase = 'leave';
        this.actor.play('Walk', 0.45);
        this.actor.pace = 0.9;
        this.onLeave?.(this.angle, this.loosened);
      }
    } else if (this.phase === 'leave') {
      const radialSpeed = APPROACH_SPEED * 0.8;
      const tangSpeed = 0.55;
      this.radius += radialSpeed * dt;
      this.angle += (tangSpeed * dt) / this.radius;
      const wantYaw = this.velocityYaw(radialSpeed, tangSpeed);
      this.placeActor(this.turnToward(wantYaw, dt * 2.8));
      // dissolve softly into a wisp of mist between 11.5 m and 19.5 m
      const fade = 1 - smoothstep(11.5, START_RADIUS, this.radius);
      this.applyFade(fade);
      if (this.radius >= START_RADIUS + 0.5) {
        this.clear();
        return;
      }
    }

    this.updateMist();
    this.actor.update(dt);
  }

  private applyFade(a: number) {
    this.alpha = clamp(a);
    const solid = this.alpha >= 0.99;
    for (let i = 0; i < this.mats.length; i++) {
      const m = this.mats[i];
      m.transparent = !solid;
      m.opacity = solid ? 1 : this.alpha;
      m.depthWrite = solid;
    }
    if (this.actor) this.actor.castShadow = this.alpha > 0.35;
  }

  /** Rising fine wisps of mist around the visitor while it materializes or dissolves away. */
  private updateMist() {
    if (!this.actor) return;
    // strongest halfway through fading in or out, gone while solid beside the fence
    const wisp = Math.sin(this.alpha * Math.PI);
    if (wisp < 0.02) {
      this.mist.visible = false;
      return;
    }
    this.mist.visible = true;
    this.mist.position.copy(this.actor.root.position);
    this.mistMat.uniforms.uTime.value = this.mistTime;
    this.mistMat.uniforms.uOpacity.value = 0.42 * wisp;
  }

  /** Heading yaw from radial (+outward) and tangential (+increasing angle) speeds. */
  private velocityYaw(radial: number, tangential: number) {
    const vx = Math.cos(this.angle) * radial - Math.sin(this.angle) * tangential;
    const vz = Math.sin(this.angle) * radial + Math.cos(this.angle) * tangential;
    return Math.atan2(vx, vz);
  }

  private turnToward(wantYaw: number, step: number) {
    const cur = this.actor!.root.rotation.y;
    const diff = Math.atan2(Math.sin(wantYaw - cur), Math.cos(wantYaw - cur));
    return cur + diff * clamp(step);
  }

  private placeActor(yaw: number) {
    if (!this.actor) return;
    const x = Math.cos(this.angle) * this.radius;
    const z = Math.sin(this.angle) * this.radius;
    this.actor.root.position.set(x, yardHeight(x, z), z);
    this.actor.root.rotation.y = yaw;
  }
}
