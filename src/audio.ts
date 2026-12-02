// Everything but the birds is synthesised with Web Audio. The birds are short real recordings
// (public/sounds, CC0), and fall back to a synthesised chirp if those don't load.
// Kept quiet and soft on purpose: hooves, stone, wind, a few bells.
// The mini game's Web Audio is its own implementation: connect() may not return the
// node it connected to, and some node types are missing. So connections go through
// link(), and anything that throws switches the sound off instead of stopping the game.

import { platform } from './platform';
import { isDawn, isNight, isRain, rainAmount, windStrength } from './atmosphere';
import { winter } from './season';
import { species, type Species } from './world/bird/coats';

export type BirdCall = 'song' | 'call';

/** a → b → c, without relying on connect() returning its destination */
export function link(...nodes: AudioNode[]) {
  for (let i = 0; i < nodes.length - 1; i++) nodes[i].connect(nodes[i + 1]);
}

/** Write samples into a buffer; copyToChannel where it exists (a native engine may hand out a copy from getChannelData). */
export function fill(buffer: AudioBuffer, channel: number, data: Float32Array<ArrayBuffer>) {
  if (typeof buffer.copyToChannel === 'function') buffer.copyToChannel(data, channel);
  else buffer.getChannelData(channel).set(data);
}

/**
 * A reverb feeding `out`; returns its input. The mini game's Web Audio may lack convolvers,
 * so without one it falls back to two damped feedback delays, enough to soften a bell.
 */
export function makeReverb(ctx: BaseAudioContext, out: AudioNode, seconds: number): AudioNode {
  if (typeof ctx.createConvolver === 'function') {
    const reverb = ctx.createConvolver();
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const ch = new Float32Array(len);
      for (let i = 0; i < len; i++) ch[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
      fill(buf, c, ch);
    }
    reverb.buffer = buf;
    reverb.connect(out);
    return reverb;
  }
  const input = ctx.createGain();
  const wet = ctx.createGain();
  // longer tails get longer, gentler echoes
  const stretch = Math.min(2.5, Math.max(1, seconds / 2.8));
  for (const [time, feedback] of [[0.13, 0.55], [0.21, 0.5]]) {
    const delay = ctx.createDelay(1);
    delay.delayTime.value = time * stretch;
    const tone = ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.value = 2200;
    const fb = ctx.createGain();
    fb.gain.value = feedback;
    link(input, delay, tone, fb, delay);
    tone.connect(wet);
  }
  wet.gain.value = 0.6;
  wet.connect(out);
  return input;
}

const AMBIENT_CALL = 0.06;

export class Sound {
  /** told when the sound gives up or doesn't start (the mini game shows it on screen while testing) */
  onFail: (reason: string) => void = (reason) => console.warn(reason);

  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private grindGain!: GainNode;
  private windGain!: GainNode;
  private windFilter!: BiquadFilterNode;
  private rainGain!: GainNode;
  private reverbSend!: GainNode;
  private musicGain: GainNode | null = null;
  private noise!: AudioBuffer;
  private muted = false;
  private broken = false;
  private birdTimer = 4;
  private cricketTimer = 3;
  private gustPhase = 0;
  private calls = new Map<string, AudioBuffer>();
  /** off once the engine rejects a pan: the mini game's own AudioParam has thrown on negative values */
  private canPan = true;

  /** Run `fn`; if the audio engine throws, go silent for good rather than break the game. */
  private safely(fn: () => void) {
    if (this.broken) return;
    try {
      fn();
    } catch (e) {
      this.broken = true;
      this.ctx = null;
      this.onFail(`声音关了：${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Must be called from a user gesture. */
  start() {
    this.safely(() => this.open());
  }

  private open() {
    if (this.ctx) {
      void this.ctx.resume?.();
      return;
    }
    const ctx = platform.audioContext();
    if (!ctx) return;
    this.ctx = ctx;
    // a context made outside a gesture, or by a native engine, may start suspended
    if (ctx.state !== 'running') void ctx.resume?.();
    this.loadCalls(ctx);
    setTimeout(() => {
      if (this.ctx && this.ctx.state !== 'running') this.onFail(`声音没启动（${this.ctx.state}）`);
    }, 1500);
    this.master = ctx.createGain();
    this.master.gain.value = 0.7;
    this.master.connect(ctx.destination);

    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = new Float32Array(this.noise.length);
    let last = 0;
    for (let i = 0; i < d.length; i++) {
      // brown-ish noise: softer than white
      last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02;
      d[i] = last * 3.5;
    }
    fill(this.noise, 0, d);

    this.reverbSend = ctx.createGain();
    this.reverbSend.gain.value = 0.35;
    this.reverbSend.connect(this.makeReverb(this.master));

    // stone grinding: filtered noise whose level follows walking speed
    this.grindGain = this.loopNoise(160, 1.2, 0).gain;
    // wind: always there, quietly; gusts sweep its filter on windy days
    const wind = this.loopNoise(500, 0.4, 0.05);
    this.windGain = wind.gain;
    this.windFilter = wind.filter;

    // rain: soft higher-frequency patter from pink-ish noise, silent unless raining
    const rainBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const rd = new Float32Array(rainBuf.length);
    let rLast = 0;
    for (let i = 0; i < rd.length; i++) {
      rLast = (rLast + 0.35 * (Math.random() * 2 - 1)) / 1.35;
      rd[i] = rLast * 1.4;
    }
    fill(rainBuf, 0, rd);
    this.rainGain = this.loopNoise(1750, 0.45, 0, rainBuf).gain;
  }

  /** A convolution tail; the mini game's Web Audio may lack convolvers, so fall back to echoes. */
  private makeReverb(out: AudioNode): AudioNode {
    return makeReverb(this.ctx!, out, 2.8);
  }

  private loopNoise(freq: number, q: number, level: number, buf: AudioBuffer = this.noise) {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.value = level;
    link(src, f, g, this.master);
    src.start();
    return { gain: g, filter: f };
  }

  /** Where background music plugs in: under the master volume and the mute button. Null until started. */
  musicOut(): { ctx: AudioContext; out: AudioNode } | null {
    if (!this.ctx || this.broken) return null;
    if (!this.musicGain) {
      this.musicGain = this.ctx.createGain();
      this.musicGain.connect(this.master);
    }
    return { ctx: this.ctx, out: this.musicGain };
  }

  toggleMute() {
    this.muted = !this.muted;
    this.safely(() => this.ctx && this.master.gain.setTargetAtTime(this.muted ? 0 : 0.7, this.ctx.currentTime, 0.1));
    return this.muted;
  }

  get isMuted() {
    return this.muted;
  }

  private tone(freq: number, dur: number, gain: number, type: OscillatorType = 'sine', delay = 0, wet = 0.5) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g);
    g.connect(this.master);
    if (wet > 0) {
      const s = ctx.createGain();
      s.gain.value = wet;
      link(g, s, this.reverbSend);
    }
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  private burst(freq: number, dur: number, gain: number, delay = 0) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    link(src, f, g, this.master);
    src.start(t, Math.random() * 1.5, dur + 0.05);
  }

  /** told on every good step: seconds since the last one, and how steady the stride is (0..1). Background music listens. */
  onCadence: ((interval: number, steady: number) => void) | null = null;

  cadence(interval: number, steady: number) {
    try {
      this.onCadence?.(interval, steady);
    } catch {
      this.onCadence = null;
    }
  }

  step(heavy: number, millTier = 0) {
    this.safely(() => {
      // as the mill gets finer, hoofbeats soften a little to leave room for the music
      const soften = Math.max(0.72, 1 - millTier * 0.07);
      this.burst(320 + Math.random() * 120, 0.12, 0.5 * heavy * soften);
      this.tone(70 + Math.random() * 15, 0.14, 0.18 * heavy * soften, 'sine', 0, 0);
    });
  }

  stumble() {
    this.safely(() => {
      this.burst(260, 0.25, 0.5);
      this.tone(55, 0.3, 0.2, 'sine', 0.05, 0);
    });
  }

  /** the callback form of decodeAudioData: the mini game's has no promise */
  private loadCalls(ctx: AudioContext) {
    // only this season's birds, so the background calls are theirs too
    for (const bird of species()) {
      for (const kind of ['song', 'call']) {
        const name = `${bird}-${kind}`;
        platform.readFile(`sounds/${name}.mp3`)
          .then((data) => new Promise<AudioBuffer>((done, fail) => void ctx.decodeAudioData(data, done, fail)))
          .then((buffer) => this.calls.set(name, buffer))
          .catch(() => this.onFail(`鸟叫没读到：${name}`));
      }
    }
  }

  /** a real bird. `from`, `to`: where it is, left -1 to right 1, over the length of the call */
  birdCall(species: Species, kind: BirdCall, level: number, from = 0, to = from) {
    this.play(this.calls.get(`${species}-${kind}`), level, from, to);
  }

  private play(buffer: AudioBuffer | undefined, level: number, from: number, to: number) {
    this.safely(() => {
      const ctx = this.ctx;
      if (!ctx || !buffer) return;
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      // no two calls quite alike, from only a few recordings
      if (src.playbackRate) src.playbackRate.value = 0.96 + Math.random() * 0.08;
      const g = ctx.createGain();
      g.gain.value = level;
      const pan = this.panner(from, to, buffer.duration);
      if (pan) link(src, g, pan, this.master);
      else link(src, g, this.master);
      g.connect(this.reverbSend);
      src.start();
    });
  }

  /**
   * A panner moving from `from` to `to` over `seconds`, or null where panning isn't there or
   * isn't accepted. A rejected pan only turns panning off; the sound still plays, centred.
   */
  private panner(from: number, to: number, seconds: number): StereoPannerNode | null {
    const ctx = this.ctx;
    if (!ctx || !this.canPan || typeof ctx.createStereoPanner !== 'function') return null;
    try {
      const now = ctx.currentTime;
      const pan = ctx.createStereoPanner();
      pan.pan.setValueAtTime(from, now);
      if (to !== from && Number.isFinite(seconds) && seconds > 0) pan.pan.linearRampToValueAtTime(to, now + seconds);
      return pan;
    } catch {
      this.canPan = false;
      return null;
    }
  }

  /** Called each frame with walking speed [0, 1], scene beauty [0, 4], birdsong flag, dt, and mill tier [0, 4]. */
  ambience(speed01: number, beauty: number, birdsong: boolean, dt: number, millTier = 0) {
    this.safely(() => {
      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      // the heavier stone grind fades back as the mill upgrades, letting the music step forward
      const grindScale = Math.max(0.14, 1 - millTier * 0.21);
      this.grindGain.gain.setTargetAtTime(speed01 * 0.22 * grindScale, now, 0.2);

      const wind = windStrength();
      this.gustPhase += dt * (wind > 1.5 ? 0.55 : 0.22);
      const gust = wind > 1.5 ? 0.78 + 0.36 * Math.sin(this.gustPhase) + 0.18 * Math.sin(this.gustPhase * 2.3) : 1;
      this.windGain.gain.setTargetAtTime((0.04 + beauty * 0.01) * wind * gust, now, 0.8);
      this.windFilter.frequency.setTargetAtTime(Math.max(260, 460 + (wind - 1) * 140 + (gust - 1) * 180), now, 0.8);
      this.rainGain.gain.setTargetAtTime(rainAmount() * 0.055, now, 0.8);

      if (isNight()) {
        // daytime birds sleep; on dry non-winter nights, soft distant crickets take their place
        if (!winter() && !isRain()) {
          this.cricketTimer -= dt;
          if (this.cricketTimer <= 0) {
            this.cricketTimer = 5 + Math.random() * 7;
            this.cricket();
          }
        }
        return;
      }

      if (birdsong) {
        this.birdTimer -= dt;
        if (this.birdTimer <= 0) {
          const all = [...this.calls.values()];
          const pace = isRain() ? 1.9 : isDawn() ? 0.75 : 1;
          if (all.length) {
            // somewhere off in the trees
            this.birdTimer = (9 + Math.random() * 11) * pace;
            const side = Math.random() * 1.6 - 0.8;
            this.play(all[Math.floor(Math.random() * all.length)], AMBIENT_CALL * (isRain() ? 0.65 : 1), side, side);
          } else {
            this.birdTimer = (5 + Math.random() * 9) * pace;
            this.bird();
          }
        }
      }
    });
  }

  /** Soft distant cricket trill on dry nights. */
  private cricket() {
    const ctx = this.ctx!;
    const base = 4150 + Math.random() * 450;
    const pulses = 3 + Math.floor(Math.random() * 3);
    const side = Math.random() * 1.6 - 0.8;
    for (let i = 0; i < pulses; i++) {
      const t = ctx.currentTime + i * 0.055;
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.value = base;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.011, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.042);
      const pan = this.panner(side, side, 0);
      if (pan) link(o, g, pan, this.master);
      else link(o, g, this.master);
      g.connect(this.reverbSend);
      o.start(t);
      o.stop(t + 0.048);
    }
  }

  /** Warm, hollow night-owl hoot ("hoo… hoo-hoo"), gently panned toward its perch. */
  owlHoot(side = 0) {
    this.safely(() => {
      const ctx = this.ctx;
      if (!ctx) return;
      const base = 365 + (Math.random() - 0.5) * 24;
      const notes: [number, number, number, number][] = [
        [0, 0.52, base, 0.06],
        [0.72, 0.24, base * 0.96, 0.045],
        [1.04, 0.68, base * 0.91, 0.058],
      ];
      for (const [delay, dur, freq, amp] of notes) {
        const t = ctx.currentTime + delay;
        const o = ctx.createOscillator();
        o.type = 'sine';
        o.frequency.setValueAtTime(freq, t);
        o.frequency.exponentialRampToValueAtTime(freq * 0.94, t + dur);
        const h2 = ctx.createOscillator();
        h2.type = 'sine';
        h2.frequency.setValueAtTime(freq * 2, t);
        const h2g = ctx.createGain();
        h2g.gain.value = 0.1;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(amp, t + 0.08);
        g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        o.connect(g);
        link(h2, h2g, g);
        const pan = this.panner(side, side, 0);
        if (pan) link(g, pan, this.master);
        else g.connect(this.master);
        g.connect(this.reverbSend);
        o.start(t);
        h2.start(t);
        o.stop(t + dur + 0.06);
        h2.stop(t + dur + 0.06);
      }
    });
  }

  private bird() {
    const ctx = this.ctx!;
    const base = 2400 + Math.random() * 1400;
    const notes = 2 + Math.floor(Math.random() * 3);
    for (let i = 0; i < notes; i++) {
      const t = ctx.currentTime + i * 0.13;
      const o = ctx.createOscillator();
      o.frequency.setValueAtTime(base, t);
      o.frequency.exponentialRampToValueAtTime(base * 1.35, t + 0.07);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.025, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);
      const side = Math.random() * 1.6 - 0.8;
      const pan = this.panner(side, side, 0);
      if (pan) link(o, g, pan, this.master);
      else link(o, g, this.master);
      g.connect(this.reverbSend);
      o.start(t);
      o.stop(t + 0.12);
    }
  }

  upgrade(tierUp: boolean) {
    this.safely(() => {
      const notes = tierUp ? [523.25, 659.25, 783.99, 1046.5] : [659.25, 987.77];
      notes.forEach((f, i) => this.tone(f, 1.6, 0.07, 'sine', i * 0.09, 0.8));
    });
  }

  mirageAppear() {
    this.safely(() => {
      // a slow open chord, like heat over a field
      [293.66, 369.99, 440, 554.37].forEach((f, i) => {
        const ctx = this.ctx;
        if (!ctx) return;
        const t = ctx.currentTime + i * 0.25;
        const o = ctx.createOscillator();
        o.type = 'triangle';
        o.frequency.value = f;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(0.03, t + 2.5);
        g.gain.linearRampToValueAtTime(0, t + 7);
        link(o, g, this.reverbSend);
        g.connect(this.master);
        o.start(t);
        o.stop(t + 7.2);
      });
    });
  }

  ropeTight() {
    this.safely(() => {
      this.tone(98, 0.6, 0.12, 'triangle', 0, 0.3);
      this.burst(900, 0.18, 0.25);
    });
  }

  /** Creaking hemp rope under a pull during the tug-of-war; pitch rises with tension (0..1). */
  ropeStrain(tension: number) {
    this.safely(() => {
      const k = Math.max(0, Math.min(1, tension));
      this.tone(110 + k * 145, 0.22, 0.08 + k * 0.06, 'triangle', 0, 0.25);
      this.burst(650 + k * 900, 0.1, 0.16 + k * 0.14);
    });
  }

  /** Soft rustle of grazing on a stray tuft of grass. */
  graze() {
    this.safely(() => {
      this.burst(1100, 0.16, 0.14, 0);
      this.burst(950, 0.18, 0.12, 0.32);
      this.tone(392, 0.9, 0.035, 'sine', 0.15, 0.7);
    });
  }

  /** Crisp brass tooth engagement tick on the bronze mill tier. */
  gearTick() {
    this.safely(() => {
      this.tone(880, 0.09, 0.032, 'triangle', 0, 0.25);
      this.tone(1760, 0.06, 0.014, 'sine', 0, 0.2);
    });
  }

  /** Warm chime when a step lands on the bronze mill beat. */
  gearChime() {
    this.safely(() => {
      this.tone(587.33, 0.38, 0.045, 'sine', 0, 0.65);
      this.tone(880, 0.42, 0.032, 'sine', 0.04, 0.7);
    });
  }

  /** Gentle steam sigh when the boiler kicks in for a free glide. */
  steamRelease() {
    this.safely(() => {
      this.burst(1450, 0.65, 0.16, 0);
      this.tone(440, 0.75, 0.024, 'sine', 0.05, 0.8);
    });
  }

  /** Quiet creak of a hemp knot loosening a fraction. */
  ropeLoosen() {
    this.safely(() => {
      this.burst(720, 0.14, 0.1, 0);
      this.tone(293.66, 0.6, 0.032, 'triangle', 0.04, 0.6);
    });
  }

  snap() {
    this.safely(() => {
      this.burst(4000, 0.25, 0.6);
      this.tone(196, 2.5, 0.08, 'sine', 0.1, 1);
    });
  }

  /** A gentle pentatonic phrase for the grassland, looping until stopped. */
  freedomTheme() {
    this.safely(() => {
      const scale = [392, 440, 523.25, 587.33, 659.25, 783.99, 880];
      let t = 0.4;
      for (let bar = 0; bar < 16; bar++) {
        for (let n = 0; n < 4; n++) {
          const f = scale[Math.floor(Math.random() * scale.length)];
          this.tone(f, 2.4, 0.045, 'sine', t, 1);
          t += 0.6 + Math.random() * 0.3;
        }
        this.tone(196 * (bar % 2 ? 1.5 : 1), 4, 0.04, 'triangle', t - 2.4, 1);
      }
    });
  }
}
