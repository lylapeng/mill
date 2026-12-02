import * as THREE from 'three';
import './style.css';
import { App } from './app';
import { TEXT } from './config';
import { Input, attachDom } from './input';
import { loadRun, newRun, saveRun, type RunState } from './save';
import { Ui } from './ui';
import { platform } from './platform';
import { Animal, loadModels } from './world/models';
import { setSeason } from './season';
import { setTimeOfDay, setWeather, type TimeOfDay, type Weather } from './atmosphere';
import { roster } from './minigame/stag';
import { useTable } from './locale';
import { setWesternNumbers } from './ui-api';
import english from './locales/en.json';

// The web page: DOM UI, keyboard and mouse.

// English on the web page only: ?lang=en or ?lang=zh picks, the English edition (npm run build:en) is
// English unless asked, otherwise the browser's language decides. Must run before anything reads TEXT.
const langParam = new URLSearchParams(location.search).get('lang');
const nav = navigator.languages?.[0] ?? navigator.language ?? '';
const lang = langParam === 'en' || langParam === 'zh' ? langParam : import.meta.env.VITE_EDITION === 'en' ? 'en' : !nav || /^zh\b/i.test(nav) ? 'zh' : 'en';
if (lang === 'en') {
  useTable(english);
  setWesternNumbers();
}
document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
document.title = TEXT.title;

// ?season=xmas previews the Christmas snow on any date, ?season=none turns it off
// ?time=dawn|afternoon|dusk|night & ?weather=clear|mist|rain|wind preview daily atmosphere
const qStart = new URLSearchParams(location.search);
const seasonParam = qStart.get('season');
if (seasonParam) setSeason(seasonParam === 'xmas' ? 'xmas' : null);
const timeParam = qStart.get('time');
if (timeParam === 'dawn' || timeParam === 'afternoon' || timeParam === 'dusk' || timeParam === 'night') {
  setTimeOfDay(timeParam);
}
const weatherParam = qStart.get('weather');
if (weatherParam === 'clear' || weatherParam === 'mist' || weatherParam === 'rain' || weatherParam === 'wind') {
  setWeather(weatherParam);
}

// the animals are the only files to fetch; wait for them before building the world
const loading = document.createElement('div');
loading.className = 'loading';
loading.textContent = TEXT.loading;
document.body.append(loading);
await loadModels(['stag']);

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
document.body.prepend(renderer.domElement);

const input = new Input();
attachDom(input, renderer.domElement);
const ui = new Ui(document.body);
const app = new App(renderer, ui, input);
// the stag as on WeChat: it comes once some animal has reached the grassland (and to everyone at Christmas)
app.roster = roster;

function resize() {
  app.resize(window.innerWidth, window.innerHeight, Math.min(window.devicePixelRatio, platform.quality.maxPixelRatio));
}
window.addEventListener('resize', resize);
resize();

document.addEventListener('visibilitychange', () => {
  if (document.hidden) app.suspend();
});

const timer = new THREE.Timer();
timer.connect(document);
renderer.setAnimationLoop((now) => {
  timer.update(now);
  app.frame(Math.min(0.05, timer.getDelta()));
});

app.showTitle();
// background music: ?music=off to turn it off, ?music=jinmu for one piece only, &vol=0.5
{
  const q = new URLSearchParams(location.search);
  const m = q.get('music');
  if (m === 'off') app.music.enabled = false;
  else if (m) app.music.pick(m);
  if (q.has('vol')) app.music.volume = Number(q.get('vol'));
}
loading.classList.add('done');
setTimeout(() => loading.remove(), 1200);

// Dev-only shortcuts for checking visuals: ?scene=13&mill=17&flour=1e4&fails=10
if (import.meta.env.DEV) {
  const q = new URLSearchParams(location.search);
  const num = (k: string) => (q.has(k) ? Number(q.get(k)) : null);
  if (q.has('scene') || q.has('mill') || q.has('flour') || q.has('fails')) {
    const run = loadRun() ?? newRun((q.get('animal') as RunState['animal']) ?? 'donkey');
    if (q.has('animal')) run.animal = q.get('animal') as RunState['animal'];
    run.sceneLevel = num('scene') ?? run.sceneLevel;
    run.millLevel = num('mill') ?? run.millLevel;
    run.flour = num('flour') ?? run.flour;
    run.mirageFails = num('fails') ?? run.mirageFails;
    saveRun(run);
    if (q.has('play')) app.startRun(run);
    else app.showTitle();
  }
  // THREE and Animal are here for staging shots (icons, share images) from the console
  (window as unknown as { __mill: unknown }).__mill = {
    app, yard: app.yard, get game() { return app.game; }, get freedom() { return app.freedom; },
    startRun: (run: RunState) => app.startRun(run), loadRun, THREE, Animal,
    toFreedom: () => app.game && app.reachFreedom(app.game.run),
    toDream: () => app.enterDaydream(),
    setAtmosphere: (t?: TimeOfDay, w?: Weather) => {
      if (t) setTimeOfDay(t);
      if (w) setWeather(w);
      app.yard.refreshAtmosphere();
    },
    music: app.music,
  };
}
