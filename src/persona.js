// Personas: open-source DiceBear avatars, rendered with a facial expression per mood.
// Bundled into vendor/persona.bundle.js (see scripts/bundle.mjs) and exposed as window.Persona.
import { createAvatar } from '@dicebear/core';
import { avataaars, pixelArt, funEmoji } from '@dicebear/collection';

export const MOODS = ['happy', 'cool', 'neutral', 'sad', 'angry'];

const STYLES = {
  cartoon: {
    label: 'Cartoon',
    style: avataaars,
    credit: 'Avataaars by Pablo Stanley (free for personal and commercial use)',
    base: { style: ['default'] },
    moods: {
      happy:   { mouth: ['smile'], eyes: ['happy'], eyebrows: ['raisedExcitedNatural'] },
      cool:    { mouth: ['twinkle'], eyes: ['default'], eyebrows: ['defaultNatural'], accessories: ['wayfarers'], accessoriesProbability: 100 },
      neutral: { mouth: ['default'], eyes: ['default'], eyebrows: ['defaultNatural'] },
      sad:     { mouth: ['sad'], eyes: ['cry'], eyebrows: ['sadConcernedNatural'] },
      angry:   { mouth: ['screamOpen'], eyes: ['squint'], eyebrows: ['angryNatural'] },
    },
  },
  pixel: {
    label: 'Pixel',
    style: pixelArt,
    credit: 'Pixel Art by DiceBear (CC0)',
    base: {},
    moods: {
      happy:   { mouth: ['happy09'] },
      cool:    { mouth: ['happy03'], glasses: ['dark01'], glassesProbability: 100 },
      neutral: { mouth: ['happy01'] },
      sad:     { mouth: ['sad03'] },
      angry:   { mouth: ['sad09'] },
    },
  },
  emoji: {
    label: 'Emoji',
    style: funEmoji,
    credit: 'Fun Emoji by Davis Uche (CC BY 4.0)',
    base: { radius: 50 },
    moods: {
      happy:   { eyes: ['stars'], mouth: ['wideSmile'] },
      cool:    { eyes: ['shades'], mouth: ['smileTeeth'] },
      neutral: { eyes: ['plain'], mouth: ['lilSmile'] },
      sad:     { eyes: ['tearDrop'], mouth: ['sad'] },
      angry:   { eyes: ['pissed'], mouth: ['pissed'] },
    },
  },
};

const cache = new Map();

/** persona = { style: 'cartoon'|'pixel'|'emoji', seed: string } → SVG markup */
export function svg(persona, mood = 'neutral') {
  const p = valid(persona);
  const key = `${p.style}|${p.seed}|${mood}`;
  if (cache.has(key)) return cache.get(key);
  const def = STYLES[p.style];
  const out = createAvatar(def.style, { seed: p.seed, ...def.base, ...(def.moods[mood] || def.moods.neutral) }).toString();
  if (cache.size > 400) cache.clear();
  cache.set(key, out);
  return out;
}

export function dataUri(persona, mood) {
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg(persona, mood));
}

export function valid(persona) {
  if (persona && STYLES[persona.style] && persona.seed) return persona;
  return { style: 'cartoon', seed: String(persona?.seed || 'glassboard') };
}

export function randomSeed() {
  return Math.random().toString(36).slice(2, 10);
}

export function candidates(style, n = 12) {
  return Array.from({ length: n }, () => ({ style, seed: randomSeed() }));
}

export const styles = Object.fromEntries(Object.entries(STYLES).map(([k, v]) => [k, { label: v.label, credit: v.credit }]));

/**
 * Mood of a task list:
 *  cool    – everything done
 *  happy   – something was ticked off in the last 2 hours
 *  neutral – nothing ticked yet, but the list is fresh (< 6 h without progress)
 *  sad     – 6–24 hours without progress
 *  angry   – more than a day without progress
 */
export function moodFor({ total, done, lastProgressAt, createdAt }, now = Date.now()) {
  if (total > 0 && done >= total) return 'cool';
  const H = 3600e3;
  if (lastProgressAt && now - lastProgressAt < 2 * H) return 'happy';
  const since = now - (lastProgressAt || createdAt || now);
  if (since < 6 * H) return 'neutral';
  if (since < 24 * H) return 'sad';
  return 'angry';
}
