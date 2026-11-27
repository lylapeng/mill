import { defineConfig, type Plugin } from 'vite';

// The English edition (npm run build:en, VITE_EDITION=en): English unless ?lang=zh, so the page shell is English too
const en = process.env.VITE_EDITION === 'en';
const englishShell: Plugin = {
  name: 'english-shell',
  transformIndexHtml: (html) => (en
    ? html
        .replace('<html lang="zh-CN">', '<html lang="en">')
        .replace('<title>拉磨 · Millstone</title>', '<title>Millstone</title>')
    : html),
};

// Relative base so the build works from any static host path (GitHub Pages etc.).
export default defineConfig({
  base: './',
  plugins: [englishShell],
  // three.js alone is ~600 kB; one chunk is fine for a game this size
  build: { chunkSizeWarningLimit: 900, outDir: en ? 'dist-en' : 'dist' },
});
