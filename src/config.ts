// All tunable numbers and player-facing text live here.
// Pacing was tuned with a simple simulation (see AGENTS.md → 数值).

import { winter } from './season';

export type AnimalId = 'ox' | 'horse' | 'donkey' | 'stag';

export interface AnimalDef {
  id: AnimalId;
  name: string;
  blurb: string;
  /** speed gained per step (m/s) */
  stepPower: number;
  /** exponential drag per second */
  drag: number;
  maxSpeed: number;
  /** flour multiplier */
  strength: number;
  /** extra freedom chance per attempt */
  freedomBonus: number;
  /** shown as pips; `will` (倔) only for animals with a freedom bonus */
  stats: { power: number; speed: number; will?: number };
}

export const ANIMALS: Record<AnimalId, AnimalDef> = {
  ox: {
    id: 'ox',
    name: '牛',
    blurb: '力气大，步子稳。走顺后松手也能滑行很远。',
    stepPower: 0.26,
    drag: 0.62,
    maxSpeed: 1.4,
    strength: 1.25,
    freedomBonus: 0,
    stats: { power: 3, speed: 1 },
  },
  horse: {
    id: 'horse',
    name: '马',
    blurb: '跑得快，停得也快。步子催急了能放开疾驰。',
    stepPower: 0.9,
    drag: 1.6,
    maxSpeed: 2.2,
    strength: 0.9,
    freedomBonus: 0,
    stats: { power: 1, speed: 3 },
  },
  donkey: {
    id: 'donkey',
    name: '驴',
    blurb: '性子最倔，偶尔会停下来望远。顺着它歇半拍能攒下一股劲。',
    stepPower: 0.5,
    drag: 1.0,
    maxSpeed: 1.7,
    strength: 1.0,
    freedomBonus: 0.004,
    stats: { power: 2, speed: 2, will: 3 },
  },
  // not in the web version: unlocked by following the author (Xiaohongshu) or by the
  // first freedom (WeChat); paced like the horse so the economy needs no new simulation
  stag: {
    id: 'stag',
    name: '鹿',
    blurb: '步子极轻，落磨的鸟不怕它。它也能更早望见远处的草原。',
    stepPower: 0.9,
    drag: 1.6,
    maxSpeed: 2.2,
    strength: 0.9,
    freedomBonus: 0,
    stats: { power: 1, speed: 3 },
  },
};

/** the animals every version offers */
export const BASE_ANIMALS: AnimalId[] = ['ox', 'horse', 'donkey'];

export const WALK_RADIUS = 3.1;
export const MAX_LEVEL = 20;
export const LEVELS_PER_TIER = 4;

export const tierOf = (level: number) => Math.min(4, Math.floor((level - 1) / LEVELS_PER_TIER));

export const ECONOMY = {
  yieldBase: 1,
  yieldGrowth: 1.34,
  millCostBase: 5,
  millCostGrowth: 1.4,
  sceneCostBase: 8,
  sceneCostGrowth: 1.33,
  /** each mill level makes the stone a little lighter */
  speedPerMillLevel: 0.02,
  /** from the steam tier on, the mill keeps you walking at this share of max speed per tier */
  autoAssistPerTier: 0.12,
};

export const yieldPerLap = (millLevel: number) =>
  ECONOMY.yieldBase * Math.pow(ECONOMY.yieldGrowth, millLevel - 1);
export const millCost = (level: number) =>
  Math.round(ECONOMY.millCostBase * Math.pow(ECONOMY.millCostGrowth, level - 1));
export const sceneCost = (level: number) =>
  Math.round(ECONOMY.sceneCostBase * Math.pow(ECONOMY.sceneCostGrowth, level - 1));

export const RHYTHM = {
  /** intervals within this relative tolerance of the previous one keep the cadence */
  tolerance: 0.3,
  maxInterval: 0.9,
  maxCombo: 24,
  bonusPerCombo: 0.02,
  stumbleKeep: 0.7,
};

export const MIRAGE = {
  unlockSceneLevel: 5,
  firstDelay: 25,
  baseInterval: 110,
  intervalPerSceneLevel: 3,
  minInterval: 45,
  /** seconds: fade in, hold, fade out */
  fadeIn: 4,
  hold: 22,
  fadeOut: 5,
  distance: 105,
  /** how wide (radians) the view cone is in which you can run toward it */
  promptCone: 0.9,
  chanceBase: 0.008,
  chancePerSceneLevel: 0.005,
  /** soft pity: each failed run makes the next one likelier */
  chancePerFail: 0.0035,
  /** hard pity: the run after this many failures always succeeds */
  guaranteeAfterFails: 29,
};

export const freedomChance = (sceneLevel: number, fails: number, animal: AnimalDef) => {
  if (fails >= MIRAGE.guaranteeAfterFails) return 1;
  return (
    MIRAGE.chanceBase +
    MIRAGE.chancePerSceneLevel * Math.max(0, sceneLevel - MIRAGE.unlockSceneLevel) +
    MIRAGE.chancePerFail * fails +
    animal.freedomBonus
  );
};

/** how close the birds come: it follows the scene, and the mill too for the last step */
export const BIRD = {
  /** a small flock crosses the far sky */
  farSceneLevel: 5,
  /** birdsong starts, and the flock passes over the yard */
  nearSceneLevel: 7,
  /** with birdsong, one comes down onto the beam */
  perchMillLevel: 9,
};

export type BirdStage = 'none' | 'far' | 'near' | 'perch';

export const birdStage = (sceneLevel: number, millLevel: number): BirdStage => {
  if (sceneLevel < BIRD.farSceneLevel) return 'none';
  if (sceneLevel < BIRD.nearSceneLevel) return 'far';
  return millLevel < BIRD.perchMillLevel ? 'near' : 'perch';
};

export const MILL_TIERS = ['石磨', '木亭磨', '铜轮磨', '蒸汽磨', '星辉磨'];
export const SCENE_TIERS = ['黄土', '初晴', '青野', '金暮', '流霞'];
/** Christmas (season.ts): the same steps, in snow */
export const WINTER_SCENE_TIERS = ['阴雪', '雪停', '晴雪', '雪暮', '极光'];
export const WINTER_SCENE_LINES = [
  '',
  '雪停了，云也散了一些。',
  '天晴得发蓝，雪地亮得睁不开眼。',
  '太阳低下来，雪地镀了一层金。',
  '夜里，北边的天上挂起了绿色的光。',
];

export const TEXT = {
  title: '拉磨',
  subtitle: '一圈，又一圈。地平线上，偶尔有草原。',
  controls: 'A / D 交替迈步　·　空格 奔向草原　·　1 / 2 升级　·　M 静音',
  /** the same, for a phone */
  touchControls: '左右两边交替点屏幕，迈步',
  touchMirageAction: '奔向它',
  touchEndingHint: '按住左右转向　·　轻点停步吃草',
  /** one-handed: a single hoof under the thumb */
  oneHandControls: '拇指一下一下点蹄子，迈步',
  oneHandEndingHint: '按住蹄子左右拖转向　·　轻点停步吃草',
  hands: { both: '双手', left: '单手 · 左', right: '单手 · 右' },
  /** the stag, before following */
  lockedNote: '关注后解锁',
  followAction: '关注作者 · 解锁',
  followLater: '算了',
  followSoon: '再待一会儿，就可以解锁',
  followLimit: '今天先到这里，明天再来',
  followFailed: '没连上，稍后再试',
  /** the stag on WeChat: it comes by itself once some animal has reached the grassland */
  freedLockedNote: '自由后解锁',
  freedLockedHint: '等你第一次走进草原，它就会来。',
  /** under a newcomer's name, the first time the cover shows it */
  freshNote: '新来的',
  millTierLines: [
    '',
    '磨上搭了个亭子。下雨也能拉了。',
    '铜齿轮咬合，磨盘转得更快。',
    '锅炉呼着白气，帮你推了一把。',
    '磨盘里亮起了星光。它好像不需要你了——但你还在拉。',
  ],
  sceneTierLines: [
    '',
    '云散了些。院子里冒出第一丛青草。',
    '风里有了草的味道。',
    '太阳低下来，什么都镀了一层金。',
    '天边的云烧成了粉色。你几乎忘了自己在转圈。',
  ],
  mirageUnlock: '地平线上，好像有什么在晃动。',
  miragePrompt: '远处……是草原吗？',
  mirageAction: '空格　奔向它',
  failLines: [
    '绳子绷紧了。草原像水汽一样散开。',
    '它退远了，又好像近了一点。',
    '风一吹，就没了。下一圈吧。',
    '磨还在身后转着。',
    '你看见了。这次，看得更清楚了。',
  ],
  pityHint: '草原比上次清楚了一些。',
  stumble: '乱了步子',
  snap: '绳子断了。',
  /** tug-of-war rope struggle */
  ropeAction: '交替迈步挣绳',
  touchRopeAction: '左右交替点，挣断它',
  oneHandRopeAction: '连点蹄子，挣断它',
  ropeWearLow: '麻绳磨起了一层毛。',
  ropeWearHigh: '绳股松了一半，再使几回劲。',
  /** stray grass tuft on the path */
  tuftCue: '停步，吃一口草',
  tuftGrass: '嚼到了一点外面的青草味。',
  tuftSnow: '雪下还压着一缕干草香。',
  get tuftEaten() {
    return winter() ? this.tuftSnow : this.tuftGrass;
  },
  /** perched bird interaction */
  birdScared: '脚步太急，它飞走了。',
  birdQuietCue: '放慢步子，听它唱完',
  birdSang: '{bird}在磨杆上唱完了一整段。',
  birdNames: {
    bluetit: '蓝山雀',
    greattit: '大山雀',
    sparrow: '麻雀',
    willowtit: '褐头山雀',
  } as Record<string, string>,
  /** animal-specific feel cues */
  oxGlideCue: '顺势滑行',
  horseGallopCue: '疾驰',
  donkeyStubbornCue: '它停下来望了望远处',
  donkeyCharged: '它记住了远处的方向。',
  /** mill tier quirks */
  gearCue: '铜齿咬合',
  steamGlideCue: '蒸汽正足，可以歇一口气',
  starGlideCue: '星辉流转，步子变得极轻',
  stagBirdLoosen: '{bird}唱完了一整段，你脖子上的绳结也悄悄松了一点。',
  /** returning freed companion */
  companionArrive: '篱笆外面，那头曾走进草原的{name}回来站了一会儿。',
  companionHay: '它走之前在磨道边留下了一撮干草。',
  companionLoosen: '它看着你缓步走过，脖子上的绳结似乎松了一点。',
  /** quiet arrival line describing today's time of day and weather */
  atmosphere: {
    nightLamp: '夜深了，屋子里的窗灯正暖暖地亮着。',
    night: '深夜的院子静悄悄的，头顶挂着稀疏的星光。',
    rain: '今天院子里下起了阵雨，泥土里透出一股潮气。',
    snowFlurry: '今天雪落得比平时密了一些，风里裹着细碎的雪花。',
    mist: '今天院子里浮着一层薄雾，远山只剩下了淡淡的影子。',
    wind: '今天的风很大，草叶和树梢都被吹得向一边倒去。',
    dawn: '清晨的院子还带着凉意，天边刚透出浅浅的微光。',
    dusk: '黄昏的光落在磨盘上，空气里慢慢染上了一层暖色。',
    afternoon: '午后的阳光正好，院子里安静得只听得见微风。',
  },
  companionCue: '放慢步子，和旧伙伴打个照面',
  hayCue: '停步，吃一口旧伙伴留下的干草',
  hayEaten: '干草里还带着草原的风，你的步子轻快了许多。',
  /** daydream (unlocked after reaching freedom once) */
  dreamPrompt: '走神了，好像又想起了那片草原。',
  dreamAction: '空格　做一会儿梦',
  touchDreamAction: '做一会儿梦',
  dreamWake: '梦醒了，石磨还在身侧慢慢转着。',
  freeLine: '你自由了。',
  freeGrass: '这片草原，是真的。',
  /** the grassland lies under snow at Christmas */
  freeSnow: '这片雪原，是真的。',
  get freeLines() {
    return [this.freeLine, winter() ? this.freeSnow : this.freeGrass];
  },
  /** the loading screen, before the models arrive */
  loading: '一圈，又一圈',
  /** the web page's own words (the canvas UI of WeChat and Xiaohongshu still writes its own) */
  ui: {
    flour: '面粉',
    /** the unit of flour; 1 jin is half a kilogram */
    jin: '斤',
    amount: '{n} 斤',
    lap: '第 {n} 圈',
    mill: '磨',
    scene: '景',
    mute: '静音 (M)',
    edge: '草原',
    continue: '继续拉磨 · {name}',
    or: '或者，换一头重新开始',
    start: '开始拉磨',
    freed: '曾走进草原',
    next: '下一级　{tier}',
    maxed: '已至极致',
    cadence: '步调',
    steady: '步调　稳',
    tier: '{kind}　第{n}档',
    again: '再活一次',
    endingHint: 'A / D 或移动鼠标转向　·　空格 停步吃草',
    power: '力',
    speed: '速',
    will: '倔',
    laps: '圈',
    jinOfFlour: '斤面粉',
    mirages: '次望见草原',
    minutes: '分钟',
    date: '{y} · {m} · {d}',
  },
  ordinals: ['一', '二', '三', '四', '五'],
};

/** Fills {name} in a line of TEXT. */
export const fill = (s: string, vars: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (all, k) => (k in vars ? String(vars[k]) : all));
