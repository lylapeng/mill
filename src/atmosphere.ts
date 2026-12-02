import { mulberry32 } from './util';
import { winter } from './season';

// Daily atmosphere layered over the yard, decided completely offline from the device's
// local clock and calendar date: time of day (dawn / afternoon / dusk / night) and a
// deterministic weather roll for today (clear / mist / rain / wind). Levels, economy
// and saves never change; only the light, air, sound and visitors shift.

export type TimeOfDay = 'dawn' | 'afternoon' | 'dusk' | 'night';
export type Weather = 'clear' | 'mist' | 'rain' | 'wind';

/** Local clock → one of four broad periods of the day. */
export function timeOfDayAt(date: Date): TimeOfDay {
  const h = date.getHours();
  if (h >= 5 && h < 11) return 'dawn';
  if (h >= 11 && h < 17) return 'afternoon';
  if (h >= 17 && h < 21) return 'dusk';
  return 'night';
}

/** Deterministic daily weather from the local calendar date (same day → same weather). */
export function weatherOn(date: Date): Weather {
  const seed = date.getFullYear() * 10000 + (date.getMonth() + 1) * 100 + date.getDate();
  const rand = mulberry32(seed ^ 0x51a7b3);
  // advance a couple steps so consecutive dates scatter well
  rand();
  const r = rand();
  if (r < 0.36) return 'clear';
  if (r < 0.62) return 'mist';
  if (r < 0.82) return 'rain';
  return 'wind';
}

const now = new Date();
let currentTime: TimeOfDay = timeOfDayAt(now);
let currentWeather: Weather = weatherOn(now);

export const timeOfDay = (): TimeOfDay => currentTime;
export const weather = (): Weather => currentWeather;

export const isDawn = () => currentTime === 'dawn';
export const isAfternoon = () => currentTime === 'afternoon';
export const isDusk = () => currentTime === 'dusk';
export const isNight = () => currentTime === 'night';

export const isClear = () => currentWeather === 'clear';
export const isMist = () => currentWeather === 'mist';
export const isRain = () => currentWeather === 'rain';
export const isWind = () => currentWeather === 'wind';

/** Wind intensity multiplier for foliage sway, cloud drift, particles and audio. */
export function windStrength(): number {
  if (currentWeather === 'wind') return 2.35;
  if (currentWeather === 'rain') return 1.3;
  if (currentWeather === 'mist') return 0.55;
  return 1.0;
}

/** Liquid rain amount [0, 1]; in winter, rain weather becomes heavier snow instead. */
export function rainAmount(): number {
  return currentWeather === 'rain' && !winter() ? 1 : 0;
}

/** For previews and screenshots; call before the App is built or call yard.refreshAtmosphere(). */
export function setTimeOfDay(t: TimeOfDay) {
  currentTime = t;
}

export function setWeather(w: Weather) {
  currentWeather = w;
}
