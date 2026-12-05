// Скрипт страницы: кнопки скачивания под систему, счётчики с GitHub и живые сцены.
import { initScenes, type SceneData } from './scenes';
import { fetchStats, mergeStats, showStars, showDownloads, OSES, type Stats, type OsKey } from '../lib/stats';
import { assetUrl, installerName } from '../lib/links';

type PageData = SceneData & {
  version: string;
  repo: string;
  stats: Stats;
  dlForms: Record<string, string>;
  ctaFor: string;
  ctaMobile: string;
};

const data: PageData = JSON.parse(document.getElementById('page-data')!.textContent!);
const $ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector<T>(sel);
const $$ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) =>
  Array.from(root.querySelectorAll<T>(sel));

// ── Система пользователя и ссылки на скачивание ───────────────────────
type OS = OsKey | 'linux' | 'mobile' | null;
function detectOS(): OS {
  const ua = navigator.userAgent;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string; mobile?: boolean } };
  const p = (nav.userAgentData?.platform || navigator.platform || '').toLowerCase();
  if (nav.userAgentData?.mobile || /android|iphone|ipad|ipod/i.test(ua) || (p === 'macintel' && navigator.maxTouchPoints > 1))
    return 'mobile';
  if (p.includes('win') || /windows/i.test(ua)) return 'windows';
  if (p.includes('mac') || /mac os/i.test(ua)) return 'macos';
  if (p.includes('linux') || /linux|x11|cros/i.test(ua)) return 'linux';
  return null;
}

const os = detectOS();
const mine: OsKey | null = os === 'windows' || os === 'macos' ? os : null;

function applyVersion(v: string) {
  $$('[data-version]').forEach((el) => (el.textContent = v));
  $$<HTMLAnchorElement>('a[data-asset]').forEach((a) => (a.href = assetUrl(a.dataset.asset as OsKey, v)));
  $$('[data-file]').forEach((el) => (el.textContent = installerName[el.dataset.file as OsKey](v)));
  const cta = $<HTMLAnchorElement>('[data-cta]');
  if (cta && mine) cta.href = assetUrl(mine, v);
}

const OS_NAME: Record<OsKey, string> = { windows: 'Windows', macos: 'macOS' };
const ctaLabel = $('[data-cta-label]');
if (mine) {
  $(`.os[data-os="${mine}"]`)?.classList.add('mine');
  if (ctaLabel) ctaLabel.textContent = `${data.ctaFor} ${OS_NAME[mine]}`;
} else {
  // Телефон или Linux: установщика под эту систему нет, ведём к карточкам скачивания.
  const cta = $<HTMLAnchorElement>('[data-cta]');
  if (cta) cta.href = '#download';
  if (ctaLabel && os === 'mobile') ctaLabel.textContent = data.ctaMobile;
}
applyVersion(data.version);

// Сайт заливается руками и может отстать от выпусков, поэтому цифры и версия берутся
// не только из сборки. Порядок источников:
// 1) /stats.json на нашем же домене — его раз в час пишет tools/refresh-stats.py по Cron;
// 2) если файла нет или он старше 6 часов — GitHub API напрямую (ответ живёт до конца сессии);
// 3) последний удачный ответ, сохранённый в этом браузере, и цифры сборки.
// Загрузки по каждой ОС берутся наибольшие из известных, так что вниз они не прыгают.
const nf = new Intl.NumberFormat(document.documentElement.lang);
const pr = new Intl.PluralRules(document.documentElement.lang);

function applyStats(s: Stats) {
  if (s.latest && s.latest !== data.version) applyVersion(s.latest);
  const star = $('[data-stars]');
  if (star && s.stars !== null) {
    star.hidden = !showStars(s.stars);
    const n = $('[data-stars-n]', star);
    if (n) n.textContent = nf.format(s.stars);
  }
  if (s.downloads) {
    const on = showDownloads(s.downloads);
    $$('[data-dl]').forEach((el) => {
      const n = s.downloads![el.dataset.dl as OsKey] ?? 0;
      el.hidden = !on;
      const num = $('[data-dl-n]', el);
      const word = $('[data-dl-w]', el);
      if (num) num.textContent = nf.format(n);
      if (word) word.textContent = data.dlForms[pr.select(n)] ?? data.dlForms.other;
    });
  }
}

const readStats = (store: Storage, key: string): Stats | null => {
  try {
    const s = JSON.parse(store.getItem(key) || 'null');
    // Старая запись могла остаться от другой схемы: проверяем, что все ОС на месте.
    if (s?.downloads && !OSES.every((k) => typeof s.downloads[k] === 'number')) s.downloads = null;
    return s;
  } catch {
    return null; // хранилище недоступно или испорчено
  }
};
const writeStats = (store: Storage, key: string, s: Stats) => {
  try {
    store.setItem(key, JSON.stringify(s));
  } catch {
    /* не важно */
  }
};

const STATS_FILE_MAX_AGE = 6 * 3600; // секунд: старше — файл, видимо, перестал обновляться

async function siteStats(): Promise<(Stats & { updated?: number }) | null> {
  try {
    const r = await fetch('/stats.json', { cache: 'no-cache' });
    if (!r.ok || !(r.headers.get('content-type') || '').includes('json')) return null;
    return await r.json();
  } catch {
    return null;
  }
}

(async () => {
  const SESSION = 'ecoda-gh';
  const LAST = 'ecoda-gh-last';
  const stored = readStats(localStorage, LAST);
  // Сразу показываем лучшее из известного, потом уточняем.
  applyStats(mergeStats(stored, data.stats));

  const file = await siteStats();
  const fileFresh = !!file && typeof file.updated === 'number' && Date.now() / 1000 - file.updated < STATS_FILE_MAX_AGE;
  let fresh: Stats | null = fileFresh ? file : readStats(sessionStorage, SESSION);
  if (!fresh) {
    fresh = await fetchStats(data.repo).catch(() => null);
    if (fresh && (fresh.latest || fresh.stars !== null)) writeStats(sessionStorage, SESSION, fresh);
    else fresh = null;
  }
  const best = mergeStats(fresh, file, stored, data.stats);
  if (fresh || file) writeStats(localStorage, LAST, mergeStats(fresh, file, stored));
  applyStats(best);
})();

initScenes(data);
