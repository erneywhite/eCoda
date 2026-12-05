// Тексты сайта на двух языках. Английская версия в корне, русская в /ru/.
// shortcut: пока только служебные строки каркаса; тексты страницы пишутся по
// обновлённому README, когда он появится в main.

export type Lang = 'en' | 'ru';

export interface Faq {
  q: string;
  a: string;
}

export interface Strings {
  htmlLang: Lang;
  /** <title> и og:title. */
  title: string;
  /** meta description, og:description, первая строка llms.txt. */
  description: string;
  download: {
    title: string;
    windows: string;
    macos: string;
    /** Формы слова «загрузка» для Intl.PluralRules. */
    countForms: Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };
  };
  faq: { title: string; items: Faq[] };
}

export const strings: Record<Lang, Strings> = {
  en: {
    htmlLang: 'en',
    title: 'eCoda: YouTube Music desktop app for Windows and macOS',
    description: 'eCoda is a desktop client for YouTube Music with its own window and player. Free and open source.',
    download: {
      title: 'Download',
      windows: 'Windows 10/11, x64',
      macos: 'macOS 13+, Apple Silicon',
      countForms: { one: 'download', other: 'downloads' },
    },
    faq: { title: 'Questions', items: [] },
  },
  ru: {
    htmlLang: 'ru',
    title: 'eCoda: YouTube Music как приложение для Windows и macOS',
    description: 'eCoda — десктопный клиент YouTube Music со своим окном и своим плеером. Бесплатный, с открытым кодом.',
    download: {
      title: 'Скачать',
      windows: 'Windows 10/11, x64',
      macos: 'macOS 13+, Apple Silicon',
      countForms: { one: 'загрузка', few: 'загрузки', many: 'загрузок', other: 'загрузки' },
    },
    faq: { title: 'Вопросы', items: [] },
  },
};
