// Проверка подсчёта загрузок: npm test (Node 22.18+ понимает TypeScript сам).
// Имена файлов взяты из настоящих выпусков eCoda (electron-builder).
import assert from 'node:assert/strict';
import { countDownloads, latestOf, mergeStats, newer, osOfAsset, showDownloads, showStars, STARS_MIN } from './stats.ts';

// Установщики считаются, файлы автообновления — нет.
assert.equal(osOfAsset('eCoda-Setup-1.13.1.exe'), 'windows');
assert.equal(osOfAsset('eCoda-1.13.1-arm64.dmg'), 'macos');
for (const junk of [
  'eCoda-Setup-1.13.1.exe.blockmap',
  'eCoda-1.13.1-arm64.dmg.blockmap',
  'eCoda-1.13.1-arm64.zip',
  'eCoda-1.13.1-arm64.zip.blockmap',
  'latest.yml',
  'latest-mac.yml',
]) {
  assert.equal(osOfAsset(junk), null, junk);
}

const releases = [
  { tag_name: 'v1.14.0-beta.1', prerelease: true, assets: [{ name: 'eCoda-Setup-1.14.0-beta.1.exe', download_count: 5 }] },
  {
    tag_name: 'v1.13.1',
    assets: [
      { name: 'eCoda-1.13.1-arm64.dmg', download_count: 4 },
      { name: 'eCoda-1.13.1-arm64.dmg.blockmap', download_count: 1 },
      { name: 'eCoda-1.13.1-arm64.zip', download_count: 3 },
      { name: 'eCoda-1.13.1-arm64.zip.blockmap', download_count: 2 },
      { name: 'eCoda-Setup-1.13.1.exe', download_count: 7 },
      { name: 'eCoda-Setup-1.13.1.exe.blockmap', download_count: 4 },
      { name: 'latest-mac.yml', download_count: 3 },
      { name: 'latest.yml', download_count: 8 },
    ],
  },
  { tag_name: 'v1.13.0', assets: [{ name: 'eCoda-Setup-1.13.0.exe', download_count: 3 }, { name: 'eCoda-1.13.0-arm64.dmg', download_count: 1 }] },
  { tag_name: 'v1.12.9', draft: true, assets: [{ name: 'eCoda-1.12.9-arm64.dmg', download_count: 1000 }] },
];
// Пререлиз в загрузки входит (файлы скачивали), черновик нет; последний выпуск — без пререлизов.
assert.deepEqual(countDownloads(releases), { windows: 15, macos: 5 });
assert.equal(latestOf(releases), '1.13.1');
assert.equal(latestOf([{ tag_name: 'nightly' }]), null);
assert.equal(latestOf([]), null);

assert.equal(showStars(null), false);
assert.equal(showStars(STARS_MIN - 1), false);
assert.equal(showStars(STARS_MIN), true);
assert.equal(showDownloads(null), false);
assert.equal(showDownloads({ windows: 5, macos: 0 }), false);
assert.equal(showDownloads({ windows: 69, macos: 33 }), true);

// Слияние источников: свежий ответ, сохранённый в браузере, сборка.
const build = { stars: 10, downloads: { windows: 50, macos: 20 }, latest: '1.13.1' };
const stored = { stars: 40, downloads: { windows: 2000, macos: 900 }, latest: '1.14.0' };
// GitHub не ответил: берём сохранённое, а не старую сборку.
assert.deepEqual(mergeStats(null, stored, build), stored);
// Свежий ответ частичный (звёзды не пришли): звёзды из сохранённого, загрузки — максимум.
assert.deepEqual(mergeStats({ stars: null, downloads: { windows: 2100, macos: 850 }, latest: '1.14.1' }, stored, build), {
  stars: 40,
  downloads: { windows: 2100, macos: 900 },
  latest: '1.14.1',
});
// Звёзды берутся из самого свежего источника, даже если их стало меньше.
assert.equal(mergeStats({ stars: 38, downloads: null, latest: null }, stored).stars, 38);
// Версия — самая новая из известных (сравнение по числам, не по строкам).
assert.equal(mergeStats({ stars: null, downloads: null, latest: '1.10.0' }, { stars: null, downloads: null, latest: '1.9.9' }).latest, '1.10.0');
assert.equal(newer('1.13.1', '1.13.1'), false);
assert.equal(newer('2.0.0', '1.99.99'), true);
// Ничего не известно.
assert.deepEqual(mergeStats(null, undefined), { stars: null, downloads: null, latest: null });

console.log('stats: ok');
