import { defineConfig } from 'astro/config';
import { loadEnv } from 'vite';
import { readFileSync, rmSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Адрес сайта берётся из site/.env (SITE_URL=https://…): он нужен для canonical,
// hreflang, sitemap и ссылок на картинку для соцсетей. Файл не в репозитории,
// образец — .env.example. Без адреса сайт собирается с относительными ссылками.
const root = fileURLToPath(new URL('.', import.meta.url));
const { SITE_URL } = loadEnv(process.env.NODE_ENV ?? 'production', root, '');

// Версия приложения из package.json в корне репозитория. Читается здесь, а не в
// модуле страницы: после сборки модули лежат в другой папке и относительный путь
// к package.json от них уже не ведёт.
let appVersion = '';
try {
  appVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version ?? '';
} catch {
  // сайт собирают вне репозитория — release.ts возьмёт запасную версию
}

// Статический сайт: английская версия в корне, русская в /ru/.
export default defineConfig({
  site: SITE_URL || undefined,
  build: { format: 'directory' },
  trailingSlash: 'ignore',
  devToolbar: { enabled: false },
  vite: { define: { __APP_VERSION__: JSON.stringify(appVersion) } },
  integrations: [
    {
      // Без SITE_URL карта сайта не строится (в ней нужны полные адреса), а Astro всё равно
      // кладёт пустой sitemap.xml. Убираем его, чтобы на сервер не уехал пустой файл.
      name: 'drop-empty-sitemap',
      hooks: {
        'astro:build:done': ({ dir }) => {
          const f = new URL('sitemap.xml', dir);
          try {
            if (statSync(f).size === 0) rmSync(f);
          } catch {
            // файла нет — и хорошо
          }
        },
      },
    },
  ],
});
