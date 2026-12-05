// Рендер картинок для соцсетей: public/img/social-preview.jpg и social-preview-ru.jpg (1280×640).
// Запускается Electron'ом из корня репозитория (сеть не нужна):
//   ..\node_modules\electron\dist\electron.exe tools\social\render.cjs   (из папки site)
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const W = 1280;
const H = 640;
const tpl = path.join(__dirname, 'template.html');
const out = path.join(__dirname, '..', '..', 'public', 'img');

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: W, height: H, show: false, useContentSize: true, webPreferences: { offscreen: true } });
  for (const [lang, name] of [['en', 'social-preview.jpg'], ['ru', 'social-preview-ru.jpg']]) {
    await win.loadFile(tpl, { query: { lang } });
    // Ждём шрифты и картинки, иначе в кадр попадёт запасной шрифт.
    await win.webContents.executeJavaScript(
      'Promise.all([document.fonts.ready, ...[...document.images].map(i => i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; }))]).then(() => new Promise(r => setTimeout(r, 300)))',
    );
    const img = await win.webContents.capturePage({ x: 0, y: 0, width: W, height: H });
    const jpg = img.resize({ width: W, height: H }).toJPEG(88);
    fs.writeFileSync(path.join(out, name), jpg);
    console.log(name, jpg.length);
  }
  app.quit();
});
