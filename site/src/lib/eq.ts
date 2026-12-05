// Эквалайзер поверх скриншота «Звук»: пресеты из src/renderer/src/App.svelte (EQ_PRESETS)
// и геометрия элементов на кадрах docs/screenshots/settings-sound(-ru).png, 1342×789.
// Координаты сняты с пикселей скриншотов. Пересняли кадры — перемерь (см. site/README.md).

export const EQ_PRESETS: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // flat
  [6, 5, 4, 2, 0, 0, 0, 0, 0, 0], // bass
  [0, 0, 0, 0, 0, 0, 2, 4, 5, 6], // treble
  [-2, -1, 0, 2, 4, 4, 3, 1, 0, -1], // vocal
  [4, 3, 1, -1, -1, 1, 2, 3, 4, 4], // rock
  [-1, 1, 3, 4, 3, 0, -1, -1, 1, 2], // pop
  [5, 4, 1, 0, -2, 1, 0, 1, 4, 5], // electronic
  [3, 2, 1, 2, -1, -1, 0, 1, 2, 3], // jazz
  [4, 3, 2, 0, -1, -1, 0, 2, 3, 4], // classical
  [6, 5, 3, 1, -1, 0, 1, 2, 3, 3], // hiphop
];
export const EQ_BANDS = ['32', '64', '125', '250', '500', '1K', '2K', '4K', '8K', '16K'];

export interface EqGeometry {
  /** Размер кадра в пикселях. */
  w: number;
  h: number;
  /** Нижняя граница видимой области карточки (дальше начинается плеер). */
  clipBottom: number;
  /** Переключатель «Эквалайзер», левый верхний угол (44×24). */
  sw: { x: number; y: number; bg: string };
  /** Строка-подсказка под заголовком «Эквалайзер». */
  hint: { x: number; y: number; w: number; bg: string };
  /** Кнопки пресетов: левый край, верх, ширина ряда. */
  chips: { x: number; y: number; w: number };
  /** Полосы: центры по x, верх подписи значения, верх дорожки (96 px). */
  bands: { x0: number; step: number; valueY: number; trackY: number; labelY: number };
  /** Заплатка поверх неактивного эквалайзера: прямоугольник и градиент фона карточки. */
  patch: { x: number; y: number; w: number; bg: [string, string] };
  /** Кроссфейд: дорожка (6 px), подпись значения прижата вправо к x2. */
  xf: { x: number; y: number; w: number; labelRight: number; bg: string };
}

export const EQ_GEOMETRY: Record<'en' | 'ru', EqGeometry> = {
  en: {
    w: 1342,
    h: 789,
    clipBottom: 701,
    sw: { x: 1176, y: 463, bg: '#2e0e1b' },
    hint: { x: 501, y: 476, w: 240, bg: '#2e0f1e' },
    chips: { x: 502, y: 524, w: 718 },
    bands: { x0: 536.5, step: 72.2, valueY: 567, trackY: 588, labelY: 689 },
    patch: { x: 490, y: 518, w: 744, bg: ['#2b0c1d', '#1d0a18'] },
    xf: { x: 980, y: 328, w: 156, labelRight: 1220, bg: '#32151b' },
  },
  ru: {
    w: 1342,
    h: 789,
    clipBottom: 701,
    sw: { x: 1176, y: 482, bg: '#2d0e1d' },
    hint: { x: 501, y: 495, w: 240, bg: '#2d0e1d' },
    chips: { x: 502, y: 543, w: 718 },
    bands: { x0: 536.5, step: 72.2, valueY: 620, trackY: 640, labelY: 741 },
    patch: { x: 490, y: 537, w: 744, bg: ['#2a0d1c', '#1f0b19'] },
    xf: { x: 980, y: 347, w: 156, labelRight: 1220, bg: '#32141b' },
  },
};
