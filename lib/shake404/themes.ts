import type { Look, RGB } from './render/renderer';

export type SceneId = 'sea' | 'desert' | 'town' | 'shop';

export interface Theme {
  id: SceneId;
  label: string;
  brand: string;
  nav: string[];
  title: string;
  body: string;
  cta: string;
  hint: string;
  dark: boolean;
  vars: Record<string, string>;
  medium: 'water' | 'sand' | 'cloth';
  fill: number;
  look: Look;
  digits: { mat: number; colors: RGB[]; density: number[] };
  /** Frames per second while nothing is moving (0: the loop sleeps). */
  idleFps: number;
}

const rgb = (hex: string): RGB => {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

const SERIF = 'ui-serif, "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif';
const SANS = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const DIDONE = 'Didot, "Bodoni 72", "Bodoni MT", "Playfair Display", Georgia, serif';

const base: Omit<Look, 'mode' | 'pageBg' | 'grain' | 'rain'> = {
  band: 12,
  abs: [0, 0, 0],
  scat: [0, 0, 0],
  thick: 0,
  caus: 0,
  rays: 0,
  sandA: [0, 0, 0],
  sandB: [0, 0, 0],
  haze: 0,
  glass: 1,
  rim: 1,
};

export const THEMES: Record<SceneId, Theme> = {
  sea: {
    id: 'sea',
    label: 'Sea',
    brand: 'Saltmarsh',
    nav: ['Tides', 'Charts', 'Logbook', 'About'],
    title: 'This page drifted out to sea.',
    body: 'The link you followed sank somewhere between here and the horizon. Drag the window to slosh the water, or fish a digit out and throw it back.',
    cta: 'Back to the harbour',
    hint: 'Drag the window · grab a digit · stir the water',
    dark: true,
    vars: { '--bg': '#0a1316', '--ink': '#e7f2f3', '--muted': '#8ea8ac', '--accent': '#62d6d8', '--accent-ink': '#04191b', '--head': SERIF, '--text': SANS },
    medium: 'water',
    fill: 0.7,
    look: {
      ...base,
      mode: 3,
      band: 13,
      abs: [0.0034, 0.0012, 0.0009],
      scat: [0.05, 0.24, 0.29],
      thick: 230,
      caus: 0.6,
      rays: 0.3,
      pageBg: rgb('#0a1316'),
      grain: rgb('#d8c49c'),
      rain: [0.8, 0.85, 0.95],
    },
    digits: { mat: 0, colors: [[0.84, 0.95, 0.97], [0.86, 0.95, 0.98], [0.84, 0.95, 0.97]], density: [0.55, 1.35, 0.9] },
    idleFps: 30,
  },
  desert: {
    id: 'desert',
    label: 'Desert',
    brand: 'Dune Atlas',
    nav: ['Routes', 'Oases', 'Gear', 'Journal'],
    title: 'This page is buried in the dunes.',
    body: 'Shake the window hard and the sand starts to flow like water. Heavy things sink, light things rise, and the 404 is light. Or dig it out with your finger.',
    cta: 'Back to base camp',
    hint: 'Shake hard to fluidize the sand · dig with a finger',
    dark: false,
    vars: { '--bg': '#f7efe3', '--ink': '#3a2817', '--muted': '#7a6048', '--accent': '#b5602a', '--accent-ink': '#ffffff', '--head': SANS, '--text': SANS },
    medium: 'sand',
    fill: 0.42,
    look: {
      ...base,
      mode: 2,
      band: 10,
      sandA: [0.88, 0.7, 0.48],
      sandB: [0.79, 0.58, 0.37],
      haze: 1,
      pageBg: rgb('#f7efe3'),
      grain: [0.86, 0.67, 0.45],
      rain: [0.8, 0.85, 0.95],
    },
    digits: { mat: 1, colors: [[0.84, 0.6, 0.42], [0.8, 0.55, 0.38], [0.84, 0.6, 0.42]], density: [1, 1, 1] },
    idleFps: 20,
  },
  town: {
    id: 'town',
    label: 'Town',
    brand: 'Lamplight',
    nav: ['Neighbourhoods', 'Events', 'Transit', 'Map'],
    title: 'No one lives at this address.',
    body: 'It rained all night and the street flooded. The signs float now. Drag the window to send a wave down the block.',
    cta: 'Find your way home',
    hint: 'Drag the window · grab a sign · stir the flood',
    dark: true,
    vars: { '--bg': '#0f1219', '--ink': '#e8edf6', '--muted': '#9aa4b8', '--accent': '#ff5c8a', '--accent-ink': '#16070c', '--head': SANS, '--text': SANS },
    medium: 'water',
    fill: 0.42,
    look: {
      ...base,
      mode: 3,
      band: 14,
      abs: [0.0046, 0.0036, 0.003],
      scat: [0.09, 0.13, 0.19],
      thick: 190,
      rim: 0.35,
      caus: 0.05,
      rays: 0,
      glass: 0.7,
      pageBg: rgb('#0f1219'),
      grain: [0.6, 0.6, 0.65],
      rain: [0.72, 0.8, 0.95],
    },
    digits: { mat: 2, colors: [rgb('#ff5c8a'), rgb('#5ce1ff'), rgb('#ffcf5c')], density: [0.55, 0.62, 0.58] },
    idleFps: 30,
  },
  shop: {
    id: 'shop',
    label: 'Shop',
    brand: 'Hem & Hanger',
    nav: ['New in', 'Women', 'Men', 'Sale'],
    title: 'This page is out of stock.',
    body: 'We checked the back room. Shake the rail, slide a hanger along it, or pull a digit and let it swing.',
    cta: 'Shop new arrivals',
    hint: 'Drag the window · pull the clothes · slide the hangers',
    dark: false,
    vars: { '--bg': '#f8f4ee', '--ink': '#22201c', '--muted': '#6d655b', '--accent': '#1f1d1a', '--accent-ink': '#f8f4ee', '--head': DIDONE, '--text': SANS },
    medium: 'cloth',
    fill: 0,
    look: {
      ...base,
      mode: 0,
      glass: 0.45,
      pageBg: rgb('#f8f4ee'),
      grain: [0.6, 0.6, 0.6],
      rain: [0.8, 0.85, 0.95],
    },
    digits: { mat: 3, colors: [rgb('#b8452f'), rgb('#d9a441'), rgb('#3f6f6a')], density: [1, 1, 1] },
    idleFps: 0,
  },
};

export const ORDER: SceneId[] = ['sea', 'desert', 'town', 'shop'];
