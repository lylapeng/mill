import * as THREE from 'three';
import {
  ANIMALS, ECONOMY, LEVELS_PER_TIER, MAX_LEVEL, MILL_TIERS, MIRAGE, RHYTHM, SCENE_TIERS, TEXT, WALK_RADIUS,
  WINTER_SCENE_LINES, WINTER_SCENE_TIERS,
  BIRD, birdStage, fill, freedomChance, millCost, sceneCost, tierOf, yieldPerLap, type AnimalDef, type AnimalId,
} from './config';
import type { Sound } from './audio';
import type { Input } from './input';
import { platform } from './platform';
import { saveRun, type RunState } from './save';
import type { GameUi, UpgradeInfo } from './ui-api';
import { BirdVisit } from './world/bird/visit';
import { CompanionVisit } from './world/companion';
import { Rider } from './world/models';
import { PathTuft } from './world/tuft';
import type { Yard } from './world/yard';
import { clamp, damp, fitFov, smoothstep } from './util';
import { winter } from './season';
import { isDawn, isDusk, isMist, isNight, isRain, isWind } from './atmosphere';

const sceneTiers = () => (winter() ? WINTER_SCENE_TIERS : SCENE_TIERS);

// The mill loop: step in rhythm, walk the circle, grind flour, upgrade,
// and every so often run toward the grassland on the horizon.

type MirageState = 'locked' | 'waiting' | 'showing';

interface Dash {
  phase: 'out' | 'tug' | 'back' | 'free';
  t: number;
  dir: THREE.Vector3;
  from: THREE.Vector3;
  strain: number;
  peakStrain: number;
  pulls: number;
  lastPullSide: 'L' | 'R' | null;
  lastPullAt: number;
  wearBefore: number;
  wearAfter: number;
  oxSteady: boolean;
  horseSprint: boolean;
}

const DASH_OUT = 0.95;
const DASH_TUG = 2.6;
const DASH_BACK = 1.9;
const DASH_FREE = 1.65;
const ROPE = 2.6;
/** resting head turn: the edge of the mill is just in view */
const HEAD_YAW = 0.3;
/** looking straight at the mill */
const MILL_YAW = 1.3;
/** as far round as the head goes to watch a bird on the beam */
const BIRD_YAW = 1.9;
const TUFT_UNLOCK_SCENE = 2;
/**
 * Galloping scales push and drag alike: the same average speed, half the lurch on each step.
 * At full strength the quick steps shook the whole view (seen on an iPhone 16, 2026-11-24).
 */
const GALLOP_GLIDE = 0.5;

const angleDiff = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

export class MillGame {
  readonly animal: AnimalDef;
  private rider: Rider;
  readonly bird: BirdVisit;
  readonly companion = new CompanionVisit();
  private tuft = new PathTuft();
  private speed = 0;
  private combo = 0;
  private lastSide: 'L' | 'R' | null = null;
  private lastStepAt = 0;
  private lastInterval = 0;
  private walkPhase = 0;
  private bob = 0;
  private shake = 0;
  /** head turn toward the mill (radians, positive = inward) */
  private yaw = HEAD_YAW;
  private glance = 0;
  /** flour ground since the last lap closed */
  private lapFlour = 0;

  private mirageState: MirageState = 'locked';
  private mirageTimer = 0;
  private mirageT = 0;
  private promptShown = false;
  private dash: Dash | null = null;
  private saveTimer = 5;
  private done = false;

  /** path grass tuft & grazing state */
  private tuftTimer = 26;
  private tuftSpawnAngle = 0;
  private tuftStopT = 0;
  private grazeT = 0;
  private grazeBuff = 0;
  /** bird interaction state */
  private birdScaredTipped = false;
  /** animal-specific feel state */
  private horseGallop = false;
  /** eases 0 → 1 into the gallop, so the view never switches gait in one frame */
  private gallopMix = 0;
  /** recent step interval, smoothed: one uneven step must not end (or start) the gallop */
  private stride = 0;
  private donkeyTimer = 30;
  private donkeyStubborn = 0;
  private donkeyWait = 0;
  private stubbornCharge = 0;
  /** bronze mill gear beat window & steam/star mill auto-glide */
  private gearWindow = 0;
  private gearBeatIndex = -1;
  private steamCharge = 0;
  private steamGlide = 0;
  /** returning freed companion state */
  private companionTimer = 70;
  private companionSlowT = 0;
  /** daydream prompt state (only for players who have reached freedom at least once) */
  private dreamTimer = 55;
  private dreamPromptT = 0;
  /** quiet arrival toast describing today's yard atmosphere */
  private arrivalTimer = 2.2;
  private arrivalShown = false;

  private tmpLook = new THREE.Vector3();
  private tmpPos = new THREE.Vector3();

  constructor(
    private yard: Yard,
    private ui: GameUi,
    private sound: Sound,
    private input: Input,
    readonly run: RunState,
    private onFreedom: (run: RunState) => void,
    private freed: AnimalId[] = [],
    private onDaydream?: () => void,
  ) {
    this.animal = ANIMALS[run.animal];
    this.rider = new Rider(run.animal);
    yard.scene.add(this.rider.group);
    this.bird = new BirdVisit(this.sound);
    this.bird.onLeave = (result, sp) => {
      if (result === 'scared') {
        if (!this.birdScaredTipped) {
          this.birdScaredTipped = true;
          this.ui.toast(TEXT.birdScared, 3);
        }
      } else if (result === 'gift') {
        this.run.birdGifts = (this.run.birdGifts ?? 0) + 1;
        if (this.mirageState === 'waiting') this.mirageTimer = Math.max(4, this.mirageTimer - 18);
        const name = TEXT.birdNames[sp] ?? '小鸟';
        if (this.animal.id === 'stag') {
          this.run.ropeWear = clamp((this.run.ropeWear ?? 0) + 0.045);
          this.sound.ropeLoosen();
          this.ui.toast(fill(TEXT.stagBirdLoosen, { bird: name }), 3.8);
        } else {
          this.ui.toast(fill(TEXT.birdSang, { bird: name }), 3.6);
        }
        saveRun(this.run);
      }
    };
    this.companion.onLeave = (angle, loosened) => {
      if (!this.tuft.shown && this.grazeT <= 0 && (!loosened || Math.random() < 0.5)) {
        this.tuftSpawnAngle = this.run.angle;
        this.tuft.spawn(angle, 'hay');
        this.tuftStopT = 0;
        this.ui.toast(TEXT.companionHay, 3.4);
      }
    };
    yard.scene.add(this.bird.group);
    yard.scene.add(this.companion.group);
    yard.scene.add(this.tuft.group);
    yard.setMillLevel(run.millLevel, true);
    yard.setSceneLevel(run.sceneLevel, true);
    if (run.sceneLevel >= MIRAGE.unlockSceneLevel) this.unlockMirage();
    yard.mirage.opacity = 0;
    this.refreshHud();
    this.placeCamera(0);
  }

  dispose() {
    this.rider.dispose();
    this.companion.clear();
    this.yard.scene.remove(this.bird.group);
    this.yard.scene.remove(this.companion.group);
    this.yard.scene.remove(this.tuft.group);
    this.yard.mirage.opacity = 0;
    this.ui.prompt(false);
    this.ui.rope(false, 0, 0);
    this.ui.cue('');
    this.ui.mirageHint(0, 0);
  }

  // ── input ────────────────────────────────────────────────────────────

  step(side: 'L' | 'R') {
    if (this.done) return;
    if (this.dash) {
      if (this.dash.phase === 'tug') this.tugPull(side);
      return;
    }
    // stepping interrupts grazing immediately so the controls stay responsive
    if (this.grazeT > 0) this.grazeT = 0;

    const now = platform.now();
    const interval = now - this.lastStepAt;
    if (side === this.lastSide && interval < 0.6) {
      this.speed *= RHYTHM.stumbleKeep;
      this.combo = 0;
      this.horseGallop = false;
      this.lastInterval = 0;
      this.lastStepAt = now;
      this.shake = 0.5;
      this.sound.stumble();
      this.sound.cadence(0, 0);
      this.ui.stumble();
      return;
    }
    // horse gallop narrows the rhythm window slightly; grazing and the star mill widen it
    const millTier = tierOf(this.run.millLevel);
    const tol = (this.horseGallop ? 0.24 : RHYTHM.tolerance) + (this.grazeBuff > 0 ? 0.08 : 0) + (millTier >= 4 ? 0.08 : 0);
    if (interval > RHYTHM.maxInterval && this.steamGlide <= 0) this.combo = 0;
    else if (this.lastInterval > 0 && Math.abs(interval - this.lastInterval) / this.lastInterval < tol)
      this.combo = Math.min(RHYTHM.maxCombo, this.combo + 1);
    else if (this.steamGlide <= 0) this.combo = Math.max(0, this.combo - 2);
    this.lastInterval = interval < RHYTHM.maxInterval ? interval : 0;
    this.lastStepAt = now;
    this.lastSide = side;

    // bronze mill: stepping on the gear engagement beat grinds a pinch of extra fine flour
    if (millTier === 2 && this.gearWindow > 0) {
      this.gearWindow = 0;
      this.combo = Math.min(RHYTHM.maxCombo, this.combo + 1);
      const bonusFlour = yieldPerLap(this.run.millLevel) * this.animal.strength * 0.08;
      this.run.flour += bonusFlour;
      this.lapFlour += bonusFlour;
      this.sound.gearChime();
    }
    // steam & star mills: steady steps build boiler pressure toward a free glide
    if (millTier >= 3 && this.steamGlide <= 0 && this.combo >= 6) {
      this.steamCharge = Math.min(1, this.steamCharge + 0.025);
    }

    this.stride = interval > RHYTHM.maxInterval ? 0 : this.stride ? this.stride + (interval - this.stride) * 0.3 : interval;
    // harder to enter than to leave: a hand wavering around one threshold flipped it every second or so
    this.horseGallop =
      this.animal.id === 'horse' && this.stride > 0 &&
      (this.horseGallop ? this.combo >= 6 && this.stride < 0.54 : this.combo >= 10 && this.stride < 0.47);
    const grazeMult = this.grazeBuff > 0 ? 1.12 : 1;
    // pushing the donkey while it is looking out slows it a bit, without stumbling
    const stubbornMult = this.donkeyStubborn > 0 ? 0.55 : 1;
    const power = this.animal.stepPower * (1 + this.combo * RHYTHM.bonusPerCombo) * grazeMult * stubbornMult * (this.horseGallop ? GALLOP_GLIDE : 1);
    this.speed = Math.min(this.maxSpeed(), this.speed + power);
    this.bob = 1;
    this.sound.step(this.animal.id === 'ox' ? 1 : this.animal.id === 'horse' ? 0.75 : 0.6, tierOf(this.run.millLevel));
    this.sound.cadence(interval, this.combo / RHYTHM.maxCombo);
    this.ui.step(side, this.combo / RHYTHM.maxCombo);
  }

  dashIntent() {
    if (this.done) return;
    if (this.dash) {
      if (this.dash.phase === 'tug') this.tugPull(this.dash.lastPullSide === 'L' ? 'R' : 'L');
      return;
    }
    if (!this.promptShown) {
      if (this.dreamPromptT > 0 && this.onDaydream) {
        this.dreamPromptT = 0;
        this.dreamTimer = 115 + Math.random() * 50;
        this.ui.prompt(false);
        this.ui.cue('');
        this.onDaydream();
      }
      return;
    }
    if (this.dreamPromptT > 0) this.dreamPromptT = 0;
    const cam = this.yard.camera;
    const dir = this.yard.mirage.group.position.clone().sub(cam.position).setY(0).normalize();
    const wear = clamp(this.run.ropeWear ?? 0);
    const oxSteady = this.animal.id === 'ox' && this.combo >= 14;
    const horseSprint = (this.animal.id === 'horse' && this.horseGallop) || this.steamGlide > 0;
    this.dash = {
      phase: 'out',
      t: 0,
      dir,
      from: cam.position.clone(),
      strain: 0,
      peakStrain: 0,
      pulls: 0,
      lastPullSide: null,
      lastPullAt: 0,
      wearBefore: wear,
      wearAfter: wear,
      oxSteady,
      horseSprint,
    };
    this.steamGlide = 0;
    this.grazeT = 0;
    this.donkeyStubborn = 0;
    this.ui.prompt(false);
    this.ui.cue('');
    this.ui.mirageHint(0, 0);
    this.promptShown = false;
    this.sound.step(1.2);
  }

  private tugPull(side: 'L' | 'R') {
    const d = this.dash;
    if (!d || d.phase !== 'tug') return;
    const now = platform.now();
    if (now - d.lastPullAt < 0.08) return;
    const alternating = d.lastPullSide === null || d.lastPullSide !== side;
    const bonus = 1 + this.stubbornCharge * 0.12 + (this.grazeBuff > 0 ? 0.1 : 0);
    const gain = (alternating ? 0.14 : 0.07) * bonus;
    d.strain = clamp(d.strain + gain);
    d.peakStrain = Math.max(d.peakStrain, d.strain);
    d.pulls++;
    d.lastPullSide = side;
    d.lastPullAt = now;
    this.shake = Math.max(this.shake, 0.35 + d.strain * 0.45);
    this.sound.ropeStrain(d.strain);
    this.ui.step(side, d.strain);
    // if the rope is already worn to the edge and the player pulls hard, snap immediately
    if (d.wearBefore + this.tugWearGain(d.peakStrain) >= 1 && d.strain >= 0.45) {
      this.run.ropeWear = 1;
      this.stubbornCharge = 0;
      this.enterFreeDash(d);
    }
  }

  private tugWearGain(peakStrain: number) {
    const sceneBonus = 0.0025 * Math.max(0, this.run.sceneLevel - MIRAGE.unlockSceneLevel);
    const donkeyBonus = this.animal.id === 'donkey' ? 0.012 : 0;
    const chargeBonus = this.stubbornCharge * 0.015;
    const animalBonus = (this.dash?.oxSteady ? 0.012 : 0) + (this.dash?.horseSprint ? 0.012 : 0);
    return 0.032 + sceneBonus + 0.045 * peakStrain + donkeyBonus + chargeBonus + animalBonus;
  }

  private enterFreeDash(d: Dash) {
    d.phase = 'free';
    d.t = 0;
    this.ui.rope(false, 0, 1);
    this.sound.snap();
    this.ui.toast(TEXT.snap, 2.2);
    this.ui.flash(true, DASH_FREE);
  }

  upgrade(kind: 'mill' | 'scene') {
    if (this.done) return;
    const level = kind === 'mill' ? this.run.millLevel : this.run.sceneLevel;
    if (level >= MAX_LEVEL) return;
    const cost = kind === 'mill' ? millCost(level) : sceneCost(level);
    if (this.run.flour < cost) {
      this.ui.denied(kind);
      return;
    }
    this.run.flour -= cost;
    const next = level + 1;
    const tierUp = tierOf(next) !== tierOf(level);
    if (kind === 'mill') {
      this.run.millLevel = next;
      this.yard.setMillLevel(next);
      this.glance = tierUp ? 3.2 : 1.6;
      if (tierUp) this.ui.tier('mill', tierOf(next), MILL_TIERS[tierOf(next)], TEXT.millTierLines[tierOf(next)]);
    } else {
      this.run.sceneLevel = next;
      this.yard.setSceneLevel(next);
      if (tierUp) this.ui.tier('scene', tierOf(next), sceneTiers()[tierOf(next)], (winter() ? WINTER_SCENE_LINES : TEXT.sceneTierLines)[tierOf(next)]);
      if (next === MIRAGE.unlockSceneLevel) {
        this.unlockMirage();
        this.ui.toast(TEXT.mirageUnlock);
      }
    }
    this.sound.upgrade(tierUp);
    this.refreshHud();
    saveRun(this.run);
  }

  // ── simulation ───────────────────────────────────────────────────────

  private maxSpeed() {
    return (
      this.animal.maxSpeed *
      (1 + ECONOMY.speedPerMillLevel * (this.run.millLevel - 1)) *
      (1 + this.combo * 0.01) *
      (this.horseGallop ? 1.24 : 1)
    );
  }

  /** Called by App when the 15-second misty grassland daydream fades back to the mill. */
  wakeFromDream() {
    this.lastStepAt = platform.now();
    this.grazeBuff = Math.max(this.grazeBuff, 16);
    this.run.ropeWear = clamp((this.run.ropeWear ?? 0) + 0.025);
    this.sound.ropeLoosen();
    this.ui.toast(TEXT.dreamWake, 3.6);
    this.refreshHud();
    saveRun(this.run);
  }

  private unlockMirage() {
    if (this.mirageState !== 'locked') return;
    this.mirageState = 'waiting';
    this.mirageTimer = MIRAGE.firstDelay;
  }

  private mirageInterval() {
    const base = MIRAGE.baseInterval - MIRAGE.intervalPerSceneLevel * (this.run.sceneLevel - MIRAGE.unlockSceneLevel);
    const stagMult = this.animal.id === 'stag' ? 0.85 : 1;
    return Math.max(MIRAGE.minInterval, base) * stagMult * (0.8 + Math.random() * 0.4);
  }

  private clarity() {
    const wear = clamp(this.run.ropeWear ?? 0);
    const failRatio = this.run.mirageFails / MIRAGE.guaranteeAfterFails;
    const gift = (this.run.birdGifts ?? 0) * 0.04 + (this.grazeBuff > 0 ? 0.08 : 0);
    return 0.12 + 0.88 * clamp(Math.max(wear, failRatio) + gift);
  }

  update(dt: number, time: number) {
    if (this.done) return;
    this.run.playTime += dt;
    if (this.grazeBuff > 0) this.grazeBuff = Math.max(0, this.grazeBuff - dt);

    if (this.dash) this.updateDash(dt);
    else this.walk(dt);
    if (this.done) return;

    this.updateMirage(dt);
    this.updateDaydream(dt);
    this.updateTuft(dt, time);
    this.updateCompanion(dt);
    this.updateDonkey(dt);
    this.updateCue();

    const speed01 = clamp(this.speed / this.animal.maxSpeed);
    this.rider.update(dt, speed01, this.dash ? 'dash' : this.horseGallop ? 'gallop' : null, this.walkPhase, this.grazeT > 0);
    this.yard.mill.update(dt, time, this.run.angle);
    this.bird.update(
      dt, this.yard.mill, birdStage(this.run.sceneLevel, this.run.millLevel), this.run.angle, this.yaw,
      this.dash !== null || this.mirageState === 'showing' || this.companion.active,
      speed01,
      this.animal.id === 'stag',
    );
    if (!this.arrivalShown && !this.dash) {
      this.arrivalTimer -= dt;
      if (this.arrivalTimer <= 0) {
        this.arrivalShown = true;
        this.ui.toast(this.arrivalLine(), 4.2);
      }
    }
    this.sound.ambience(
      speed01, Math.min(4, (this.run.sceneLevel - 1) / 4),
      this.run.sceneLevel >= BIRD.nearSceneLevel, dt,
      tierOf(this.run.millLevel),
    );

    this.saveTimer -= dt;
    if (this.saveTimer <= 0) {
      this.saveTimer = 5;
      saveRun(this.run);
    }
  }

  private walk(dt: number) {
    if (this.grazeT > 0) this.grazeT = Math.max(0, this.grazeT - dt);
    if (this.gearWindow > 0) this.gearWindow = Math.max(0, this.gearWindow - dt);
    if (this.steamGlide > 0) this.steamGlide = Math.max(0, this.steamGlide - dt);

    const tier = tierOf(this.run.millLevel);
    const assistTier = Math.max(0, tier - 2); // steam and star tiers help push
    const baseFloor = this.maxSpeed() * ECONOMY.autoAssistPerTier * assistTier * 2;
    const glideFloor = this.steamGlide > 0 ? this.maxSpeed() * 0.88 : 0;
    const floor = this.grazeT > 0 ? 0 : Math.max(baseFloor, glideFloor);
    // ox enters a steady low-drag glide once its rhythm settles
    const oxGlide = this.animal.id === 'ox' && this.combo >= 14;
    const drag = this.grazeT > 0 ? 6 : this.animal.drag * (oxGlide ? 0.45 : 1) * (this.donkeyStubborn > 0 ? 1.35 : 1) * (this.horseGallop ? GALLOP_GLIDE : 1);
    this.speed *= Math.exp(-drag * dt);
    if (this.speed < floor) this.speed = damp(this.speed, floor, this.steamGlide > 0 ? 4 : 1.5, dt);

    const dTheta = (this.speed * dt) / WALK_RADIUS;
    const before = Math.floor(this.run.angle / (Math.PI * 2));
    this.run.angle += dTheta;
    const after = Math.floor(this.run.angle / (Math.PI * 2));
    const gained = (yieldPerLap(this.run.millLevel) * this.animal.strength * dTheta) / (Math.PI * 2);
    this.run.flour += gained;
    this.lapFlour += gained;
    if (after > before) {
      this.run.laps += after - before;
      this.ui.lapGain(this.lapFlour);
      this.lapFlour = 0;
    }

    // bronze mill: four gear teeth engage per lap
    if (tier === 2 && this.speed > 0.25 && this.grazeT <= 0) {
      const beat = Math.floor(this.run.angle / (Math.PI / 2));
      if (this.gearBeatIndex >= 0 && beat > this.gearBeatIndex) {
        this.gearWindow = 0.42;
        this.sound.gearTick();
      }
      this.gearBeatIndex = beat;
    } else {
      this.gearBeatIndex = -1;
    }

    // steam & star mills: steady walking fills boiler pressure, then triggers a free glide
    if (tier >= 3 && this.steamGlide <= 0 && this.grazeT <= 0) {
      if (this.combo >= 6 && this.speed > 0.4) {
        this.steamCharge = Math.min(1, this.steamCharge + dt * 0.032);
        if (this.steamCharge >= 1) {
          this.steamCharge = 0;
          this.steamGlide = tier >= 4 ? 6.0 : 5.2;
          this.sound.steamRelease();
        }
      } else {
        this.steamCharge = Math.max(0, this.steamCharge - dt * 0.04);
      }
    }

    // letting go ends the gallop at once: the horse still stops fast (unless on steam glide)
    if (this.horseGallop && this.steamGlide <= 0 && platform.now() - this.lastStepAt > 0.75) this.horseGallop = false;
    this.gallopMix = damp(this.gallopMix, this.horseGallop ? 1 : 0, 3, dt);

    // the cadence fades if you stop (preserved during a steam/star glide)
    if (this.steamGlide <= 0 && platform.now() - this.lastStepAt > RHYTHM.maxInterval * 1.5 && this.combo > 0) {
      this.combo = 0;
      this.horseGallop = false;
      this.ui.cadence(0);
    }

    this.walkPhase += this.speed * dt * (3.4 - 0.8 * this.gallopMix);
    this.bob = damp(this.bob, 0, 6, dt);
    this.placeCamera(dt);
    this.refreshHud();
  }

  private updateTuft(dt: number, time: number) {
    this.tuft.update(dt, time);
    if (this.dash) return;

    if (!this.tuft.shown) {
      if (this.grazeT > 0 || this.run.sceneLevel < TUFT_UNLOCK_SCENE) return;
      this.tuftTimer -= dt * (isRain() ? 1.3 : 1);
      if (this.tuftTimer <= 0 && this.mirageState !== 'showing') {
        this.tuftSpawnAngle = this.run.angle;
        this.tuft.spawn(this.run.angle + 1.45, 'grass');
        this.tuftStopT = 0;
      }
      return;
    }

    // blown away if ignored for two full laps
    if (this.grazeT <= 0 && this.run.angle - this.tuftSpawnAngle > Math.PI * 4.2) {
      this.tuft.clear();
      this.tuftTimer = 48 + Math.random() * 34;
      return;
    }

    if (this.grazeT > 0) {
      // finish eating the tuft halfway through the grazing animation
      if (this.grazeT < 0.7) this.tuft.clear();
      return;
    }

    const near = Math.abs(angleDiff(this.run.angle, this.tuft.angle)) < 0.55;
    const resting = platform.now() - this.lastStepAt >= 0.45;
    if (near && resting) {
      this.tuftStopT += dt;
      if (this.tuftStopT >= 0.25) {
        this.tuftStopT = 0;
        this.grazeT = 1.85;
        const isHay = this.tuft.kind === 'hay';
        this.grazeBuff = isHay ? 26 : 18;
        this.tuftTimer = 48 + Math.random() * 34;
        this.run.tuftsEaten = (this.run.tuftsEaten ?? 0) + 1;
        this.sound.graze();
        this.ui.toast(isHay ? TEXT.hayEaten : TEXT.tuftEaten, 3.4);
        saveRun(this.run);
      }
    } else {
      this.tuftStopT = Math.max(0, this.tuftStopT - dt * 2);
    }
  }

  private updateCompanion(dt: number) {
    this.companion.update(dt, this.run.angle);
    if (this.dash) return;

    if (!this.companion.active) {
      if (!this.freed.length || this.mirageState === 'showing' || this.speed < 0.25) return;
      this.companionTimer -= dt;
      if (this.companionTimer <= 0) {
        const kind = this.companion.pickKind(this.freed, this.animal.id);
        if (kind) {
          // appear far enough ahead that the player, at today's pace, is walking toward it just as it
          // reaches the fence (~4.5 s from the mist; it ends ~0.15 rad short of where it spawned).
          // A fixed ~1.2 rad lead had a steady walker pass it before it arrived, so it was only ever behind.
          const lead = (this.speed / WALK_RADIUS) * 4.45 + 0.85 + (Math.random() - 0.5) * 0.3;
          const angle = this.run.angle + clamp(lead, 1.05, 4.6);
          this.companion.spawn(angle, kind);
          this.companionSlowT = 0;
          this.ui.toast(fill(TEXT.companionArrive, { name: ANIMALS[kind].name }), 3.6);
        }
        // more frequent when multiple animals have already reached the grassland
        const base = Math.max(95, 145 - this.freed.length * 10);
        this.companionTimer = base + Math.random() * 50;
      }
      return;
    }

    if (this.companion.watching && !this.companion.loosened) {
      const near = Math.abs(angleDiff(this.run.angle, this.companion.angle)) < 0.7;
      const slow = this.speed < this.maxSpeed() * 0.48;
      if (near && slow) {
        this.companionSlowT += dt;
        if (this.companionSlowT >= 0.55) {
          this.companion.loosened = true;
          this.companionSlowT = 0;
          this.run.ropeWear = clamp((this.run.ropeWear ?? 0) + 0.045);
          this.sound.ropeLoosen();
          this.ui.toast(TEXT.companionLoosen, 3.6);
          saveRun(this.run);
        }
      } else {
        this.companionSlowT = Math.max(0, this.companionSlowT - dt * 1.5);
      }
    }
  }

  private updateDonkey(dt: number) {
    if (this.animal.id !== 'donkey' || this.dash || this.grazeT > 0) return;
    if (this.donkeyStubborn > 0) {
      this.donkeyStubborn -= dt;
      if (this.speed < 0.32) {
        this.donkeyWait += dt;
        if (this.donkeyWait >= 0.85) {
          this.donkeyStubborn = 0;
          this.donkeyWait = 0;
          this.donkeyTimer = 32 + Math.random() * 18;
          this.stubbornCharge = Math.min(3, this.stubbornCharge + 1);
          this.run.ropeWear = clamp((this.run.ropeWear ?? 0) + 0.02);
          this.ui.toast(TEXT.donkeyCharged, 3);
          saveRun(this.run);
        }
      } else {
        this.donkeyWait = Math.max(0, this.donkeyWait - dt);
      }
      if (this.donkeyStubborn <= 0) this.donkeyTimer = 32 + Math.random() * 18;
      return;
    }
    if (this.speed > 0.35 && this.mirageState !== 'showing') {
      this.donkeyTimer -= dt;
      if (this.donkeyTimer <= 0) {
        this.donkeyStubborn = 3.8;
        this.donkeyWait = 0;
      }
    }
  }

  private arrivalLine() {
    const a = TEXT.atmosphere;
    if (isRain()) return winter() ? a.snowFlurry : a.rain;
    if (isMist()) return a.mist;
    if (isWind()) return a.wind;
    if (isNight()) return this.run.sceneLevel >= 4 ? a.nightLamp : a.night;
    if (isDawn()) return a.dawn;
    if (isDusk()) return a.dusk;
    return a.afternoon;
  }

  private updateCue() {
    if (this.dash || this.promptShown) {
      this.ui.cue('');
      return;
    }
    const nearTuft = this.tuft.shown && this.grazeT <= 0 && Math.abs(angleDiff(this.run.angle, this.tuft.angle)) < 0.55;
    if (nearTuft) return this.ui.cue(this.tuft.kind === 'hay' ? TEXT.hayCue : TEXT.tuftCue);
    const nearCompanion = this.companion.watching && !this.companion.loosened && Math.abs(angleDiff(this.run.angle, this.companion.angle)) < 0.7;
    if (nearCompanion) return this.ui.cue(TEXT.companionCue);
    if (this.donkeyStubborn > 0) return this.ui.cue(TEXT.donkeyStubbornCue);
    const speed01 = clamp(this.speed / this.animal.maxSpeed);
    if (this.bird.perched && this.animal.id !== 'stag' && speed01 > 0.45) return this.ui.cue(TEXT.birdQuietCue);
    if (this.steamGlide > 0) return this.ui.cue(tierOf(this.run.millLevel) >= 4 ? TEXT.starGlideCue : TEXT.steamGlideCue);
    if (this.gearWindow > 0 && tierOf(this.run.millLevel) === 2) return this.ui.cue(TEXT.gearCue);
    if (this.horseGallop) return this.ui.cue(TEXT.horseGallopCue);
    if (this.animal.id === 'ox' && this.combo >= 14) return this.ui.cue(TEXT.oxGlideCue);
    this.ui.cue('');
  }

  private placeCamera(dt: number) {
    const cam = this.yard.camera;
    const a = this.run.angle;
    const moving = clamp(this.speed / 0.6);
    const grazeDip = this.grazeT > 0 ? Math.sin(clamp(this.grazeT / 1.85) * Math.PI) * 0.22 : 0;
    const bobY = Math.sin(this.walkPhase * 2) * 0.03 * moving * (1 - 0.5 * this.gallopMix) - this.bob * 0.025 * (1 - 0.6 * this.gallopMix) - grazeDip;
    this.shake = damp(this.shake, 0, 5, dt);
    cam.position.set(
      Math.cos(a) * WALK_RADIUS,
      this.rider.eyeHeight + bobY,
      Math.sin(a) * WALK_RADIUS,
    );
    // forward along the circle; the mouse (or a fresh upgrade) turns the head toward the mill
    this.glance = Math.max(0, this.glance - dt);
    const lx = this.input.lookX;
    const mouseYaw = Math.abs(lx) < 0.3 ? 0 : (lx - Math.sign(lx) * 0.3) / 0.7;
    let target = this.glance > 0 ? MILL_YAW : HEAD_YAW + mouseYaw * (mouseYaw > 0 ? MILL_YAW - HEAD_YAW : 0.8);
    // bend slightly outward toward the grass tuft while grazing
    if (this.grazeT > 0 && this.glance <= 0 && mouseYaw === 0) target = -0.25;
    // the donkey glances outward past the fence when feeling stubborn
    else if (this.donkeyStubborn > 0 && this.glance <= 0 && mouseYaw === 0) target = -0.38;
    // a returning freed companion outside the fence gently draws the eye once it wanders close
    else if (this.companion.inView && this.glance <= 0 && mouseYaw === 0) {
      const dx = this.companion.pos.x - cam.position.x, dz = this.companion.pos.z - cam.position.z;
      const ahead = -Math.sin(a) * dx + Math.cos(a) * dz;
      const inward = -Math.cos(a) * dx - Math.sin(a) * dz;
      // aim a little inward of it so it stands beside our own head rather than behind it
      if (ahead > -1.5) target = clamp(Math.atan2(inward, Math.max(0.5, ahead)) + 0.22, -1.15, HEAD_YAW);
    }
    // a visiting bird draws the eye, unless the player is already looking somewhere
    const watching = this.glance <= 0 && mouseYaw === 0 && this.bird.here && this.grazeT <= 0;
    if (watching) {
      const dx = this.bird.at.x - cam.position.x, dz = this.bird.at.z - cam.position.z;
      const ahead = -Math.sin(a) * dx + Math.cos(a) * dz, inward = -Math.cos(a) * dx - Math.sin(a) * dz;
      target = clamp(Math.atan2(inward, ahead), HEAD_YAW, BIRD_YAW);
    }
    this.yaw = damp(this.yaw, target, this.glance > 0 || watching ? 2.5 : 4, dt);
    this.tmpLook
      .set(-Math.sin(a), 0, Math.cos(a))
      .multiplyScalar(Math.cos(this.yaw))
      .addScaledVector(this.tmpPos.set(-Math.cos(a), 0, -Math.sin(a)), Math.sin(this.yaw));
    this.tmpLook.y = -0.06 - grazeDip * 1.4;
    this.tmpLook.add(cam.position);
    cam.up.set(Math.sin(this.walkPhase) * 0.012 * moving * (1 - 0.5 * this.gallopMix) + (Math.random() - 0.5) * this.shake * 0.02, 1, 0);
    cam.lookAt(this.tmpLook);
    // the body follows the head only part of the way; beyond that it's just the eyes turning
    const body = clamp(this.yaw, -0.5, 0.45);
    this.rider.place(cam.position, Math.atan2(Math.sin(a) * Math.cos(body) + Math.cos(a) * Math.sin(body), -Math.cos(a) * Math.cos(body) + Math.sin(a) * Math.sin(body)));
    const baseFov = 70 + 4.5 * this.gallopMix;
    const fov = fitFov(baseFov, cam.aspect);
    if (Math.abs(cam.fov - fov) > 0.01) {
      cam.fov = damp(cam.fov, fov, 3, dt);
      cam.updateProjectionMatrix();
    }
  }

  private updateDaydream(dt: number) {
    if (!this.freed.length || !this.onDaydream) return;
    if (this.dash || this.promptShown || this.mirageState === 'showing') {
      if (this.dreamPromptT > 0) {
        this.dreamPromptT = 0;
        if (!this.promptShown) this.ui.prompt(false);
      }
      return;
    }
    if (this.dreamPromptT > 0) {
      this.dreamPromptT -= dt;
      if (this.dreamPromptT <= 0) {
        this.dreamPromptT = 0;
        this.dreamTimer = 95 + Math.random() * 55;
        this.ui.prompt(false);
      }
      return;
    }
    if (this.grazeT > 0 || this.combo < 4 || this.speed < 0.35) return;
    this.dreamTimer -= dt;
    if (this.dreamTimer <= 0) {
      this.dreamPromptT = 14;
      this.ui.prompt(true, 'dream');
      this.sound.mirageAppear();
    }
  }

  private updateMirage(dt: number) {
    const m = this.yard.mirage;
    if (this.mirageState === 'waiting') {
      this.mirageTimer -= dt;
      if (this.mirageTimer <= 0 && !this.dash) {
        this.mirageState = 'showing';
        this.mirageT = 0;
        // appear somewhere in the half of the circle you're about to face
        const ahead = this.run.angle + Math.PI / 2 + (0.3 + Math.random() * 2.2);
        m.place(ahead, MIRAGE.distance);
        m.clarity = this.clarity();
        this.run.mirageSeen++;
        this.sound.mirageAppear();
      }
      return;
    }
    if (this.mirageState !== 'showing' || this.dash) return;

    this.mirageT += dt;
    const { fadeIn, hold, fadeOut } = MIRAGE;
    const t = this.mirageT;
    const env = smoothstep(0, fadeIn, t) * (1 - smoothstep(fadeIn + hold, fadeIn + hold + fadeOut, t));
    m.opacity = env;

    const cam = this.yard.camera;
    cam.getWorldDirection(this.tmpLook).setY(0).normalize();
    this.tmpPos.copy(m.group.position).sub(cam.position).setY(0).normalize();
    const cone = MIRAGE.promptCone + (this.animal.id === 'stag' ? 0.35 : 0);
    const facing = this.tmpLook.dot(this.tmpPos) > Math.cos(cone);
    const show = facing && env > 0.45;
    // off to one side: which side is the sign of (toMirage · camera right)
    const side = -this.tmpLook.z * this.tmpPos.x + this.tmpLook.x * this.tmpPos.z > 0 ? 1 : -1;
    this.ui.mirageHint(facing ? 0 : side, env);
    if (show !== this.promptShown) {
      this.promptShown = show;
      if (show) {
        this.dreamPromptT = 0;
        this.ui.prompt(true, 'mirage');
      } else if (this.dreamPromptT <= 0) {
        this.ui.prompt(false);
      }
    }

    if (t > fadeIn + hold + fadeOut) {
      this.ui.mirageHint(0, 0);
      this.mirageState = 'waiting';
      this.mirageTimer = this.mirageInterval();
      m.opacity = 0;
    }
  }

  private updateDash(dt: number) {
    const d = this.dash!;
    d.t += dt;
    const cam = this.yard.camera;
    const m = this.yard.mirage;
    const a = this.run.angle;
    const pathPos = this.tmpPos.set(Math.cos(a) * WALK_RADIUS, this.rider.eyeHeight, Math.sin(a) * WALK_RADIUS);
    let out: number;
    let lookMirage: number;
    let fov: number;

    if (d.phase === 'out') {
      const k = clamp(d.t / DASH_OUT);
      out = ROPE * (1 - Math.pow(1 - k, 2));
      lookMirage = smoothstep(0, 0.35, d.t);
      fov = 70 + 10 * k;
      this.walkPhase += dt * 9;
      if (d.t >= DASH_OUT) {
        d.phase = 'tug';
        d.t = 0;
        if (d.horseSprint) {
          d.strain = 0.28;
          d.peakStrain = 0.28;
        }
        this.shake = 0.9;
        this.sound.ropeTight();
        this.ui.rope(true, d.strain, d.wearBefore);
      }
    } else if (d.phase === 'tug') {
      const decay = d.oxSteady ? 0.13 : 0.24;
      d.strain = Math.max(0, d.strain - dt * decay);
      const previewWear = clamp(d.wearBefore + this.tugWearGain(d.peakStrain) * clamp(d.t / DASH_TUG));
      this.ui.rope(true, d.strain, previewWear);
      out = ROPE + d.strain * 0.65 + Math.sin(d.t * 28) * 0.035 * (0.4 + d.strain);
      lookMirage = 1;
      fov = 80 + d.strain * 6;
      this.walkPhase += dt * (5 + d.strain * 7);
      if (d.t >= DASH_TUG) {
        const gain = this.tugWearGain(d.peakStrain);
        const nextWear = clamp(d.wearBefore + gain);
        d.wearAfter = nextWear;
        this.run.ropeWear = nextWear;
        this.stubbornCharge = 0;
        const chance = freedomChance(this.run.sceneLevel, this.run.mirageFails, this.animal) * (0.65 + 0.95 * d.peakStrain);
        if (nextWear >= 1 || Math.random() < chance) {
          this.enterFreeDash(d);
        } else {
          d.phase = 'back';
          d.t = 0;
          this.shake = 0.8;
          this.sound.ropeTight();
          this.ui.rope(false, 0, nextWear);
        }
      }
    } else if (d.phase === 'back') {
      const k = clamp(d.t / DASH_BACK);
      out = ROPE * (1 - smoothstep(0.15, 1, k)) + Math.sin(k * 26) * 0.05 * (1 - k);
      lookMirage = 1 - smoothstep(0.3, 1, k);
      fov = 80 - 10 * smoothstep(0, 0.6, k);
      m.opacity = Math.max(0, m.opacity - dt * 1.1);
      m.clarity = Math.max(0, this.clarity() - k);
      if (d.t >= DASH_BACK) return this.endFailedDash(d);
    } else {
      const k = clamp(d.t / DASH_FREE);
      out = ROPE + k * k * 14;
      lookMirage = 1;
      fov = 82 + 18 * k * k;
      m.opacity = Math.min(1, m.opacity + dt);
      m.clarity = Math.min(1, this.clarity() + k);
      this.walkPhase += dt * 12;
      if (d.t >= DASH_FREE) return this.free();
    }

    const tangent = new THREE.Vector3(-Math.sin(a), -0.06, Math.cos(a));
    const look = tangent.lerp(new THREE.Vector3(d.dir.x, 0.02, d.dir.z), lookMirage);
    cam.position.copy(pathPos).addScaledVector(d.dir, out);
    cam.position.y += Math.sin(this.walkPhase * 2) * 0.05;
    cam.up.set((Math.random() - 0.5) * this.shake * 0.04, 1, 0);
    this.shake = damp(this.shake, 0, 4, dt);
    this.rider.place(cam.position, Math.atan2(-look.x, -look.z));
    cam.lookAt(look.add(cam.position));
    // the dash zooms out relative to the resting view, whatever the screen shape
    cam.fov = Math.min(120, (fov * fitFov(70, cam.aspect)) / 70);
    cam.updateProjectionMatrix();
  }

  private endFailedDash(d: Dash) {
    this.dash = null;
    this.speed = 0;
    this.combo = 0;
    this.horseGallop = false;
    this.run.mirageFails++;
    this.mirageState = 'waiting';
    this.mirageTimer = this.mirageInterval();
    this.yard.mirage.opacity = 0;
    const lines = TEXT.failLines;
    this.ui.toast(lines[(this.run.mirageFails - 1) % lines.length], 3.5);
    if (d.wearBefore < 0.35 && d.wearAfter >= 0.35) this.ui.toast(TEXT.ropeWearLow, 3.2);
    else if (d.wearBefore < 0.7 && d.wearAfter >= 0.7) this.ui.toast(TEXT.ropeWearHigh, 3.2);
    else if (this.run.mirageFails % 5 === 0) this.ui.toast(TEXT.pityHint, 3);
    saveRun(this.run);
  }

  private free() {
    this.done = true;
    this.dash = null;
    this.ui.rope(false, 0, 0);
    this.ui.cue('');
    this.onFreedom(this.run);
  }

  /** Live gameplay state fed to the background music director. */
  get musicMood() {
    return {
      mirage: this.mirageState === 'showing' ? clamp(this.yard.mirage.opacity) : 0,
      tug: this.dash?.phase === 'tug' ? 0.5 + 0.5 * this.dash.strain : 0,
      bird: this.bird.perched ? 1 : 0,
      graze: this.grazeBuff > 0 ? clamp(this.grazeBuff / 6) : 0,
      glide: (this.animal.id === 'ox' && this.combo >= 14) || this.steamGlide > 0 ? 1 : 0,
      gallop: this.horseGallop ? 1 : 0,
    };
  }

  private refreshHud() {
    const r = this.run;
    const info = (level: number, cost: (l: number) => number, tiers: string[]): UpgradeInfo => {
      const maxed = level >= MAX_LEVEL;
      const c = maxed ? null : cost(level);
      const opens = !maxed && tierOf(level + 1) !== tierOf(level);
      return {
        name: tiers[tierOf(level)],
        level,
        step: (level - 1) % LEVELS_PER_TIER,
        cost: c,
        progress: c === null ? 1 : clamp(r.flour / c),
        nextTier: opens ? tiers[tierOf(level + 1)] : null,
      };
    };
    this.ui.setStats(r.flour, r.laps);
    this.ui.setUpgrades({
      mill: info(r.millLevel, millCost, MILL_TIERS),
      scene: info(r.sceneLevel, sceneCost, sceneTiers()),
    });
  }
}
