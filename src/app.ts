import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { Sound } from './audio';
import { Freedom } from './freedom';
import { MillGame } from './game';
import type { Input } from './input';
import { loadMeta, loadRun, newRun, saveMeta, saveRun, type RunState } from './save';
import { formatJin, type GameUi, type LockedAnimal } from './ui-api';
import { ANIMALS, BASE_ANIMALS, TEXT, tierOf, type AnimalId } from './config';
import './world/flat-normals';
import { Yard } from './world/yard';
import { hasModel, silhouettes } from './world/models';
import { fitFov } from './util';
import { Director } from './music/director';
import { winter } from './season';

// The game as a whole: title → mill → grassland, shared by the web page and the mini game.
// The entry points own the canvas, the UI and the frame loop; models must be loaded first.

export class App {
  readonly yard: Yard;
  readonly sound = new Sound();
  /** background music: follows the scene and the player's stride */
  readonly music = new Director(this);
  game: MillGame | null = null;
  freedom: Freedom | null = null;
  private mode: 'title' | 'mill' | 'dream' | 'freedom' = 'title';
  private dream: { phase: 'in' | 'run' | 'out'; t: number } | null = null;

  /** which screen is up (background music picks its piece by it) */
  get screen() {
    return this.mode;
  }
  private meta = loadMeta();
  private portraits;
  /** null where float render targets are missing (some phones): no bloom, plain render */
  private composer: EffectComposer | null = null;
  private renderPass: RenderPass;
  private bloom: UnrealBloomPass;
  private time = 0;
  private titleAngle = 0;
  private titleRadius = 8;
  private size = { w: 1, h: 1, pr: 1 };
  /** what the title offers; an entry point can add to it (the stag) */
  roster: () => { animals: AnimalId[]; locked?: LockedAnimal; fresh?: AnimalId } = () => ({ animals: BASE_ANIMALS });

  constructor(
    private renderer: THREE.WebGLRenderer,
    private ui: GameUi,
    private input: Input,
  ) {
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    this.portraits = silhouettes(renderer, (Object.keys(ANIMALS) as AnimalId[]).filter(hasModel));
    const floatTargets = renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float');
    this.yard = new Yard(renderer, floatTargets);

    this.renderPass = new RenderPass(this.yard.scene, this.yard.camera);
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.2, 0.7, 0.82);
    // ease into the threshold instead of switching on at it: a hard threshold traces the
    // sky's brightness contour, which around a low sun drew a bell-shaped halo
    (this.bloom.highPassUniforms as Record<string, THREE.IUniform<number>>).smoothWidth.value = 0.35;
    if (floatTargets) {
      this.composer = new EffectComposer(renderer);
      this.composer.addPass(this.renderPass);
      this.composer.addPass(this.bloom);
      this.composer.addPass(new OutputPass());
    }

    input.on((intent) => {
      if (intent === 'mute') return this.toggleMute();
      if (this.mode === 'freedom' || (this.mode === 'dream' && this.dream?.phase === 'run')) {
        if (intent === 'dash' || intent === 'tap') this.freedom?.toggleRest();
        return;
      }
      const game = this.game;
      if (this.mode !== 'mill' || !game) return;
      if (intent === 'stepLeft') game.step('L');
      else if (intent === 'stepRight') game.step('R');
      else if (intent === 'dash') game.dashIntent();
      else if (intent === 'upgradeMill') game.upgrade('mill');
      else if (intent === 'upgradeScene') game.upgrade('scene');
    });
    ui.onUpgrade = (kind) => this.game?.upgrade(kind);
    ui.onMute = () => this.toggleMute();
    ui.onDash = () => this.game?.dashIntent();
  }

  /** CSS pixels and device pixel ratio. */
  resize(w: number, h: number, pr: number) {
    this.size = { w, h, pr };
    this.renderer.setPixelRatio(pr);
    // the mini game's canvas has no CSS style to size
    this.renderer.setSize(w, h, 'style' in this.renderer.domElement);
    this.composer?.setPixelRatio(pr);
    this.composer?.setSize(w, h);
    for (const cam of [this.yard.camera, this.freedom?.camera]) {
      if (!cam) continue;
      cam.aspect = w / h;
      cam.updateProjectionMatrix();
    }
    this.yard.setPixelRatio(pr);
    this.freedom?.setPixelRatio(pr);
  }

  /** Save now, e.g. because the page is being hidden. */
  suspend() {
    if (this.game) saveRun(this.game.run);
  }

  private toggleMute() {
    this.sound.start();
    this.ui.setMuted(this.sound.toggleMute());
  }

  showTitle() {
    this.mode = 'title';
    this.renderPass.scene = this.yard.scene;
    this.renderPass.camera = this.yard.camera;
    const run = loadRun();
    this.yard.setSceneLevel(run?.sceneLevel ?? 1, true);
    this.yard.setMillLevel(run?.millLevel ?? 1, true);
    // bigger mills need a wider shot to stay clear of the title
    this.titleRadius = 8 + tierOf(run?.millLevel ?? 1) * 1.1;
    this.ui.showHud(false);
    this.offerTitle();
  }

  /** The roster changed (the stag is on offer now): show it, if the title is up. */
  refreshTitle() {
    if (this.mode === 'title') this.offerTitle();
  }

  private offerTitle() {
    const run = loadRun();
    let offer = this.roster();
    // at Christmas the stag comes to everyone, without asking anything of them
    if (winter() && hasModel('stag') && !offer.animals.includes('stag'))
      offer = { animals: [...offer.animals, 'stag'], fresh: 'stag' };
    this.ui.showTitle({
      portraits: this.portraits,
      ...offer,
      current: run?.animal ?? null,
      freed: this.meta.freed,
      onPick: (a) => this.startRun(newRun(a)),
      onContinue: () => run && this.startRun(run),
    });
  }

  startRun(run: RunState) {
    this.sound.start();
    this.ui.hideTitle();
    this.ui.showHud(true);
    this.game?.dispose();
    this.dream = null;
    // previously freed animals leave a faint head start on the rope for subsequent runs
    if (run.playTime === 0 && (run.ropeWear ?? 0) === 0 && this.meta.freed.length > 0) {
      run.ropeWear = Math.min(0.18, this.meta.freed.length * 0.06);
    }
    this.game = new MillGame(
      this.yard,
      this.ui,
      this.sound,
      this.input,
      run,
      (r) => this.reachFreedom(r),
      this.meta.freed,
      () => this.enterDaydream(),
    );
    this.mode = 'mill';
    saveRun(run);
  }

  /** Step briefly into a 15-second misty grassland daydream without resetting the current run. */
  enterDaydream() {
    if (this.mode !== 'mill' || !this.game) return;
    this.mode = 'dream';
    this.dream = { phase: 'in', t: 0 };
    this.ui.prompt(false);
    this.ui.cue('');
    this.ui.mirageHint(0, 0);
    this.ui.flash(true, 1.1);
  }

  reachFreedom(run: RunState) {
    this.meta = { freed: [...this.meta.freed, run.animal] };
    saveMeta(this.meta);
    saveRun(null);
    // the screen is white now; swap worlds underneath
    this.freedom ??= new Freedom(this.input, this.sound);
    this.freedom.start(run.animal, this.meta.freed.slice(0, -1));
    this.resize(this.size.w, this.size.h, this.size.pr);
    this.game?.dispose();
    this.game = null;
    this.mode = 'freedom';
    this.renderPass.scene = this.freedom.scene;
    this.renderPass.camera = this.freedom.camera;
    this.ui.showHud(false);
    this.ui.flash(false, 3);
    this.sound.freedomTheme();
    this.ui.showEnding({
      animal: run.animal,
      stats: [
        { value: String(run.laps), label: TEXT.ui.laps },
        { value: formatJin(run.flour), label: TEXT.ui.jinOfFlour },
        { value: String(run.mirageSeen), label: TEXT.ui.mirages },
        { value: String(Math.max(1, Math.round(run.playTime / 60))), label: TEXT.ui.minutes },
      ],
      onAgain: () => {
        this.ui.flash(true, 1.2);
        setTimeout(() => {
          this.ui.hideEnding();
          this.showTitle();
          this.ui.flash(false, 1.6);
        }, 1300);
      },
    });
  }

  /** Advance by `dt` seconds and draw. */
  frame(dt: number) {
    this.time += dt;
    this.music.update(dt);
    const time = this.time;
    if (this.mode === 'dream' && this.dream && this.game) {
      this.dream.t += dt;
      if (this.dream.phase === 'in') {
        this.yard.update(dt, time);
        this.bloom.strength = this.yard.bloom;
        this.renderer.toneMappingExposure = this.yard.exposure;
        if (this.dream.t >= 1.1) {
          this.freedom ??= new Freedom(this.input, this.sound);
          this.freedom.start(this.game.run.animal, this.meta.freed, true);
          this.resize(this.size.w, this.size.h, this.size.pr);
          this.renderPass.scene = this.freedom.scene;
          this.renderPass.camera = this.freedom.camera;
          this.ui.showHud(false);
          this.ui.flash(false, 1.6);
          this.dream = { phase: 'run', t: 0 };
        }
      } else if (this.dream.phase === 'run' && this.freedom) {
        this.freedom.update(dt, time);
        this.sound.ambience(0, 4, false, dt, 4);
        this.bloom.strength = this.freedom.bloom;
        this.renderer.toneMappingExposure = this.freedom.exposure;
        if (this.dream.t >= 15) {
          this.ui.flash(true, 1.3);
          this.dream = { phase: 'out', t: 0 };
        }
      } else if (this.dream.phase === 'out' && this.freedom) {
        this.freedom.update(dt, time);
        this.sound.ambience(0.45, 2, false, dt, tierOf(this.game.run.millLevel));
        this.bloom.strength = this.freedom.bloom;
        this.renderer.toneMappingExposure = this.freedom.exposure;
        if (this.dream.t >= 1.3) {
          this.renderPass.scene = this.yard.scene;
          this.renderPass.camera = this.yard.camera;
          this.mode = 'mill';
          this.dream = null;
          this.ui.showHud(true);
          this.ui.flash(false, 1.6);
          this.game.wakeFromDream();
        }
      }
    } else if (this.mode === 'freedom' && this.freedom) {
      this.freedom.update(dt, time);
      this.bloom.strength = this.freedom.bloom;
      this.renderer.toneMappingExposure = this.freedom.exposure;
    } else {
      const yard = this.yard;
      if (this.mode === 'title') {
        // slow orbit around the empty mill, framed in the clear band between title and cards
        const cam = yard.camera;
        this.titleAngle += dt * 0.04;
        const r = this.titleRadius * (cam.aspect < 1 ? 1.25 : 1);
        cam.position.set(Math.cos(this.titleAngle) * r, 2.9, Math.sin(this.titleAngle) * r);
        cam.up.set(0, 1, 0);
        cam.lookAt(0, 0.45 + (this.titleRadius - 8) * 0.12, 0);
        const fov = fitFov(70, cam.aspect);
        if (cam.fov !== fov) {
          cam.fov = fov;
          cam.updateProjectionMatrix();
        }
        yard.mill.update(dt, time, time * 0.15);
      } else {
        this.game?.update(dt, time);
      }
      yard.update(dt, time);
      this.bloom.strength = yard.bloom;
      this.renderer.toneMappingExposure = yard.exposure;
    }
    if (this.composer) this.composer.render();
    else this.renderer.render(this.renderPass.scene, this.renderPass.camera);
  }
}
