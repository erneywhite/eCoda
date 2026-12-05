// Нарисованные обложки для сцены «Красится под обложку»: свои градиенты, без чужих
// альбомов. Названия треков выдуманные. accent/accent2 — цвета, которые приложение
// сняло бы с такой обложки (cover-palette.ts): светлые, чтобы читались на тёмном.
export interface Cover {
  title: string;
  artist: string;
  time: string;
  art: string;
  accent: string;
  accent2: string;
}

export const BRAND = { accent: '#c97df6', accent2: '#ff6dc8' };
/** Цвета обложки FM-84 со скриншотов (сняты пипеткой). */
export const SUNSET = { accent: '#f086a7', accent2: '#f4c17a' };

export const covers: Cover[] = [
  {
    title: 'Night Tram',
    artist: 'Dusty Windows',
    time: '3:41',
    art: 'radial-gradient(circle at 50% 64%,#ffd36e 0 17%,#ff8a4c 28%,transparent 29%),linear-gradient(180deg,#2b0f3a 0%,#7a1f5c 55%,#ff5f8f 100%)',
    accent: '#ff9a5c',
    accent2: '#ff5f8f',
  },
  {
    title: 'Salt Wind',
    artist: 'Lighthouse 7',
    time: '4:12',
    art: 'repeating-linear-gradient(170deg,rgba(255,255,255,.14) 0 5px,transparent 5px 20px),linear-gradient(160deg,#05213a 0%,#0e6e8c 60%,#4fd1c5 100%)',
    accent: '#4fd1c5',
    accent2: '#6fb6ff',
  },
  {
    title: 'Acid Garden',
    artist: 'Moss & Neon',
    time: '2:58',
    art: 'radial-gradient(circle at 30% 32%,#e9ff70 0 12%,transparent 13%),radial-gradient(circle at 68% 68%,#3ddc84 0 23%,transparent 24%),linear-gradient(135deg,#0d2a12,#1f5f2a)',
    accent: '#b5e655',
    accent2: '#3ddc84',
  },
  {
    title: 'Paper Moon',
    artist: 'Grey Static',
    time: '3:20',
    art: 'radial-gradient(circle at 62% 38%,#f2f2f2 0 16%,#bdbdbd 17% 19%,transparent 20%),repeating-radial-gradient(circle at 62% 38%,rgba(255,255,255,.06) 0 2px,transparent 2px 9px),linear-gradient(180deg,#1b1b1b,#4a4a4a)',
    // Серая обложка: приложение не находит в ней цвета и оставляет фирменный фиолетовый.
    accent: BRAND.accent,
    accent2: BRAND.accent2,
  },
];

/** Индекс серой обложки: на ней сцена показывает возврат к фиолетовому. */
export const MONO_INDEX = 3;

export const rgbOf = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
};
