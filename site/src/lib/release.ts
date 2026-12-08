// Версия для ссылок на скачивание берётся при сборке из package.json приложения
// (корень репозитория, читает astro.config.mjs). В браузере скрипт страницы дополнительно спрашивает GitHub
// о последнем выпуске и подменяет ссылки, если вышла версия новее: сайт заливается
// вручную и не должен устаревать с каждым выпуском.
import { fetchStats, type Stats } from './stats';
import { REPO } from './links';

export { REPO, KOFI, installerName, assetUrl } from './links';

/** Запасная версия, если сайт собирают вне репозитория. */
const FALLBACK_VERSION = '1.15.0';

declare const __APP_VERSION__: string; // подставляет astro.config.mjs из ../package.json

export function buildVersion(): string {
  const v = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '';
  return /^\d+\.\d+\.\d+$/.test(v) ? v : FALLBACK_VERSION;
}

// Звёзды и загрузки при сборке: один запрос на обе страницы. GitHub не ответил —
// счётчиков в HTML нет, их дорисует браузер. GITHUB_TOKEN необязателен, он лишь
// снимает лимит в 60 запросов в час.
let statsPromise: Promise<Stats> | null = null;
export function buildStats(): Promise<Stats> {
  statsPromise ??= fetchStats(REPO, { token: process.env.GITHUB_TOKEN, timeoutMs: 10000 }).catch(() => ({
    stars: null,
    downloads: null,
    latest: null,
  }));
  return statsPromise;
}
