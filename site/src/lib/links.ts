// Ссылки без обращения к диску: их импортирует и сборка, и скрипт в браузере.
import type { OsKey } from './stats';

export const REPO = 'erneywhite/eCoda';
export const KOFI = 'https://ko-fi.com/erneywhite';

/** Имена установщиков, как их выкладывает electron-builder (package.json → build.win / build.mac). */
export const installerName: Record<OsKey, (v: string) => string> = {
  windows: (v) => `eCoda-Setup-${v}.exe`,
  macos: (v) => `eCoda-${v}-arm64.dmg`,
};

export const assetUrl = (os: OsKey, v: string) =>
  `https://github.com/${REPO}/releases/download/v${v}/${installerName[os](v)}`;
