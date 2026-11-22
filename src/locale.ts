// The words of the English web page. Chinese is the source: every player-facing line lives in config.ts
// (TEXT, the animals' names and blurbs, the tier names). sourceTable() flattens them into keys such as
// `text.subtitle`, `text.ui.start`, `animal.ox.blurb` and `tier.mill.2`, and the translation comes back
// as src/locales/en.json with the same keys.
// Only the web entry (main.ts) calls useTable(), before it builds the UI, so the WeChat and Xiaohongshu
// builds never import the English table and stay Chinese.
import { ANIMALS, MILL_TIERS, SCENE_TIERS, TEXT, WINTER_SCENE_LINES, WINTER_SCENE_TIERS } from './config';

type Node = Record<string, unknown> | unknown[];
const root = (): Record<string, Node> => ({
  text: TEXT as unknown as Node,
  animal: Object.fromEntries(Object.entries(ANIMALS).map(([id, a]) => [id, a as unknown as Node])),
  tier: { mill: MILL_TIERS, scene: SCENE_TIERS, winter: WINTER_SCENE_TIERS, winterLine: WINTER_SCENE_LINES },
});
const SKIP = new Set(['id', 'freeLines', 'tuftEaten']); // getters put together from base lines
// lines only the canvas UI of WeChat and Xiaohongshu shows (touch, one hand, unlocking the stag): not translated
const NOT_ON_WEB = /^text\.(touch|oneHand|hands|lockedNote|follow|freedLocked)/;

/** Every player-facing string as key → text. Empty strings (the unused first tier line) are left out. */
function walk(node: Node, path: string, visit: (key: string, holder: Node, k: string | number, value: string) => void) {
  for (const k of Object.keys(node)) {
    if (SKIP.has(k)) continue;
    const v = (node as Record<string, unknown>)[k];
    const key = path ? `${path}.${k}` : k;
    if (NOT_ON_WEB.test(key)) continue;
    if (typeof v === 'string') { if (v) visit(key, node, Array.isArray(node) ? Number(k) : k, v); }
    else if (v && typeof v === 'object') walk(v as Node, key, visit);
  }
}

export function sourceTable() {
  const out: Record<string, string> = {};
  walk(root(), '', (key, _h, _k, v) => { out[key] = v; });
  return out;
}

/** Puts a translation in place of the Chinese, in the same objects and arrays (other modules hold references to them). */
export function useTable(table: Record<string, string>) {
  walk(root(), '', (key, holder, k) => {
    if (key in table) (holder as Record<string | number, unknown>)[k] = table[key];
  });
}
