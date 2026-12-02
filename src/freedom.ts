import * as THREE from 'three';
import type { Sound } from './audio';
import type { AnimalId } from './config';
import type { Input } from './input';
import { Animal, Rider, hasModel, type Breed } from './world/models';
import { Snowfall } from './world/particles';
import { ChristmasTree, TREE_AT, pineWoods } from './world/xmas';
import { winter } from './season';
import { makePalette, samplePalette, type Palette } from './world/palette';
import { Sky } from './world/sky';
import { platform } from './platform';
import { clamp, damp, fitFov, meadowHeight, meadowHeightGLSL, mulberry32, smoothstep } from './util';

// The grassland: endless, wind over the grass, a low sun ahead.
// Grass and ground wrap around the camera, so you can run forever.

const TILE = 64;

const grassVert = /* glsl */ `
uniform float uTime;
uniform vec3 uCenter;
uniform float uHeight;
attribute vec3 aOffset; // x, z in [0, TILE), w = random
varying float vH;
varying float vRand;
${meadowHeightGLSL}
void main() {
  vec2 local = mod(aOffset.xy - uCenter.xz, ${TILE.toFixed(1)}) - ${(TILE / 2).toFixed(1)};
  vec2 wp = uCenter.xz + local;
  float r = aOffset.z;
  float h = position.y;
  vH = h;
  vRand = r;
  float height = (0.55 + r * 0.6) * uHeight;
  float ang = r * 40.0;
  vec2 dir = vec2(cos(ang), sin(ang));
  vec3 p = vec3(position.x * dir.x, h * height, position.x * dir.y);
  // wind: big slow gusts rolling across the field
  float gust = sin(wp.x * 0.08 + uTime * 1.3) * 0.5 + sin(wp.y * 0.06 + wp.x * 0.03 + uTime * 0.9) * 0.5;
  float bend = h * h * (0.25 + 0.35 * (gust * 0.5 + 0.5));
  p.x += bend * 0.9;
  p.z += bend * 0.3 * sin(uTime * 2.0 + r * 6.0);
  vec3 world = vec3(wp.x, meadowHeight(wp), wp.y) + p;
  // fade out at the edge of the tile so the wrap is invisible
  float edge = 1.0 - smoothstep(${(TILE / 2 - 8).toFixed(1)}, ${(TILE / 2).toFixed(1)}, length(local));
  world.y -= (1.0 - edge) * 1.5;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}`;

const grassFrag = /* glsl */ `
uniform vec3 uBase;
uniform vec3 uTip;
uniform vec3 uSun;
varying float vH;
varying float vRand;
void main() {
  vec3 c = mix(uBase, uTip, vH);
  c = mix(c, uSun, vH * vH * 0.35);
  c *= 0.85 + vRand * 0.3;
  gl_FragColor = vec4(c, 1.0);
  #include <fog_fragment>
}`;

const groundVert = /* glsl */ `
uniform vec3 uCenter;
varying vec2 vWp;
#include <fog_pars_vertex>
${meadowHeightGLSL}
void main() {
  vec3 p = position + vec3(uCenter.x, 0.0, uCenter.z);
  p.y = meadowHeight(p.xz) - 0.02;
  vWp = p.xz;
  vec4 mvPosition = viewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;

const groundFrag = /* glsl */ `
uniform vec3 uBase;
varying vec2 vWp;
#include <fog_pars_fragment>
void main() {
  float n = sin(vWp.x * 0.3) * cos(vWp.y * 0.27) * 0.5 + 0.5;
  gl_FragColor = vec4(uBase * (0.75 + n * 0.2), 1.0);
  #include <fog_fragment>
}`;

interface HerdMember {
  animal: Animal;
  mode: 'graze' | 'roam' | 'along';
  fixed: boolean;
  slotX: number;
  slotZ: number;
  speed: number;
}

const NIGHT_SKY_TOP = new THREE.Color('#0c1328');
const NIGHT_SKY_HORIZON = new THREE.Color('#2c3a58');
const NIGHT_SUN = new THREE.Color('#9ab4e8');
const NIGHT_HEMI_SKY = new THREE.Color('#4a6294');
const NIGHT_HEMI_GROUND = new THREE.Color('#1d2730');
const NIGHT_GRASS_BASE = new THREE.Color('#233a2c');
const NIGHT_GRASS_TIP = new THREE.Color('#5a756c');
const NIGHT_GRASS_SUN = new THREE.Color('#8ea9d8');
const DAY_GRASS_BASE = new THREE.Color('#4f7a36');
const DAY_GRASS_TIP = new THREE.Color('#c9d77a');
const DAY_GRASS_SUN = new THREE.Color('#ffd08a');

export class Freedom {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(72, 1, 0.05, 1200);
  private sky = new Sky();
  private sunLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private fog: THREE.Fog;
  private duskPalette: Palette;
  private livePalette: Palette;
  private uniforms = {
    uTime: { value: 0 },
    uCenter: { value: new THREE.Vector3() },
    uBase: { value: DAY_GRASS_BASE.clone() },
    uTip: { value: DAY_GRASS_TIP.clone() },
    uSun: { value: DAY_GRASS_SUN.clone() },
    uHeight: { value: 1 },
  };
  /** Christmas: snow, pines, the tree and its stags, an evening sky */
  private readonly snowy = winter();
  private tree: ChristmasTree | null = null;
  private snowfall: Snowfall | null = null;
  private pixelRatio = { value: 1 };
  private time = { value: 0 };
  private ground: THREE.Mesh;
  private rider: Rider | null = null;
  private heading = 0;
  private speed = 0;
  private phase = 0;
  private resting = false;
  private restDip = 0;
  private herd: HerdMember[] = [];
  private flowers: THREE.InstancedMesh;
  private t = 0;
  private dreamMode = false;
  bloom = this.snowy ? 0.5 : 0.45;
  exposure = 1.05;

  constructor(private input: Input, private sound?: Sound) {
    // at Christmas the sun is just going down behind the tree and the first stars are out
    this.duskPalette = samplePalette(this.snowy ? 3.85 : 3.35, makePalette());
    this.duskPalette.sunElevation = this.snowy ? 1.5 : 6;
    this.livePalette = samplePalette(this.snowy ? 3.85 : 3.35, makePalette());
    this.livePalette.sunElevation = this.duskPalette.sunElevation;
    const p = this.duskPalette;
    this.sky.apply(p, Math.PI / 2); // sun straight ahead
    if (this.snowy) this.sky.material.uniforms.uStars.value = 0.9;
    this.scene.add(this.sky.mesh, this.camera);
    this.fog = new THREE.Fog(p.skyHorizon, 40, 260);
    this.scene.fog = this.fog;

    this.sunLight = new THREE.DirectionalLight(p.sun, 2.6);
    this.sunLight.position.copy(this.sky.sunDir).multiplyScalar(100);
    this.hemiLight = new THREE.HemisphereLight(p.hemiSky, this.snowy ? p.hemiGround : '#5a6a3a', 0.9);
    this.scene.add(this.sunLight, this.hemiLight);
    if (this.snowy) {
      // snow underfoot (the ground shader darkens by up to a quarter), straw poking through
      const tint = new THREE.Color();
      // the ground shader isn't lit, so tint the snow by the sky's light (blue at night)
      this.uniforms.uBase.value.copy(p.snow).multiply(tint.set('#ffffff').lerp(p.hemiSky, 0.45)).multiplyScalar(0.95);
      this.uniforms.uSun.value.copy(p.sun);
    }

    const fogUniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog]);
    const groundMat = new THREE.ShaderMaterial({
      vertexShader: groundVert,
      fragmentShader: groundFrag,
      fog: true,
      uniforms: { ...fogUniforms, uCenter: this.uniforms.uCenter, uBase: this.uniforms.uBase },
    });
    const groundGeo = new THREE.PlaneGeometry(700, 700, 140, 140);
    groundGeo.rotateX(-Math.PI / 2);
    this.ground = new THREE.Mesh(groundGeo, groundMat);
    this.ground.frustumCulled = false;
    this.scene.add(this.ground);

    // grass blades, one instanced draw
    const blade = new THREE.BufferGeometry();
    const seg = 4;
    const verts: number[] = [];
    for (let i = 0; i < seg; i++) {
      const y0 = i / seg, y1 = (i + 1) / seg;
      const w0 = 0.035 * (1 - y0), w1 = 0.035 * (1 - y1);
      verts.push(-w0, y0, 0, w0, y0, 0, -w1, y1, 0, w0, y0, 0, w1, y1, 0, -w1, y1, 0);
    }
    blade.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    const count = platform.quality.meadowGrass;
    const offsets = new Float32Array(count * 3);
    const rand = mulberry32(5);
    for (let i = 0; i < count; i++) offsets.set([rand() * TILE, rand() * TILE, rand()], i * 3);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = blade.index;
    geo.setAttribute('position', blade.getAttribute('position'));
    geo.setAttribute('aOffset', new THREE.InstancedBufferAttribute(offsets, 3));
    geo.instanceCount = this.snowy ? Math.round(count * 0.08) : count;
    // the blades share uBase with the ground, so in snow they get their own colours
    const bladeUniforms = this.snowy
      ? { ...this.uniforms, uBase: { value: p.soilLush.clone().multiplyScalar(0.8) }, uTip: { value: p.soilDry.clone() } }
      : this.uniforms;
    if (this.snowy) this.uniforms.uHeight.value = 0.45;
    const grassMat = new THREE.ShaderMaterial({
      vertexShader: grassVert,
      fragmentShader: grassFrag,
      side: THREE.DoubleSide,
      fog: true,
      uniforms: { ...fogUniforms, ...bladeUniforms },
    });
    // fog_fragment needs the depth varying; feed it from the grass vertex shader too
    grassMat.vertexShader = grassMat.vertexShader
      .replace('varying float vH;', '#include <fog_pars_vertex>\nvarying float vH;')
      .replace(
        'gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);',
        'vec4 mvPosition = viewMatrix * vec4(world, 1.0);\n  gl_Position = projectionMatrix * mvPosition;\n  #include <fog_vertex>',
      );
    grassMat.fragmentShader = '#include <fog_pars_fragment>\n' + grassMat.fragmentShader;
    const grass = new THREE.Mesh(geo, grassMat);
    grass.frustumCulled = false;
    this.scene.add(grass);

    // scattered wildflowers at fixed spots on the way
    const fgeo = new THREE.IcosahedronGeometry(0.07, 0);
    this.flowers = new THREE.InstancedMesh(fgeo, new THREE.MeshStandardMaterial({ roughness: 0.6 }), 3000);
    const m = new THREE.Matrix4();
    const colors = ['#fff6e8', '#ffe07a', '#f7a9c4', '#c8b6ff'].map((c) => new THREE.Color(c));
    for (let i = 0; i < 3000; i++) {
      const x = (rand() - 0.5) * 300, z = (rand() - 0.2) * 400;
      m.makeTranslation(x, meadowHeight(x, z) + 0.45 + rand() * 0.3, z);
      this.flowers.setMatrixAt(i, m);
      this.flowers.setColorAt(i, colors[Math.floor(rand() * colors.length)]);
    }
    this.scene.add(this.flowers);

    if (this.snowy) {
      this.flowers.visible = false;
      this.scene.add(pineWoods(p.foliage));
      this.tree = new ChristmasTree(p.foliage);
      this.scene.add(this.tree.group);
      this.snowfall = new Snowfall(this.time, this.pixelRatio);
      this.snowfall.set(p.snow, 0.4);
      this.scene.add(this.snowfall.points);
    }
  }

  setPixelRatio(r: number) {
    this.pixelRatio.value = r;
  }

  /** Toggle stopping to graze on the grassland (Space or a short tap). */
  toggleRest() {
    if (this.t < 2) return;
    this.resting = !this.resting;
    if (this.resting) this.sound?.graze();
  }

  /** Begin the ending (or a misty 15-second daydream) as `animal`; previously freed animals graze nearby. */
  start(animal: AnimalId, freed: AnimalId[], dream = false) {
    this.dreamMode = dream;
    this.rider?.dispose();
    this.rider = new Rider(animal);
    this.scene.add(this.rider.group);
    for (const h of this.herd) this.scene.remove(h.animal.root);
    this.herd = [];
    const rand = mulberry32(freed.length + 1);
    const company: Breed[] = [...freed.slice(-12), 'horse', 'whiteHorse', 'donkey', 'ox'];
    company.forEach((kind, idx) => {
      const a = new Animal(kind);
      const x = (rand() - 0.5) * 70, z = 25 + rand() * 160;
      a.root.position.set(x, meadowHeight(x, z), z);
      a.root.rotation.y = rand() * Math.PI * 2;
      const grazing = rand() < 0.6;
      a.play(grazing ? 'Eating' : 'Gallop', 0);
      a.update(rand() * 3); // out of step with each other
      this.scene.add(a.root);
      const side = idx % 2 === 0 ? 1 : -1;
      this.herd.push({
        animal: a,
        mode: grazing ? 'graze' : 'roam',
        fixed: false,
        // a little ahead and to the side, so they run in view (about 22° off the line of sight,
        // inside even a portrait phone's field of view); right beside you they were never seen
        slotX: side * (1.8 + (idx % 3) * 0.5),
        slotZ: 4.5 + (idx % 3) * 1.0,
        speed: grazing ? 0 : 4.2,
      });
    });
    // stags standing round the tree, some grazing at the snow
    if (this.snowy && hasModel('stag')) {
      for (let i = 0; i < 5; i++) {
        const a = new Animal('stag');
        const ang = (i / 5) * Math.PI * 2 + rand() * 0.6 - 1.2;
        const r = 5.5 + rand() * 5;
        const x = TREE_AT.x + Math.cos(ang) * r, z = TREE_AT.z + Math.sin(ang) * r;
        a.root.position.set(x, meadowHeight(x, z), z);
        a.root.rotation.y = rand() * Math.PI * 2;
        a.play(rand() < 0.5 ? 'Eating' : 'Idle', 0);
        a.update(rand() * 3);
        this.scene.add(a.root);
        this.herd.push({ animal: a, mode: 'graze', fixed: true, slotX: 0, slotZ: 0, speed: 0 });
      }
    }
    this.heading = 0;
    this.speed = dream ? 5.2 : 7;
    this.resting = false;
    this.restDip = 0;
    this.t = 0;
    if (dream) {
      // dreamy haze: pull the fog close and soften the horizon into a milky glow
      this.bloom = this.snowy ? 0.65 : 0.62;
      this.exposure = 1.1;
      this.fog.near = 5;
      this.fog.far = 48;
      const p = this.duskPalette;
      const mist = new THREE.Color(this.snowy ? '#e8f0f8' : '#f5ebd8');
      this.fog.color.copy(p.skyHorizon).lerp(mist, 0.48);
      this.livePalette.skyTop.copy(p.skyTop).lerp(mist, 0.32);
      this.livePalette.skyHorizon.copy(this.fog.color);
      this.livePalette.sun.copy(p.sun);
      this.livePalette.sunElevation = p.sunElevation;
      this.sky.apply(this.livePalette, Math.PI / 2);
      if (this.snowy) this.sky.material.uniforms.uStars.value = 0.35;
      else this.sky.material.uniforms.uStars.value = 0;
      this.sunLight.color.copy(p.sun);
      this.sunLight.intensity = 2.3;
      this.hemiLight.color.copy(p.hemiSky).lerp(mist, 0.3);
      this.hemiLight.intensity = 1.05;
      if (!this.snowy) {
        this.uniforms.uBase.value.copy(DAY_GRASS_BASE);
        this.uniforms.uTip.value.copy(DAY_GRASS_TIP);
        this.uniforms.uSun.value.copy(DAY_GRASS_SUN);
      }
    } else {
      this.bloom = this.snowy ? 0.5 : 0.45;
      this.exposure = 1.05;
      this.fog.near = 40;
      this.fog.far = 260;
      if (this.snowy) {
        const p = this.duskPalette;
        this.sky.apply(p, Math.PI / 2);
        this.sky.material.uniforms.uStars.value = 0.9;
        this.fog.color.copy(p.skyHorizon);
        this.sunLight.color.copy(p.sun);
        this.sunLight.intensity = 2.6;
        this.hemiLight.color.copy(p.hemiSky);
        this.hemiLight.intensity = 0.9;
      } else {
        this.applyDusk(0);
      }
    }
    this.camera.position.set(0, meadowHeight(0, 0) + 1.6, 0);
  }

  /** Ease the summer grassland from golden sunset into a starry twilight. */
  private applyDusk(night: number) {
    const d = this.duskPalette;
    const p = this.livePalette;
    p.skyTop.copy(d.skyTop).lerp(NIGHT_SKY_TOP, night);
    p.skyHorizon.copy(d.skyHorizon).lerp(NIGHT_SKY_HORIZON, night);
    p.sun.copy(d.sun).lerp(NIGHT_SUN, night);
    p.sunElevation = d.sunElevation + (-3 - d.sunElevation) * night;
    this.sky.apply(p, Math.PI / 2);
    this.sky.material.uniforms.uStars.value = smoothstep(0.28, 0.95, night) * 0.95;
    this.fog.color.copy(p.skyHorizon);
    this.sunLight.color.copy(p.sun);
    this.sunLight.intensity = 2.6 * (1 - 0.72 * night);
    this.sunLight.position.copy(this.sky.sunDir).multiplyScalar(100);
    this.hemiLight.color.copy(d.hemiSky).lerp(NIGHT_HEMI_SKY, night);
    this.hemiLight.groundColor.set('#5a6a3a').lerp(NIGHT_HEMI_GROUND, night);
    this.hemiLight.intensity = 0.9 * (1 - 0.42 * night);
    this.uniforms.uBase.value.copy(DAY_GRASS_BASE).lerp(NIGHT_GRASS_BASE, night);
    this.uniforms.uTip.value.copy(DAY_GRASS_TIP).lerp(NIGHT_GRASS_TIP, night);
    this.uniforms.uSun.value.copy(DAY_GRASS_SUN).lerp(NIGHT_GRASS_SUN, night);
  }

  update(dt: number, time: number) {
    this.t += dt;
    this.uniforms.uTime.value = time;
    if (!this.snowy && !this.dreamMode) {
      const night = smoothstep(18, 95, this.t);
      if (night > 0) this.applyDusk(night);
    }

    // free running: steer with A/D or the mouse; Space or a short tap stops to graze
    const targetSpeed = this.resting ? 0 : this.t < 6 ? 7 : 4.5;
    if (!this.resting) this.heading -= this.input.steer * dt * 0.9;
    this.speed = damp(this.speed, targetSpeed, this.resting ? 3.5 : 0.8, dt);
    this.restDip = damp(this.restDip, this.resting ? 0.22 : 0, 3, dt);
    this.phase += dt * this.speed * 1.4;
    const cam = this.camera;
    const fov = fitFov(72, cam.aspect);
    if (cam.fov !== fov) {
      cam.fov = fov;
      cam.updateProjectionMatrix();
    }
    const dir = new THREE.Vector3(Math.sin(this.heading), 0, Math.cos(this.heading));
    const right = new THREE.Vector3(Math.cos(this.heading), 0, -Math.sin(this.heading));
    cam.position.addScaledVector(dir, this.speed * dt);
    const hop = clamp(this.speed / 4.5) * Math.abs(Math.sin(this.phase)) * 0.09;
    cam.position.y = meadowHeight(cam.position.x, cam.position.z) + (this.rider?.eyeHeight ?? 2) + hop - this.restDip;
    const look = cam.position.clone().add(dir).add(new THREE.Vector3(0, 0.02 - this.restDip * 1.2, 0));
    const roll = Math.sin(this.phase * 0.5) * 0.015 * clamp(this.speed / 3) - (this.resting ? 0 : this.input.steer * 0.04);
    cam.up.set(roll, 1, 0);
    cam.lookAt(look);

    this.uniforms.uCenter.value.set(cam.position.x, 0, cam.position.z);
    this.sky.update(time, cam.position);
    this.time.value = time;
    this.tree?.update(time);
    this.snowfall?.center.set(cam.position.x, cam.position.y - 4, cam.position.z);

    if (this.rider) {
      const speed01 = clamp(this.speed / 4.5);
      this.rider.place(cam.position, Math.atan2(-dir.x, -dir.z));
      this.rider.update(dt, speed01, !this.resting && speed01 > 0.35 ? 'dash' : null, this.phase, this.resting && speed01 < 0.2);
    }

    let alongCount = 0;
    for (const h of this.herd) if (h.mode === 'along') alongCount++;

    for (const h of this.herd) {
      const a = h.animal;
      const dx = a.root.position.x - cam.position.x;
      const dz = a.root.position.z - cam.position.z;
      const dist = Math.hypot(dx, dz);

      if (!h.fixed && h.mode !== 'along' && alongCount < 3 && dist < 11 && !this.resting) {
        h.mode = 'along';
        alongCount++;
      }

      if (h.mode === 'along') {
        const tx = cam.position.x + right.x * h.slotX + dir.x * h.slotZ;
        const tz = cam.position.z + right.z * h.slotX + dir.z * h.slotZ;
        const gx = tx - a.root.position.x;
        const gz = tz - a.root.position.z;
        const gap = Math.hypot(gx, gz);
        if (this.resting && gap < 2.2) {
          h.speed = damp(h.speed, 0, 3, dt);
          a.play('Eating', 0.45);
          a.pace = 1;
        } else {
          const wantSpeed = this.resting ? Math.min(3, gap) : Math.max(2, this.speed + clamp(gap - 1, -1.2, 3.2));
          h.speed = damp(h.speed, wantSpeed, 3, dt);
          const wantYaw = gap > 1.2 ? Math.atan2(gx, gz) : this.heading;
          const turn = Math.atan2(Math.sin(wantYaw - a.root.rotation.y), Math.cos(wantYaw - a.root.rotation.y));
          a.root.rotation.y += turn * Math.min(1, dt * 3.2);
          a.root.translateZ(h.speed * dt);
          a.play(h.speed > 2.2 ? 'Gallop' : 'Walk', 0.35);
          a.pace = h.speed > 2.2 ? 0.9 + h.speed * 0.05 : 0.8 + h.speed * 0.25;
        }
      } else if (h.mode === 'roam') {
        // the clip gallops in place; the model faces +z
        a.root.translateZ(dt * 4.2);
        a.root.rotation.y += dt * 0.05;
      }
      a.root.position.y = meadowHeight(a.root.position.x, a.root.position.z);
      a.update(dt);
    }
  }
}
