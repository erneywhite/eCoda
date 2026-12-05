<div align="center">
  <img src="src/renderer/src/assets/wordmark.png" alt="eCoda" width="380" />

  ### Твой YouTube Music как обычное приложение для ПК

  [![Скачать](https://img.shields.io/github/v/release/erneywhite/eCoda?label=Скачать&style=for-the-badge&color=a22ff0)](https://github.com/erneywhite/eCoda/releases/latest)
  [![Лицензия](https://img.shields.io/github/license/erneywhite/eCoda?style=for-the-badge&color=8a2be2)](LICENSE)
</div>

eCoda — десктоп-клиент для YouTube Music со своим окном и своим плеером. Музыка не теряется среди тридцати вкладок браузера, а страница YT не держит в фоне гигабайт памяти.

Оформление подстраивается под то, что играет: фоном лежит размытая обложка трека, а кнопки и акценты берут её цвет.

<p align="center">
  <img src="docs/screenshots/home.png" alt="Главный экран eCoda" width="820" />
</p>

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/playlist.png" alt="Плейлист и колонка «Сейчас играет»" /></td>
    <td width="50%"><img src="docs/screenshots/settings-general.png" alt="Настройки, раздел «Общие»" /></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/mini-square.png" alt="Мини-плеер с обложкой" height="240" /></td>
    <td align="center"><img src="docs/screenshots/mini-compact.png" alt="Мини-плеер полоской" width="400" /></td>
  </tr>
</table>

## Что умеет

**Твоя музыка**

- Показывает твою настоящую библиотеку YT Music: все плейлисты, «Понравившуюся музыку», альбомы и подписки. Что есть у тебя в браузере, то есть и тут.
- Правит плейлисты: правым кликом треки добавляются и удаляются, изменения сразу уходят в YT. Лайки тоже синхронизируются.
- Записывает прослушивания в историю YouTube, поэтому рекомендации в YT Music учитывают и то, что ты слушал в eCoda. Прослушивания без интернета дождутся сети. Если не нужно, отключается в настройках.
- Когда список закончился, продолжает похожими треками, как радио в YT Music. Их видно в очереди отдельной группой.
- Даёт выбрать профиль браузера и аккаунт YouTube, если их несколько. Слушаешь с того аккаунта, где у тебя Premium, и он не скачет между запусками.

**Звук и плеер**

- Делает кроссфейд между треками, от 0 до 12 секунд.
- Даёт 10-полосный эквалайзер с пресетами (Бас, Вокал, Рок и другие) и ручными ползунками ±12 дБ.
- Играет в выбранное устройство (наушники, колонки, виртуальный кабель для стрима) независимо от системного звука по умолчанию.
- Не замолкает на сбоях: если ссылка на трек протухла или пропала сеть, eCoda сама запрашивает трек заново и продолжает с той же секунды, а трек, который не грузится, пропускает и говорит, что случилось.
- Помнит, где ты остановился: закрыл посреди трека, открыл назавтра и продолжил с той же секунды.

**Удобство**

- Держит очередь на виду: справа колонка «Сейчас играет» с обложкой, «Радио по треку» и тем, что заиграет дальше.
- Сворачивается в мини-плеер поверх всех окон, полоской или квадратом с обложкой.
- Слушается медиаклавиш Play/Pause/Next/Prev и показывается в системной панели музыки: на экране блокировки Windows и в Пункте управления macOS.
- Управляется с клавиатуры: пробел ставит на паузу, стрелки перематывают и переключают треки, Ctrl+F открывает поиск. Полный список в настройках.
- Качает музыку на диск: отдельный трек, плейлист целиком или всё, что лайкнул. Потом слушай без интернета, например в самолёте.
- Делится треками: правый клик по песне → «Скопировать ссылку».
- Помогает стримерам: интро можно закрепить первым, остальное перетасовать в один клик, порядок треков меняется перетаскиванием.
- Уходит в трей по крестику, и музыка играет дальше. Если не нравится, в настройках крестик можно переключить на выход.
- Обновляется сама: новая версия скачивается в фоне и ставится, когда ты выходишь из eCoda, музыку это не прерывает.
- Говорит по-русски и по-английски.

## Скачать

<div align="center">

### [⬇️ Последняя версия на GitHub Releases](https://github.com/erneywhite/eCoda/releases/latest)

</div>

| Платформа | Файл | Размер |
| --- | --- | --- |
| Windows 10/11 (x64) | `eCoda-Setup-<версия>.exe` | ~170 МБ |
| macOS 13+ (Apple Silicon — M1/M2/M3/M4) | `eCoda-<версия>-arm64.dmg` | ~190 МБ |

## Установка

### Windows

1. Скачай `.exe` по ссылке выше и запусти.
2. Защитник Windows может предупредить, что издатель неизвестен. Так бывает с приложениями без подписи Microsoft (а это $300 в год, я не платил, извините). Жми «Подробнее» → «Выполнить в любом случае».
3. Пройди установщик как обычно.
4. Запусти eCoda и выбери браузер, в котором ты уже залогинен на YouTube. eCoda возьмёт оттуда твою сессию, пароли вводить не нужно. Если в браузере несколько профилей или аккаунтов, eCoda спросит, какой взять.

### macOS

1. Скачай `.dmg`, открой и перетащи eCoda в «Программы».
2. При первом запуске macOS заругается: приложение не подписано через Apple Developer Program ($99 в год, тоже не платил). Обходится так:
   - правый клик по eCoda в «Программах» → «Открыть»;
   - в появившемся окне ещё раз «Открыть».

   Это нужно один раз, дальше eCoda запускается обычным двойным кликом.
3. Выбери браузер, в котором залогинен на YouTube, eCoda прочитает оттуда cookies.

## Что нужно

- Windows 10/11 x64 или macOS 13 Ventura и новее на Apple Silicon.
- Браузер, в котором ты залогинен на YouTube. Подходят почти все: Firefox, Chrome, Edge, Brave, Opera, Vivaldi, Chromium, Whale, Safari (только на Mac) и форки Firefox (Waterfox, LibreWolf, Floorp, Zen).
  > Держать браузер открытым не нужно: eCoda читает cookies при подключении и сама освежает их, когда сессия устаревает.
- YouTube Premium желателен. С ним треки идут в 256 kbps Opus и без рекламных пауз. Без Premium тоже работает, но с рекламой и не выше 128 kbps.

Регистрации и телеметрии нет, всё хранится у тебя на диске.

## Как пользоваться

После подключения браузера:

- Слева сайдбар: Главная (закреплённые плейлисты и рекомендации YT), Библиотека (твои плейлисты и альбомы), Скачанные (то, что лежит на диске).
- Поиск — строка сверху, или Ctrl+F.
- «Понравившаяся музыка» сама появится в сайдбаре как закреплённый плейлист. Любой другой плейлист закрепляется кнопкой «Закрепить» в его шапке.
- Правый клик по треку открывает меню: «Играть следующим», «Добавить в очередь», «Радио по треку», «Добавить в плейлист», «Удалить из плейлиста», «Скопировать ссылку», «Закрепить позицию».
- Сердечко рядом с треком лайкает и снимает лайк.
- Справа колонка «Сейчас играет» с обложкой и очередью. В узком окне колонка прячется, а очередь открывается кнопкой в плеере.
- Мини-плеер включается кнопкой в нижнем плеере, рядом с громкостью.
- Настройки внизу сайдбара разбиты по разделам: Общие, Звук, Скачивание, Клавиши, Аккаунт и О программе.

## Частые вопросы

<details>
<summary><b>Это легально?</b></summary>

eCoda — клиент к YouTube. Он ходит в тот же API, что и официальный YT Music, и играет только то, что доступно в твоём аккаунте.

При этом клиент неофициальный и с YouTube и Google никак не связан. Используй на свой страх и риск и уважай правила YouTube.

</details>

<details>
<summary><b>Будет ли мобильная версия?</b></summary>

Нет, проект только для десктопа. На телефонах есть официальное приложение YT Music, и оно отлично работает.

</details>

<details>
<summary><b>Где хранятся скачанные треки?</b></summary>

- Windows: `%APPDATA%\ecoda\offline\`
- macOS: `~/Library/Application Support/ecoda/offline/`

Папку можно открыть прямо из приложения: Настройки → Скачивание → «Открыть папку». Там же кнопка «Проверить», если после сбоя что-то из скачанного пропало из списка.

</details>

<details>
<summary><b>Как работают обновления?</b></summary>

eCoda раз в час проверяет GitHub Releases. Если включено «Обновляться автоматически» (Настройки → Общие, по умолчанию включено), новая версия скачивается в фоне и ставится, когда ты выходишь из программы. Музыку это не прерывает. Если выключить, обновление ставится кнопкой в Настройках → О программе или из меню в трее.

Отдельно обновляется yt-dlp, через который eCoda достаёт музыку с YouTube. Когда YouTube что-то у себя меняет, треки перестают включаться до свежего yt-dlp. eCoda сама проверяет его раз в сутки и сразу после неудачной попытки включить трек, а потом переключается на новую версию без обновления всего приложения. Текущая версия видна в Настройках → О программе.

</details>

<details>
<summary><b>У меня в браузере несколько аккаунтов или профилей</b></summary>

eCoda покажет список и спросит, какой взять. Выбор запоминается, так что аккаунт не меняется от запуска к запуску. Поменять его можно в Настройках → Аккаунт: там профиль браузера, аккаунт YouTube и отметка, есть ли на нём Premium.

</details>

<details>
<summary><b>На macOS Safari не работает или просит доступ</b></summary>

Safari хранит cookies в защищённой папке, и чтобы их прочитать, eCoda нужен полный доступ к диску:

Системные настройки → Конфиденциальность и безопасность → Полный доступ к диску → включить eCoda

После этого перезапусти приложение, и Safari появится в списке браузеров.

</details>

<details>
<summary><b>А что насчёт Linux?</b></summary>

Сборки под Linux пока нет. Код кросс-платформенный (Electron, youtubei.js и yt-dlp работают везде), просто руки не дошли собрать `.deb`/`.AppImage` и проверить. Если нужно, открой Issue или пришли PR.

</details>

## Благодарности

- Енота-маскота и логотип нарисовал [╻٭𝕊˙𖣐˙ℝ˙𝔸˙𝕊٭╹](https://t.me/S_O_R_A_S).
- Без [yt-dlp](https://github.com/yt-dlp/yt-dlp) и [youtubei.js](https://github.com/LuanRT/YouTube.js) этого приложения бы не было.
- Всё работает на [Electron](https://www.electronjs.org/), [Svelte](https://svelte.dev/) и [Deno](https://deno.com/). Шрифты — [Onest](https://fonts.google.com/specimen/Onest) и [Unbounded](https://fonts.google.com/specimen/Unbounded) (OFL).

## Лицензия

[AGPL-3.0](LICENSE). eCoda можно использовать, менять и распространять. Если выкладываешь изменённую версию, открой её исходный код под той же лицензией.

Версии до 1.11.0 включительно вышли под MIT, и для них она остаётся в силе.

eCoda — неофициальный клиент, не связанный с YouTube или Google, и сделан для личного использования. Уважай правила YouTube и местные законы.

Багрепорты и идеи пиши в [Issues](https://github.com/erneywhite/eCoda/issues). Если eCoda тебе пригодилась, можно [угостить кофе на Ko-fi](https://ko-fi.com/erneywhite).

<sub>Made with 🦝 by Erney White, 2026</sub>

---

<details>
<summary><h3>🇬🇧 English version</h3></summary>

<div align="center">

### Your YouTube Music as a real desktop app

[![Download](https://img.shields.io/github/v/release/erneywhite/eCoda?label=Download&style=for-the-badge&color=a22ff0)](https://github.com/erneywhite/eCoda/releases/latest)

</div>

eCoda is a desktop client for YouTube Music with its own window and its own player. Your music doesn't get lost among thirty browser tabs, and no background YT page holds a gigabyte of memory.

The look follows whatever is playing: the track's cover, blurred, is the background, and buttons and accents take its colour.

<p align="center">
  <img src="docs/screenshots/home-en.png" alt="eCoda main screen" width="820" />
</p>

## What it does

**Your music**

- Shows your real YT Music library: all your playlists, Liked Music, albums and subscriptions. What you have in the browser, you have here.
- Edits playlists: add and remove tracks with a right-click, and the changes go straight to YT. Likes sync too.
- Adds your plays to YouTube history, so YT Music recommendations take into account what you played in eCoda. Plays made offline wait for the network. You can turn this off in Settings.
- When a list ends, keeps going with similar tracks, like a YT Music radio. They show up as their own group in the queue.
- Lets you pick the browser profile and the YouTube account when there are several. You listen from the account that has Premium, and it doesn't flip between launches.

**Sound and player**

- Crossfades between tracks, 0 to 12 seconds.
- Has a 10-band equalizer with presets (Bass, Vocal, Rock and more) and manual sliders, ±12 dB per band.
- Plays to the device you choose (headphones, speakers, a virtual cable for streaming), independent of the system default.
- Doesn't go silent on hiccups: if a track's link expires or the network drops, eCoda asks for the track again and carries on from the same second; a track that won't load is skipped with a note about what happened.
- Remembers where you left off: close mid-track, reopen tomorrow, carry on from the same second.

**Comfort**

- Keeps the queue in view: on the right, a "Now playing" column with the cover, track radio and what plays next.
- Shrinks into an always-on-top mini-player, as a strip or a square with the cover.
- Answers to the Play/Pause/Next/Prev media keys and shows up in the system media controls: the Windows lock screen and macOS Control Center.
- Works from the keyboard: Space pauses, arrows seek and switch tracks, Ctrl+F opens search. The full list is in Settings.
- Downloads music to disk: a single track, a whole playlist or everything you've liked. Listen offline later, on a plane for example.
- Shares tracks: right-click a song → "Copy link".
- Helps streamers: pin an intro track first, reshuffle the rest in one click, reorder tracks by dragging.
- Closes to the tray, and the music keeps playing. If you'd rather it quit, switch the close button in Settings.
- Updates itself: a new version downloads in the background and installs when you quit eCoda, without interrupting the music.
- Speaks Russian and English.

## Download

<div align="center">

### [⬇️ Latest release on GitHub](https://github.com/erneywhite/eCoda/releases/latest)

</div>

| Platform | File | Size |
| --- | --- | --- |
| Windows 10/11 (x64) | `eCoda-Setup-<version>.exe` | ~170 MB |
| macOS 13+ (Apple Silicon — M1/M2/M3/M4) | `eCoda-<version>-arm64.dmg` | ~190 MB |

## Install

### Windows

1. Download the `.exe` from the link above and run it.
2. Windows Defender may warn about an unknown publisher. That happens with apps not signed by Microsoft (that's $300 a year, hard pass). Click "More info" → "Run anyway".
3. Step through the installer as usual.
4. Launch eCoda and pick the browser where you're already signed into YouTube. eCoda takes your session from there, no passwords needed. If the browser has several profiles or accounts, eCoda asks which one to use.

### macOS

1. Download the `.dmg`, open it and drag eCoda into Applications.
2. On first launch macOS will complain: the app isn't signed through the Apple Developer Program ($99 a year, also a pass). The way around it:
   - right-click eCoda in Applications → "Open";
   - click "Open" again in the dialog.

   You only do this once; after that eCoda opens with a normal double-click.
3. Pick a browser signed into YouTube, and eCoda reads the cookies from it.

## What you need

- Windows 10/11 x64, or macOS 13 Ventura or newer on Apple Silicon.
- A browser signed into YouTube. Almost all work: Firefox, Chrome, Edge, Brave, Opera, Vivaldi, Chromium, Whale, Safari (macOS only) and Firefox forks (Waterfox, LibreWolf, Floorp, Zen).
  > The browser doesn't need to stay open: eCoda reads the cookies when you connect and refreshes them itself when the session gets stale.
- YouTube Premium is recommended. With it, tracks come as 256 kbps Opus with no ad breaks. Without it eCoda still works, but with ads and at most 128 kbps.

No signup, no telemetry; everything stays on your disk.

## How to use it

After connecting a browser:

- Sidebar on the left: Home (your pinned playlists and YT recommendations), Library (your playlists and albums), Downloaded (what's saved to disk).
- Search is the field at the top, or Ctrl+F.
- Liked Music shows up in the sidebar as a pinned playlist on its own. Pin any other playlist with the "Pin" button in its header.
- Right-click a track for the menu: "Play next", "Add to queue", "Start radio", "Add to playlist", "Remove from playlist", "Copy link", "Pin position".
- The heart next to a track likes and unlikes it.
- On the right, the "Now playing" column with the cover and the queue. In a narrow window the column hides and the queue opens from a button in the player.
- The mini-player button is in the bottom player, next to the volume.
- Settings at the bottom of the sidebar are split into sections: General, Sound, Downloads, Keys, Account and About.

## FAQ

<details>
<summary><b>Is this legal?</b></summary>

eCoda is a client for YouTube. It talks to the same API as the official YT Music app and only plays what's available in your account.

It is, however, an unofficial client with no connection to YouTube or Google. Use it at your own risk and respect YouTube's terms.

</details>

<details>
<summary><b>Will there be a mobile version?</b></summary>

No, the project is desktop-only. Phones already have the official YT Music app, and it works fine.

</details>

<details>
<summary><b>Where are downloaded tracks stored?</b></summary>

- Windows: `%APPDATA%\ecoda\offline\`
- macOS: `~/Library/Application Support/ecoda/offline/`

You can open the folder from the app: Settings → Downloads → "Open folder". The same page has a "Check" button in case something downloaded went missing from the list after a crash.

</details>

<details>
<summary><b>How do updates work?</b></summary>

eCoda checks GitHub Releases every hour. With "Update automatically" on (Settings → General, on by default), a new version downloads in the background and installs when you quit the app, without interrupting the music. With it off, install the update from Settings → About or from the tray menu.

yt-dlp, which eCoda uses to get music from YouTube, updates on its own. When YouTube changes something on its side, tracks stop playing until yt-dlp catches up. eCoda checks for a new yt-dlp once a day and right after a track fails to load, then switches to it without updating the whole app. The current version is shown in Settings → About.

</details>

<details>
<summary><b>My browser has several accounts or profiles</b></summary>

eCoda shows the list and asks which one to use. The choice is remembered, so the account doesn't change between launches. Change it in Settings → Account: the browser profile, the YouTube account and whether it has Premium.

</details>

<details>
<summary><b>On macOS, Safari doesn't work or asks for permission</b></summary>

Safari keeps its cookies in a protected folder, and eCoda needs Full Disk Access to read them:

System Settings → Privacy & Security → Full Disk Access → enable eCoda

Then restart the app, and Safari appears in the browser list.

</details>

<details>
<summary><b>What about Linux?</b></summary>

No Linux build yet. The code is cross-platform (Electron, youtubei.js and yt-dlp run everywhere); I just haven't packaged a `.deb`/`.AppImage` and tested it. If you need it, open an Issue or send a PR.

</details>

## Credits

- The raccoon mascot and the logo were drawn by [╻٭𝕊˙𖣐˙ℝ˙𝔸˙𝕊٭╹](https://t.me/S_O_R_A_S).
- Without [yt-dlp](https://github.com/yt-dlp/yt-dlp) and [youtubei.js](https://github.com/LuanRT/YouTube.js) this app wouldn't exist.
- Everything runs on [Electron](https://www.electronjs.org/), [Svelte](https://svelte.dev/) and [Deno](https://deno.com/). Fonts: [Onest](https://fonts.google.com/specimen/Onest) and [Unbounded](https://fonts.google.com/specimen/Unbounded) (OFL).

## License

[AGPL-3.0](LICENSE). You may use, change and distribute eCoda. If you publish a modified version, you must publish its source code under the same license.

Versions up to and including 1.11.0 were released under MIT, and that still applies to them.

eCoda is an unofficial client, not affiliated with YouTube or Google, built for personal use. Respect YouTube's terms and your local laws.

Bug reports and ideas go to [Issues](https://github.com/erneywhite/eCoda/issues). If eCoda is useful to you, you can [buy me a coffee on Ko-fi](https://ko-fi.com/erneywhite).

<sub>Made with 🦝 by Erney White, 2026</sub>

</details>
