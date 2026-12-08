// Тексты сайта на двух языках. Английская версия основная и лежит в корне, русская в /ru/.
// Факты — из README.md / README.ru.md репозитория. Русский текст на «ты».
// В заголовках |…| — слово, которое красится в акцентный цвет.

export type Lang = 'en' | 'ru';

export interface Faq {
  q: string;
  /** Абзацы ответа. `…` — моноширинный фрагмент (пути, имена файлов). */
  a: string[];
}
export interface Point {
  title: string;
  text: string;
}
export interface ComfortItem {
  /** Ключ значка в src/lib/icons.ts. */
  icon: string;
  title: string;
  text: string;
}

export interface Strings {
  htmlLang: Lang;
  title: string;
  description: string;
  /** Для JSON-LD: другие названия, под которыми программу ищут, и ключевые слова. */
  seo: { alternateNames: string[]; keywords: string[]; features: string[] };
  nav: {
    features: string;
    download: string;
    faq: string;
    lang: string;
    langShort: string;
    skip: string;
    menu: string;
    /** Кнопка списка разделов (телефон и узкое окно) и подпись боковой рельсы. */
    sections: string;
    /** Разделы страницы для рельсы и списка: id секции → короткое название. */
    list: { id: string; label: string }[];
  };
  hero: {
    title: string;
    lead: string;
    ctaFor: string;
    ctaAny: string;
    ctaMobile: string;
    other: string;
    meta: string;
    shotAlt: string;
  };
  colour: { title: string; text: string; next: string; nowPlaying: string; upNext: string; accent: string; mono: string };
  music: { title: string; text: string; points: Point[]; upNext: string; similar: string; shotAlt: string };
  sound: {
    title: string;
    text: string;
    points: Point[];
    shotAlt: string;
    presets: string[];
    hint: string;
    seconds: string;
    eqHint: string;
  };
  mini: { title: string; text: string; squareAlt: string; stripAlt: string };
  stream: {
    title: string;
    text: string;
    look: string;
    views: string[];
    background: string;
    plates: string[];
    frame: string;
    note: string;
    points: Point[];
    /** Выдуманный чат стрима: ники, реплики и пара на смену трека. */
    chat: { title: string; users: string[]; lines: string[]; ask: string; answer: string };
  };
  steady: { title: string; text: string; lost: string; back: string; resumed: string };
  comfort: { title: string; items: ComfortItem[]; settingsAlt: string; settingsCaption: string };
  needs: { title: string; items: Point[]; privacy: string };
  download: {
    title: string;
    lead: string;
    windows: string;
    macos: string;
    size: { windows: string; macos: string };
    countForms: Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };
    yours: string;
    all: string;
    winNote: string;
    macNote: string;
  };
  faq: { title: string; items: Faq[] };
  footer: {
    statement: string;
    kofi: string;
    kofiText: string;
    github: string;
    issues: string;
    license: string;
    disclaimer: string;
    credits: string;
    made: string;
  };
}

export const strings: Record<Lang, Strings> = {
  en: {
    htmlLang: 'en',
    title: 'eCoda: YouTube Music as a desktop app for Windows and macOS',
    description:
      'eCoda is a free, open-source desktop client for YouTube Music with its own window and player: your library, offline downloads, crossfade, a 10-band equalizer and a mini-player on top of other windows.',
    seo: {
      alternateNames: ['eCoda for YouTube Music', 'YouTube Music desktop app', 'YouTube Music desktop client'],
      keywords: [
        'YouTube Music desktop app',
        'YouTube Music client',
        'YouTube Music for Windows',
        'YouTube Music for Mac',
        'YouTube Music player',
        'YT Music desktop',
        'YouTube Music offline downloads',
        'YouTube Music equalizer',
        'YouTube Music mini player',
        'crossfade',
        'open source music player',
      ],
      features: [
        'Your YouTube Music library: playlists, Liked Music, albums, subscriptions',
        'Plays added to YouTube history',
        'Similar tracks when a list ends',
        'Browser profile, YouTube account and brand channel picker',
        'Colours from the album cover',
        'Crossfade 0–12 s',
        '10-band equalizer with presets',
        'Output device selection',
        'Always-on-top mini-player',
        'Offline downloads',
        'Media keys and system media controls',
        'Automatic updates',
      ],
    },
    nav: {
      features: 'Features',
      download: 'Download',
      faq: 'FAQ',
      lang: 'Русский',
      langShort: 'RU',
      skip: 'Skip to content',
      menu: 'Menu',
      sections: 'Sections',
      list: [
        { id: 'colour', label: 'Cover colours' },
        { id: 'music', label: 'Library' },
        { id: 'sound', label: 'Sound' },
        { id: 'mini', label: 'Mini-player' },
        { id: 'stream', label: 'On stream' },
        { id: 'steady', label: 'Never silent' },
        { id: 'comfort', label: 'Small things' },
        { id: 'download', label: 'Download' },
        { id: 'faq', label: 'FAQ' },
      ],
    },
    hero: {
      title: 'Your YouTube Music, |as a real desktop app|',
      lead: 'eCoda gives your music its own window and its own player. It doesn’t get lost among thirty browser tabs, and the look follows whatever is playing.',
      ctaFor: 'Download for',
      ctaAny: 'Download',
      ctaMobile: 'Get it for Windows or macOS',
      other: 'Other versions',
      meta: 'free · open source',
      shotAlt: 'eCoda main screen: pinned playlists, recommendations and the “Now playing” column',
    },
    colour: {
      title: 'It takes its |colour| from the cover',
      text: 'The blurred cover of the current track lies behind everything, and buttons and accents pick up its colour. When the track changes, the background flows into the new one. A black-and-white cover falls back to the eCoda violet. This page does the same as you scroll.',
      next: 'Next track',
      nowPlaying: 'Now playing',
      upNext: 'Up next',
      accent: 'Accent',
      mono: 'Black-and-white cover: back to violet',
    },
    music: {
      title: 'Your library, |not a copy| of it',
      text: 'All your playlists, Liked Music, albums and subscriptions, exactly as in the browser. Edit playlists with a right-click and the changes go straight to YouTube. Likes sync too.',
      points: [
        { title: 'Similar tracks when a list ends', text: 'Like a YT Music radio. They show up as their own group in the queue.' },
        { title: 'Plays go to your YouTube history', text: 'YT Music recommendations take into account what you played in eCoda. Offline plays wait for the network.' },
        { title: 'The right account', text: 'Several browser profiles, YouTube accounts or brand channels? Pick the one you need, and it won’t flip between launches.' },
      ],
      upNext: 'Up next',
      similar: 'Similar tracks',
      shotAlt: 'A playlist in eCoda: the track list and the “Now playing” column with the queue',
    },
    sound: {
      title: 'Sound |the way you like it|',
      text: 'Crossfade from 0 to 12 seconds, a 10-band equalizer with presets and ±12 dB sliders, and output to the device you choose: headphones, speakers or a virtual cable for your stream, whatever the system default is.',
      points: [],
      shotAlt: 'eCoda settings, Sound: output device, crossfade and the equalizer',
      presets: ['Flat', 'Bass', 'Treble', 'Vocal', 'Rock', 'Pop', 'Electronic', 'Jazz', 'Classical', 'Hip-Hop'],
      hint: 'Preset “{p}”. Sliders ±12 dB.',
      seconds: 's',
      eqHint: 'The presets on the screenshot are live: click one.',
    },
    mini: {
      title: 'A mini-player |on top| of everything',
      text: 'One click shrinks eCoda into a small window that stays above other apps: a square with the cover or a thin strip. Skip tracks, like and change the volume without leaving what you’re doing.',
      squareAlt: 'Mini-player as a square with the cover',
      stripAlt: 'Mini-player as a strip',
    },
    stream: {
      title: 'Show what’s playing |on stream|',
      text: 'A widget for OBS: add it as a Browser source, and viewers see the cover, the title, the next track and a visualizer that moves to the real sound. Four looks, your own colours and gradients, presets for different stream designs.',
      look: 'Look',
      views: ['Card', 'Strip', 'Cover', 'Text'],
      background: 'Background',
      plates: ['From cover', 'Dark', 'Light', 'Gradient'],
      frame: 'Demo of the eCoda widget in an OBS scene',
      note: 'The tracks are made up. The widget code is real, and so are the reviews in the chat <3',
      chat: {
        title: 'Stream chat',
        users: ['nightowl', 'pixel_fox', 'mira.wav', 'lofi_dan', 'kettle', 'zuzu', 'rainy_77', 'bassbox'],
        lines: [
          'wow, nice player 👀',
          'hi YouTube!',
          'what app is that?',
          'the visualizer actually follows the music',
          'this playlist is a vibe',
          'the colours change with the cover 😍',
          'turn it up!',
          'is it free?',
          'eCoda, I think',
          'what a transition',
          'love the strip view',
          'gg',
        ],
        ask: 'what’s this track?',
        answer: 'it’s on the widget 🙂',
      },
      points: [
        { title: 'In OBS', text: 'A Browser source the size of your scene, 1920 × 1080. Put the widget in any of nine spots and scale it from 50 to 150 %.' },
        { title: 'When to show it', text: 'All the time, or for a few seconds after the track changes. It can hide while the music is paused.' },
        { title: 'Only while it’s on', text: 'Off by default. Turn it on in Settings → Streaming; the local server on 127.0.0.1 runs only while the widget is on.' },
      ],
    },
    steady: {
      title: 'It doesn’t |go silent|',
      text: 'If a track’s link expires or the network drops, eCoda asks for the track again and carries on from the same second. A track that won’t load is skipped, and you’ll see why. Close it mid-track, reopen tomorrow, and it picks up where you stopped.',
      lost: 'Network lost',
      back: 'Reconnecting…',
      resumed: 'Carrying on from',
    },
    comfort: {
      title: 'Small things you notice |along the way|',
      items: [
        { icon: 'keys', title: 'Media keys', text: 'Play/Pause/Next/Prev, the Windows lock screen and macOS Control Center.' },
        { icon: 'keyboard', title: 'Keyboard', text: 'Space pauses, arrows seek and switch tracks, Ctrl+F opens search.' },
        { icon: 'download', title: 'Offline', text: 'A track, a whole playlist or everything you liked, saved to disk. Handy on a plane.' },
        { icon: 'stream', title: 'For streamers', text: 'Pin an intro first, shuffle the rest in one click, reorder by dragging.' },
        { icon: 'link', title: 'Share a track', text: 'Right-click a song → “Copy link”.' },
        { icon: 'tray', title: 'Tray', text: 'The close button sends eCoda to the tray and the music keeps playing. Or make it quit, if you prefer.' },
        { icon: 'update', title: 'Updates itself', text: 'A new version downloads in the background and installs when you quit. The music isn’t interrupted.' },
        { icon: 'lang', title: 'English and Russian', text: 'The whole interface and the error messages.' },
      ],
      settingsAlt: 'eCoda settings, General: language, close button, similar tracks, YouTube history and auto-update',
      settingsCaption: 'Settings → General: similar tracks, YouTube history and updates are switches.',
    },
    needs: {
      title: 'What you need',
      items: [
        { title: 'A computer', text: 'Windows 10/11 x64, or macOS 13 Ventura or newer on Apple Silicon.' },
        {
          title: 'A browser signed into YouTube',
          text: 'Firefox, Chrome, Edge, Brave, Opera, Vivaldi, Chromium, Whale, Safari on a Mac and Firefox forks. It doesn’t have to stay open: eCoda reads the cookies when you connect and refreshes them itself.',
        },
        { title: 'YouTube Premium', text: 'YouTube gives audio to third-party apps only on Premium accounts. With it, tracks come as 256 kbps Opus with no ad breaks; without it, tracks usually won’t play, though your library and playlists still open.' },
      ],
      privacy: 'No signup, no telemetry. Everything stays on your disk.',
    },
    download: {
      title: 'Download eCoda',
      lead: 'Free, from GitHub Releases. After installing, pick the browser where you’re signed into a YouTube account with Premium; no passwords needed.',
      windows: 'Windows 10/11, x64',
      macos: 'macOS 13+, Apple Silicon',
      size: { windows: '~170 MB', macos: '~190 MB' },
      countForms: { one: 'download', other: 'downloads' },
      yours: 'Your system',
      all: 'All releases and changelogs',
      winNote: 'Windows Defender may warn about an unknown publisher: the app isn’t signed by Microsoft. Click “More info” → “Run anyway”.',
      macNote: 'macOS will complain on first launch: the app isn’t signed by Apple. Right-click eCoda in Applications → “Open”, then “Open” again. Only once.',
    },
    faq: {
      title: 'Questions',
      items: [
        {
          q: 'Is this legal?',
          a: [
            'eCoda is a client for YouTube. It talks to the same API as the official YT Music app and only plays what’s available in your account.',
            'It is, however, an unofficial client with no connection to YouTube or Google. Use it at your own risk and respect YouTube’s terms.',
          ],
        },
        {
          q: 'I don’t have YouTube Premium',
          a: [
            'For accounts without Premium, YouTube asks third-party apps for an extra proof-of-origin token (PO token) before it hands out audio. eCoda doesn’t generate these tokens, so without Premium tracks usually won’t play or download, and eCoda says so in the error message. For everyday use you need Premium.',
            'For reference: eCoda gets music through yt-dlp, and yt-dlp picks up its own plugins from the standard plugin folder, eCoda’s copy included. eCoda doesn’t ship, install or support such plugins; what they are and how they work is described in the [yt-dlp documentation](https://github.com/yt-dlp/yt-dlp#plugins).',
          ],
        },
        { q: 'Will there be a mobile version?', a: ['No, the project is desktop-only. Phones already have the official YT Music app, and it works fine.'] },
        {
          q: 'Where are downloaded tracks stored?',
          a: [
            'Windows: `%APPDATA%\\ecoda\\offline\\`. macOS: `~/Library/Application Support/ecoda/offline/`.',
            'You can open the folder from the app: Settings → Downloads → “Open folder”.',
          ],
        },
        {
          q: 'How do updates work?',
          a: [
            'eCoda checks GitHub Releases every hour. With “Update automatically” on (the default), a new version downloads in the background and installs when you quit the app. With it off, install the update from Settings → About or from the tray menu.',
            'yt-dlp, which eCoda uses to get music from YouTube, updates on its own: eCoda checks for a new version once a day and right after a track fails to load.',
          ],
        },
        {
          q: 'My browser has several accounts or profiles',
          a: [
            'eCoda shows the list and asks which one to use. The choice is remembered. Change it in Settings → Account.',
            'Brand channels of a Google account are listed right under it: likes, playlists and history then go to the chosen channel, and Premium comes from the Google account.',
          ],
        },
        {
          q: 'On macOS, Safari doesn’t work',
          a: ['Safari keeps its cookies in a protected folder. Give eCoda Full Disk Access: System Settings → Privacy & Security → Full Disk Access. Then restart the app.'],
        },
        {
          q: 'What about Linux?',
          a: ['No Linux build yet. The code is cross-platform; it just hasn’t been packaged and tested. If you need it, open an Issue or send a PR.'],
        },
      ],
    },
    footer: {
      statement: 'Music in its own window.',
      kofi: 'Buy me a coffee on Ko-fi',
      kofiText: 'eCoda is free. If it’s useful to you, you can support it on Ko-fi.',
      github: 'Source code',
      issues: 'Bugs and ideas',
      license: 'License: AGPL-3.0',
      disclaimer: 'eCoda is an unofficial client, not affiliated with YouTube or Google.',
      credits: 'Built on {ytdlp} and {ytjs}.',
      made: 'Made with 🦝 by Erney White',
    },
  },

  ru: {
    htmlLang: 'ru',
    title: 'eCoda: YouTube Music как приложение для Windows и macOS',
    description:
      'eCoda — бесплатный десктопный клиент YouTube Music с открытым кодом. Своё окно и свой плеер: твоя библиотека, офлайн-загрузки, кроссфейд, 10-полосный эквалайзер и мини-плеер поверх окон.',
    seo: {
      alternateNames: ['eCoda для YouTube Music', 'YouTube Music для компьютера', 'клиент YouTube Music'],
      keywords: [
        'YouTube Music на компьютер',
        'YouTube Music для Windows',
        'YouTube Music для Mac',
        'клиент YouTube Music',
        'приложение YouTube Music для ПК',
        'плеер YouTube Music',
        'YouTube Music офлайн',
        'эквалайзер YouTube Music',
        'мини-плеер',
        'кроссфейд',
        'музыкальный плеер с открытым кодом',
      ],
      features: [
        'Твоя библиотека YouTube Music: плейлисты, «Понравившаяся музыка», альбомы, подписки',
        'Прослушивания в истории YouTube',
        'Похожие треки, когда список закончился',
        'Выбор профиля браузера, аккаунта YouTube и канала бренда',
        'Цвета от обложки трека',
        'Кроссфейд 0–12 с',
        '10-полосный эквалайзер с пресетами',
        'Выбор устройства вывода',
        'Мини-плеер поверх окон',
        'Офлайн-загрузки',
        'Медиаклавиши и системная панель музыки',
        'Автообновление',
      ],
    },
    nav: {
      features: 'Возможности',
      download: 'Скачать',
      faq: 'Вопросы',
      lang: 'English',
      langShort: 'EN',
      skip: 'К содержимому',
      menu: 'Меню',
      sections: 'Разделы',
      list: [
        { id: 'colour', label: 'Цвет от обложки' },
        { id: 'music', label: 'Библиотека' },
        { id: 'sound', label: 'Звук' },
        { id: 'mini', label: 'Мини-плеер' },
        { id: 'stream', label: 'Стрим' },
        { id: 'steady', label: 'Не замолкает' },
        { id: 'comfort', label: 'Мелочи' },
        { id: 'download', label: 'Скачать' },
        { id: 'faq', label: 'Вопросы' },
      ],
    },
    hero: {
      title: 'Твой YouTube Music |как обычное приложение|',
      lead: 'У музыки своё окно и свой плеер. Она не теряется среди тридцати вкладок браузера, а оформление подстраивается под то, что играет.',
      ctaFor: 'Скачать для',
      ctaAny: 'Скачать',
      ctaMobile: 'Есть для Windows и macOS',
      other: 'Другие версии',
      meta: 'бесплатно · открытый код',
      shotAlt: 'Главный экран eCoda: закреплённые плейлисты, рекомендации и колонка «Сейчас играет»',
    },
    colour: {
      title: 'Красится |под обложку|',
      text: 'За всем лежит размытая обложка трека, а кнопки и акценты берут её цвет. Когда трек сменяется, фон плавно перетекает в новый цвет. Если обложка чёрно-белая, остаётся фирменный фиолетовый. Эта страница при прокрутке делает так же.',
      next: 'Следующий трек',
      nowPlaying: 'Сейчас играет',
      upNext: 'Дальше в очереди',
      accent: 'Акцент',
      mono: 'Чёрно-белая обложка: снова фиолетовый',
    },
    music: {
      title: 'Твоя библиотека, |а не её копия|',
      text: 'Все плейлисты, «Понравившаяся музыка», альбомы и подписки, как в браузере. Плейлисты правятся правым кликом, и изменения сразу уходят в YouTube. Лайки тоже синхронизируются.',
      points: [
        { title: 'Похожие треки, когда список кончился', text: 'Как радио в YT Music. В очереди они идут отдельной группой.' },
        { title: 'Прослушивания попадают в историю YouTube', text: 'Рекомендации YT Music учитывают и то, что ты слушал в eCoda. Без интернета прослушивания дождутся сети.' },
        { title: 'Нужный аккаунт', text: 'Несколько профилей браузера, аккаунтов YouTube или каналов бренда? Выбери нужный, и он не будет скакать между запусками.' },
      ],
      upNext: 'Дальше в очереди',
      similar: 'Похожие треки',
      shotAlt: 'Плейлист в eCoda: список треков и колонка «Сейчас играет» с очередью',
    },
    sound: {
      title: 'Звук |под тебя|',
      text: 'Кроссфейд от 0 до 12 секунд, 10-полосный эквалайзер с пресетами и ползунками ±12 дБ, вывод в выбранное устройство: наушники, колонки или виртуальный кабель для стрима, что бы ни стояло в системе по умолчанию.',
      points: [],
      shotAlt: 'Настройки eCoda, раздел «Звук»: устройство вывода, кроссфейд и эквалайзер',
      presets: ['Ровно', 'Бас', 'Высокие', 'Вокал', 'Рок', 'Поп', 'Электроника', 'Джаз', 'Классика', 'Хип-хоп'],
      hint: 'Пресет «{p}». Ползунки ±12 дБ.',
      seconds: 'с',
      eqHint: 'Пресеты на скриншоте живые, их можно нажимать.',
    },
    mini: {
      title: 'Мини-плеер |поверх| всех окон',
      text: 'Один клик, и eCoda сворачивается в маленькое окно над остальными программами: квадратик с обложкой или тонкую полоску. Переключай треки, ставь лайки и крути громкость, не отрываясь от дела.',
      squareAlt: 'Мини-плеер квадратиком с обложкой',
      stripAlt: 'Мини-плеер полоской',
    },
    stream: {
      title: 'Покажи на стриме, |что играет|',
      text: 'Виджет для OBS: добавляешь его как источник «Браузер», и зрители видят обложку, название, следующий трек и визуализатор, который двигается под настоящий звук. Четыре вида, свои цвета и градиенты, пресеты под разное оформление стрима.',
      look: 'Вид',
      views: ['Карточка', 'Полоса', 'Обложка', 'Текст'],
      background: 'Фон',
      plates: ['Из обложки', 'Тёмный', 'Светлый', 'Градиент'],
      frame: 'Демонстрация виджета eCoda в сцене OBS',
      note: 'Треки выдуманные. А вот код виджета настоящий, как и отзывы в чате <3',
      chat: {
        title: 'Чат стрима',
        users: ['nightowl', 'pixel_fox', 'mira.wav', 'lofi_dan', 'kettle', 'zuzu', 'rainy_77', 'bassbox'],
        lines: [
          'вау, крутой плеер 👀',
          'привет ютуб!',
          'что за прога?',
          'визуализатор прям под музыку',
          'кайфовый плейлист',
          'цвет меняется под обложку 😍',
          'сделай погромче!',
          'а это бесплатно?',
          'eCoda вроде',
          'какой переход красивый',
          'полоска снизу топ',
          'лайк',
        ],
        ask: 'что за трек?',
        answer: 'на виджете же написано 🙂',
      },
      points: [
        { title: 'В OBS', text: 'Источник «Браузер» размером со сцену, 1920 × 1080. Виджет ставится в одну из девяти точек экрана, размер от 50 до 150 %.' },
        { title: 'Когда показывать', text: 'Всё время или несколько секунд после смены трека. На паузе может прятаться.' },
        { title: 'Только пока включён', text: 'По умолчанию выключен. Включается в Настройках → Для стрима, локальный сервер на 127.0.0.1 работает, только пока виджет включён.' },
      ],
    },
    steady: {
      title: 'Не |замолкает|',
      text: 'Если ссылка на трек протухла или пропала сеть, eCoda сама запрашивает трек заново и продолжает с той же секунды. Трек, который не грузится, пропускает и говорит, что случилось. Закрыл посреди трека, открыл назавтра, и музыка играет с того же места.',
      lost: 'Сеть пропала',
      back: 'Подключаюсь…',
      resumed: 'Продолжаю с',
    },
    comfort: {
      title: 'Мелочи, которые замечаешь |по ходу|',
      items: [
        { icon: 'keys', title: 'Медиаклавиши', text: 'Play/Pause/Next/Prev, экран блокировки Windows и Пункт управления macOS.' },
        { icon: 'keyboard', title: 'Клавиатура', text: 'Пробел ставит на паузу, стрелки перематывают и переключают треки, Ctrl+F открывает поиск.' },
        { icon: 'download', title: 'Офлайн', text: 'Трек, плейлист целиком или всё, что лайкнул, на диске. Пригодится в самолёте.' },
        { icon: 'stream', title: 'Для стримеров', text: 'Интро закрепляется первым, остальное тасуется в один клик, порядок меняется перетаскиванием.' },
        { icon: 'link', title: 'Поделиться треком', text: 'Правый клик по песне → «Скопировать ссылку».' },
        { icon: 'tray', title: 'Трей', text: 'Крестик убирает eCoda в трей, и музыка играет дальше. Можно переключить крестик на выход.' },
        { icon: 'update', title: 'Обновляется сама', text: 'Новая версия скачивается в фоне и ставится, когда выходишь из программы. Музыку это не прерывает.' },
        { icon: 'lang', title: 'Русский и английский', text: 'Весь интерфейс и тексты ошибок.' },
      ],
      settingsAlt: 'Настройки eCoda, раздел «Общие»: язык, крестик окна, похожие треки, история YouTube и автообновление',
      settingsCaption: 'Настройки → Общие: похожие треки, история YouTube и обновления включаются переключателями.',
    },
    needs: {
      title: 'Что нужно',
      items: [
        { title: 'Компьютер', text: 'Windows 10/11 x64 или macOS 13 Ventura и новее на Apple Silicon.' },
        {
          title: 'Браузер, где ты залогинен на YouTube',
          text: 'Firefox, Chrome, Edge, Brave, Opera, Vivaldi, Chromium, Whale, Safari на Mac и форки Firefox. Держать его открытым не нужно: eCoda читает cookies при подключении и сама их освежает.',
        },
        { title: 'YouTube Premium', text: 'YouTube отдаёт звук сторонним приложениям только для аккаунтов с Premium. С ним треки идут в 256 kbps Opus и без рекламных пауз, без него обычно не играют, хотя библиотека и плейлисты открываются.' },
      ],
      privacy: 'Регистрации и телеметрии нет, всё хранится у тебя на диске.',
    },
    download: {
      title: 'Скачать eCoda',
      lead: 'Бесплатно, с GitHub Releases. После установки выбери браузер, в котором ты залогинен в аккаунт YouTube с Premium, пароли вводить не нужно.',
      windows: 'Windows 10/11, x64',
      macos: 'macOS 13+, Apple Silicon',
      size: { windows: '~170 МБ', macos: '~190 МБ' },
      countForms: { one: 'загрузка', few: 'загрузки', many: 'загрузок', other: 'загрузки' },
      yours: 'Твоя система',
      all: 'Все версии и списки изменений',
      winNote: 'Защитник Windows может предупредить, что издатель неизвестен: у приложения нет подписи Microsoft. Жми «Подробнее» → «Выполнить в любом случае».',
      macNote: 'При первом запуске macOS заругается: приложение не подписано Apple. Правый клик по eCoda в «Программах» → «Открыть», и ещё раз «Открыть». Это нужно один раз.',
    },
    faq: {
      title: 'Вопросы',
      items: [
        {
          q: 'Это легально?',
          a: [
            'eCoda — клиент к YouTube. Он ходит в тот же API, что и официальный YT Music, и играет только то, что доступно в твоём аккаунте.',
            'При этом клиент неофициальный и с YouTube и Google никак не связан. Используй на свой страх и риск и уважай правила YouTube.',
          ],
        },
        {
          q: 'У меня нет YouTube Premium',
          a: [
            'Для аккаунтов без Premium YouTube требует от сторонних приложений дополнительный токен подтверждения (PO token), прежде чем отдать звук. eCoda такие токены не генерирует, поэтому без Premium треки обычно не играют и не скачиваются, и eCoda прямо пишет об этом в ошибке. Для нормальной работы eCoda нужен Premium.',
            'Для справки: eCoda получает музыку через yt-dlp, а yt-dlp подхватывает свои плагины из стандартной папки плагинов, в том числе и копия внутри eCoda. eCoda такие плагины не поставляет, не устанавливает и не поддерживает. Что это и как работает, описано в [документации yt-dlp](https://github.com/yt-dlp/yt-dlp#plugins).',
          ],
        },
        { q: 'Будет ли мобильная версия?', a: ['Нет, проект только для десктопа. На телефонах есть официальное приложение YT Music, и оно отлично работает.'] },
        {
          q: 'Где хранятся скачанные треки?',
          a: [
            'Windows: `%APPDATA%\\ecoda\\offline\\`. macOS: `~/Library/Application Support/ecoda/offline/`.',
            'Папку можно открыть прямо из приложения: Настройки → Скачивание → «Открыть папку».',
          ],
        },
        {
          q: 'Как работают обновления?',
          a: [
            'eCoda раз в час проверяет GitHub Releases. Если включено «Обновляться автоматически» (по умолчанию включено), новая версия скачивается в фоне и ставится, когда ты выходишь из программы. Если выключить, обновление ставится в Настройках → О программе или из меню в трее.',
            'yt-dlp, через который eCoda достаёт музыку с YouTube, обновляется отдельно: eCoda проверяет его раз в сутки и сразу после неудачной попытки включить трек.',
          ],
        },
        {
          q: 'У меня в браузере несколько аккаунтов или профилей',
          a: [
            'eCoda покажет список и спросит, какой взять. Выбор запоминается. Поменять его можно в Настройках → Аккаунт.',
            'Если у аккаунта Google есть каналы бренда, они видны прямо под ним: лайки, плейлисты и история тогда идут на выбранный канал, а Premium берётся от аккаунта Google.',
          ],
        },
        {
          q: 'На macOS не работает Safari',
          a: ['Safari хранит cookies в защищённой папке. Дай eCoda полный доступ к диску: Системные настройки → Конфиденциальность и безопасность → Полный доступ к диску. Потом перезапусти приложение.'],
        },
        {
          q: 'А что насчёт Linux?',
          a: ['Сборки под Linux пока нет. Код кросс-платформенный, просто руки не дошли собрать и проверить. Если нужно, открой Issue или пришли PR.'],
        },
      ],
    },
    footer: {
      statement: 'Музыка в своём окне.',
      kofi: 'Угостить кофе на Ko-fi',
      kofiText: 'eCoda бесплатная. Если она тебе пригодилась, можно поддержать её на Ko-fi.',
      github: 'Исходный код',
      issues: 'Баги и идеи',
      license: 'Лицензия: AGPL-3.0',
      disclaimer: 'eCoda — неофициальный клиент, не связанный с YouTube или Google.',
      credits: 'Работает на {ytdlp} и {ytjs}.',
      made: 'Made with 🦝 by Erney White',
    },
  },
};
