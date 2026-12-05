// Данные для демо виджета: нарисованные обложки, выдуманные треки и спектр,
// похожий на музыку (бочка на низах, шум выше). Управляется из страницы сайта
// через postMessage: { type: 'settings', patch } · { type: 'next' } · { type: 'run', on }.
import { emit } from './events';
import { covers } from '../../lib/covers';

const lang = new URLSearchParams(location.search).get('lang') === 'ru' ? 'ru' : 'en';

// Обложки рисуются на canvas: виджету нужны картинки, а не CSS-градиенты.
const painters: ((g: CanvasRenderingContext2D, s: number) => void)[] = [
  (g, s) => {
    const bg = g.createLinearGradient(0, 0, 0, s);
    bg.addColorStop(0, '#2b0f3a');
    bg.addColorStop(0.55, '#7a1f5c');
    bg.addColorStop(1, '#ff5f8f');
    g.fillStyle = bg;
    g.fillRect(0, 0, s, s);
    const sun = g.createRadialGradient(s / 2, s * 0.64, 0, s / 2, s * 0.64, s * 0.28);
    sun.addColorStop(0, '#ffd36e');
    sun.addColorStop(0.6, '#ffb15c');
    sun.addColorStop(1, '#ff8a4c');
    g.fillStyle = sun;
    g.beginPath();
    g.arc(s / 2, s * 0.64, s * 0.28, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#ff5f8f';
    for (let i = 0; i < 5; i++) g.fillRect(0, s * (0.66 + i * 0.05), s, s * 0.012 * (i + 1));
  },
  (g, s) => {
    const bg = g.createLinearGradient(0, 0, s * 0.35, s);
    bg.addColorStop(0, '#05213a');
    bg.addColorStop(0.6, '#0e6e8c');
    bg.addColorStop(1, '#4fd1c5');
    g.fillStyle = bg;
    g.fillRect(0, 0, s, s);
    g.strokeStyle = 'rgba(255,255,255,.16)';
    g.lineWidth = s * 0.012;
    for (let y = -s; y < s * 2; y += s * 0.05) {
      g.beginPath();
      g.moveTo(0, y);
      g.bezierCurveTo(s * 0.3, y - s * 0.06, s * 0.7, y + s * 0.06, s, y - s * 0.17);
      g.stroke();
    }
  },
  (g, s) => {
    const bg = g.createLinearGradient(0, 0, s, s);
    bg.addColorStop(0, '#0d2a12');
    bg.addColorStop(1, '#1f5f2a');
    g.fillStyle = bg;
    g.fillRect(0, 0, s, s);
    g.fillStyle = '#e9ff70';
    g.beginPath();
    g.arc(s * 0.3, s * 0.32, s * 0.12, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#3ddc84';
    g.beginPath();
    g.arc(s * 0.68, s * 0.68, s * 0.23, 0, Math.PI * 2);
    g.fill();
  },
  (g, s) => {
    const bg = g.createLinearGradient(0, 0, 0, s);
    bg.addColorStop(0, '#1b1b1b');
    bg.addColorStop(1, '#4a4a4a');
    g.fillStyle = bg;
    g.fillRect(0, 0, s, s);
    g.strokeStyle = 'rgba(255,255,255,.06)';
    g.lineWidth = 2;
    for (let r = s * 0.2; r < s; r += s * 0.035) {
      g.beginPath();
      g.arc(s * 0.62, s * 0.38, r, 0, Math.PI * 2);
      g.stroke();
    }
    g.fillStyle = '#f2f2f2';
    g.beginPath();
    g.arc(s * 0.62, s * 0.38, s * 0.16, 0, Math.PI * 2);
    g.fill();
  },
];

const art = painters.map((paint) => {
  const c = document.createElement('canvas');
  c.width = c.height = 400;
  paint(c.getContext('2d')!, 400);
  return c.toDataURL('image/jpeg', 0.88);
});

const secs = (t: string) => {
  const [m, s] = t.split(':').map(Number);
  return m * 60 + s;
};

let index = 0;
function stateFor(i: number) {
  const c = covers[i];
  const n = covers[(i + 1) % covers.length];
  const duration = secs(c.time);
  return {
    id: `demo-${i}`,
    title: c.title,
    artist: c.artist,
    cover: art[i],
    duration,
    position: duration * (0.18 + 0.1 * i),
    paused: false,
    accent: c.accent,
    next: { title: n.title, artist: n.artist },
    at: Date.now(),
  };
}

let settings: Record<string, unknown> = {
  view: 'card',
  showMode: 'always',
  hideOnPause: false,
  showNext: true,
  visualizer: true,
  // Крупнее настройки по умолчанию: кадр на сайте уменьшен примерно вдвое.
  scale: 140,
  plate: 85,
  plateMode: 'cover',
  accent: 'cover',
  anchor: 'bottom-left',
  lang,
};

emit('settings', settings);
emit('state', stateFor(index));

// Спектр ~30 кадров в секунду: 32 полосы 0..255, бочка 2 раза в секунду.
let running = true;
let t0 = performance.now();
const noise = new Array(32).fill(0);
setInterval(() => {
  if (!running) return;
  const t = (performance.now() - t0) / 1000;
  const beat = Math.pow(Math.max(0, 1 - ((t * 2) % 1) * 3), 2);
  const snare = Math.pow(Math.max(0, 1 - (((t * 2 + 0.5) % 2) / 2) * 6), 2);
  const bands = noise.map((v, i) => {
    noise[i] = v * 0.7 + Math.random() * 0.3;
    const tilt = 1 - i / 40;
    const low = i < 6 ? beat * (1 - i / 6) : 0;
    const mid = i > 8 && i < 22 ? snare * 0.55 : 0;
    const body = 0.45 + 0.2 * Math.sin(t * 1.3 + i * 0.4);
    return Math.round(255 * Math.min(1, tilt * (0.35 * body + 0.55 * noise[i] * 0.6) + low * 0.8 + mid));
  });
  emit('spectrum', bands);
}, 33);

window.addEventListener('message', (e) => {
  if (e.origin !== location.origin) return;
  const m = e.data as { type?: string; patch?: Record<string, unknown>; on?: boolean };
  if (m.type === 'settings' && m.patch) {
    settings = { ...settings, ...m.patch };
    emit('settings', settings);
  } else if (m.type === 'next') {
    index = (index + 1) % covers.length;
    emit('state', stateFor(index));
  } else if (m.type === 'run') {
    running = !!m.on;
    if (running) t0 = performance.now();
  }
});
