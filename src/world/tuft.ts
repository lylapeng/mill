import * as THREE from 'three';
import { WALK_RADIUS } from '../config';
import { winter } from '../season';
import { clamp, damp, mulberry32 } from '../util';

// A stray tuft of fresh grass (or dried winter straw) blown onto the edge of the mill path.
// Stopping beside it lets the animal bend down for a bite.

const BLADES = 18;
const MOTES = 8;

export class PathTuft {
  readonly group = new THREE.Group();
  /** angle on the mill circle where the tuft sits */
  angle = 0;
  private active = false;
  private scale = 0;
  private sway = new THREE.Group();
  private motes: THREE.Points;
  private moteMat: THREE.PointsMaterial;
  private basePos = new Float32Array(MOTES * 3);

  constructor() {
    const snowy = winter();
    const rand = mulberry32(41);
    const bladeGeo = new THREE.ConeGeometry(0.032, 0.34, 4);
    bladeGeo.translate(0, 0.17, 0);
    const bladeMat = new THREE.MeshStandardMaterial({
      color: snowy ? '#c9b382' : '#78a852',
      roughness: 0.85,
      flatShading: true,
    });
    const blades = new THREE.InstancedMesh(bladeGeo, bladeMat, BLADES);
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

    // a few gentle floating motes above the tuft
    const pos = new Float32Array(MOTES * 3);
    for (let i = 0; i < MOTES; i++) {
      const a = rand() * Math.PI * 2;
      const r = 0.08 + rand() * 0.22;
      pos[i * 3] = Math.cos(a) * r;
      pos[i * 3 + 1] = 0.18 + rand() * 0.45;
      pos[i * 3 + 2] = Math.sin(a) * r;
    }
    this.basePos.set(pos);
    const moteGeo = new THREE.BufferGeometry();
    moteGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.moteMat = new THREE.PointsMaterial({
      color: snowy ? '#f3e7cc' : '#f3d79a',
      size: 0.045,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
    });
    this.motes = new THREE.Points(moteGeo, this.moteMat);
    this.group.add(this.sway, this.motes);
    this.group.visible = false;
  }

  get shown() {
    return this.active;
  }

  /** Place the tuft slightly outside the animal's hooves so it sits cleanly in view. */
  spawn(angle: number) {
    this.angle = angle;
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

    const attr = this.motes.geometry.getAttribute('position') as THREE.BufferAttribute;
    const arr = attr.array as Float32Array;
    for (let i = 0; i < MOTES; i++) {
      const ph = time * 1.4 + i * 1.3;
      arr[i * 3] = this.basePos[i * 3] + Math.sin(ph) * 0.05;
      arr[i * 3 + 1] = this.basePos[i * 3 + 1] + ((time * 0.14 + i * 0.17) % 0.45);
      arr[i * 3 + 2] = this.basePos[i * 3 + 2] + Math.cos(ph * 0.9) * 0.05;
    }
    attr.needsUpdate = true;
    this.moteMat.opacity = 0.65 * this.scale;
  }
}
