// Живые сцены страницы. Общая идея как в самом приложении: у страницы нет постоянного
// цвета, каждая секция «ставит свой трек», и фон с акцентами перетекают в его цвета.
import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { SplitText } from 'gsap/SplitText';
import Lenis from 'lenis';
import 'lenis/dist/lenis.css';
import { EQ_PRESETS } from '../lib/eq';

gsap.registerPlugin(ScrollTrigger, SplitText);

export interface SceneData {
  covers: { title: string; artist: string; time: string; art: string; accent: string; accent2: string; rgb: string }[];
  mono: number;
  brand: { accent: string; accent2: string; rgb: string };
  sunset: { accent: string; accent2: string; rgb: string };
  hint: string;
  presets: string[];
  seconds: string;
  steady: { lost: string; back: string; resumed: string };
}

type Pal = { key: string; accent: string; accent2: string; rgb: string };

const $ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector<T>(sel)!;
const $$ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) => Array.from(root.querySelectorAll<T>(sel));
const reduceQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
const reduce = () => reduceQuery.matches;
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const secs = (t: string) => {
  const [m, s] = t.split(':').map(Number);
  return m * 60 + s;
};

export function initScenes(data: SceneData) {
  const root = document.documentElement;

  // ── Палитра страницы ────────────────────────────────────────────────
  const pals: Record<string, Pal> = {
    brand: { key: 'brand', ...data.brand },
    sunset: { key: 'sunset', ...data.sunset },
  };
  // Серая обложка рисует фирменный фиолетовый фон: так делает и приложение.
  const coverPal = (i: number): Pal => ({ key: i === data.mono ? 'brand' : `c${i}`, ...data.covers[i] });
  const layers = $$('[data-amb]');
  let palKey = 'brand';
  function setPalette(p: Pal, dur = 1.1) {
    if (p.key === palKey && root.style.getPropertyValue('--accent') === p.accent) return;
    palKey = p.key;
    const d = reduce() ? 0 : dur;
    layers.forEach((el) => gsap.to(el, { opacity: el.dataset.amb === p.key ? 1 : 0, duration: d, ease: 'power2.inOut', overwrite: true }));
    gsap.to(root, { '--accent': p.accent, '--accent-2': p.accent2, '--accent-rgb': p.rgb, duration: d, ease: 'power2.inOut', overwrite: true });
  }
  gsap.set(root, { '--accent': data.brand.accent, '--accent-2': data.brand.accent2, '--accent-rgb': data.brand.rgb });

  // Секции с data-palette красят страницу, пока находятся посередине экрана.
  function paletteTriggers() {
    $$('[data-palette]').forEach((el) => {
      ScrollTrigger.create({
        trigger: el,
        start: 'top 55%',
        end: 'bottom 55%',
        onToggle: (s) => s.isActive && el !== heroEl && setPalette(pals[el.dataset.palette!]),
        onEnterBack: () => el === heroEl && setPalette(pals.sunset),
      });
    });
  }

  // ── Шапка ───────────────────────────────────────────────────────────
  const top = $('[data-top]');
  const onScroll = () => top.classList.toggle('scrolled', window.scrollY > 8);
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  // ── Разделы: шторка в шапке (узко) ──────────────────────────────────
  // Переходы по якорям плавные сами: их перехватывает Lenis (anchors).
  const secBtn = $<HTMLButtonElement>('[data-sec-btn]');
  const secSheet = $('[data-sec-sheet]');
  const secLinks = $$<HTMLAnchorElement>('[data-sec-link]');
  const setSheet = (open: boolean) => {
    secSheet.hidden = !open;
    secBtn.setAttribute('aria-expanded', String(open));
  };
  secBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    setSheet(secSheet.hidden);
  });
  secLinks.forEach((a) => a.addEventListener('click', () => setSheet(false)));
  document.addEventListener('click', (e) => {
    if (!secSheet.hidden && !secSheet.contains(e.target as Node)) setSheet(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !secSheet.hidden) {
      setSheet(false);
      secBtn.focus();
    }
  });
  const sectionEls = secLinks.map((a) => document.getElementById(a.dataset.secLink!)!);
  // Текущий раздел: последний, чей верх выше 40 % экрана; в самом низу — последний.
  const activeSection = () => {
    let active = -1;
    sectionEls.forEach((el, i) => {
      if (el.getBoundingClientRect().top <= window.innerHeight * 0.4) active = i;
    });
    const max = document.documentElement.scrollHeight - window.innerHeight;
    if (max > 0 && window.scrollY >= max - 2) active = sectionEls.length - 1;
    return active;
  };
  const markSheet = () => {
    const i = activeSection();
    secLinks.forEach((a, k) => a.classList.toggle('on', k === i));
  };
  window.addEventListener('scroll', markSheet, { passive: true });

  // ── Плавная прокрутка ───────────────────────────────────────────────
  // Lenis сглаживает колесо, прокрутка остаётся родной (sticky и якоря работают).
  let lenis: Lenis | null = null;
  if (!reduce()) {
    lenis = new Lenis({ lerp: 0.1, anchors: { offset: -84 }, autoRaf: false });
    lenis.on('scroll', ScrollTrigger.update);
    gsap.ticker.add((time) => lenis?.raf(time * 1000));
    gsap.ticker.lagSmoothing(0);
  }
  const scrollTo = (y: number) => (lenis ? lenis.scrollTo(y, { duration: 1 }) : window.scrollTo({ top: y }));

  // ── Рельса (как у Clipwire): полоса прогресса прокрутки с рисками разделов ──
  function initRail() {
    if (!window.matchMedia('(min-width: 1024px) and (pointer: fine)').matches) return;
    const railEl = $('[data-rail]');
    document.documentElement.classList.add('has-rail');
    const fill = $('[data-rail-fill]');
    const ticks = $$<HTMLButtonElement>('[data-rail-tick]');
    const targets = ticks.map((b) => document.getElementById(b.dataset.target!)!);
    const HEADER = 84;
    const maxScroll = () => Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    const topOf = (i: number) => Math.min(maxScroll(), targets[i].getBoundingClientRect().top + window.scrollY - HEADER);
    const update = () => {
      const p = Math.min(1, Math.max(0, window.scrollY / maxScroll()));
      fill.style.transform = `scaleY(${p})`;
      const active = activeSection();
      ticks.forEach((b, i) => {
        b.classList.toggle('on', i === active);
        if (i === active) b.setAttribute('aria-current', 'true');
        else b.removeAttribute('aria-current');
      });
    };
    const layout = () => {
      const m = maxScroll();
      ticks.forEach((b, i) => (b.style.top = `${(Math.max(0, topOf(i)) / m) * 100}%`));
      update();
    };
    const go = (y: number) => {
      if (lenis) lenis.scrollTo(y, { duration: 1.1, easing: (t: number) => 1 - Math.pow(1 - t, 4) });
      else window.scrollTo({ top: y });
    };
    ticks.forEach((b, i) => b.addEventListener('click', () => go(topOf(i))));

    // Клик по полосе едет плавно (рядом с риской — к её разделу), перетаскивание
    // двигает страницу сразу, как обычный ползунок.
    const SNAP = 14;
    let down: { y: number } | null = null;
    let dragging = false;
    const ratio = (clientY: number) => {
      const r = railEl.getBoundingClientRect();
      return Math.min(1, Math.max(0, (clientY - r.top) / r.height));
    };
    const nearestTick = (clientY: number) => {
      let best = -1;
      let dist = SNAP;
      ticks.forEach((t, i) => {
        const r = t.getBoundingClientRect();
        const d = Math.abs(r.top + r.height / 2 - clientY);
        if (d <= dist) {
          dist = d;
          best = i;
        }
      });
      return best;
    };
    railEl.addEventListener('pointerdown', (e) => {
      if ((e.target as Element).closest('[data-rail-tick]')) return;
      down = { y: e.clientY };
      try {
        railEl.setPointerCapture(e.pointerId);
      } catch {
        /* без захвата перетаскивание просто кончится на краю полосы */
      }
    });
    railEl.addEventListener('pointermove', (e) => {
      if (!down) return;
      if (!dragging && Math.abs(e.clientY - down.y) < 4) return;
      dragging = true;
      const y = ratio(e.clientY) * maxScroll();
      if (lenis) lenis.scrollTo(y, { immediate: true });
      else window.scrollTo(0, y);
    });
    railEl.addEventListener('pointerup', (e) => {
      if (down && !dragging) {
        const i = nearestTick(e.clientY);
        go(i >= 0 ? topOf(i) : ratio(e.clientY) * maxScroll());
      }
      down = null;
      dragging = false;
    });
    railEl.addEventListener('pointercancel', () => {
      down = null;
      dragging = false;
    });
    window.addEventListener('scroll', update, { passive: true });
    // Сцена обложек закреплена и удлиняет страницу: риски пересчитываются после refresh.
    ScrollTrigger.addEventListener('refresh', layout);
    window.addEventListener('resize', layout);
    layout();
  }
  initRail();

  // Логотип ведёт на эту же страницу: вместо перезагрузки плавно едем наверх.
  $<HTMLAnchorElement>('.logo').addEventListener('click', (e) => {
    const a = e.currentTarget as HTMLAnchorElement;
    if (a.pathname !== location.pathname || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    if (lenis) lenis.scrollTo(0, { duration: Math.min(2.2, 0.8 + window.scrollY / 6000), easing: (t: number) => 1 - Math.pow(1 - t, 4) });
    else window.scrollTo({ top: 0 });
    history.replaceState(null, '', a.pathname);
  });

  // ── Герой ───────────────────────────────────────────────────────────
  const heroEl = $('[data-hero]');
  function heroIntro(motion: boolean) {
    const shot = $('[data-hero-shot] img');
    if (!motion) {
      setPalette(pals.sunset, 0);
      return;
    }
    const split = SplitText.create('[data-split]', { type: 'words', mask: 'words' });
    const tl = gsap.timeline({ defaults: { ease: 'power3.out' } });
    tl.from(split.words, { yPercent: 110, duration: 0.9, stagger: 0.06 })
      .from('[data-hero-fade]', { autoAlpha: 0, y: 16, duration: 0.7, stagger: 0.08 }, 0.35)
      .from(shot, { autoAlpha: 0, y: 28, duration: 1.1, ease: 'power2.out' }, 0.5)
      // Трек «заиграл»: страница перетекает из фирменного фиолетового в цвета обложки со скриншота.
      .call(() => setPalette(pals.sunset, 2), [], 1.1);
  }

  // ── Красится под обложку ────────────────────────────────────────────
  const colour = $('[data-colour]');
  const arts = $$('[data-art]', colour);
  const npTitle = $('[data-np-title]', colour);
  const npArtist = $('[data-np-artist]', colour);
  const npDur = $('[data-np-dur]', colour);
  const npCur = $('[data-np-cur]', colour);
  const npFill = $('[data-np-fill]', colour);
  const npQueue = $('[data-np-queue]', colour);
  const hexA = $('[data-hex-a]', colour);
  const hexB = $('[data-hex-b]', colour);
  const monoNote = $('[data-mono-note]', colour);
  const n = data.covers.length;
  let track = -1;
  let colourActive = false;

  function showTrack(i: number) {
    if (i === track) return;
    track = i;
    const c = data.covers[i];
    const d = reduce() ? 0 : 0.8;
    arts.forEach((a, k) => gsap.to(a, { opacity: k === i ? 1 : 0, duration: d, ease: 'power2.inOut', overwrite: true }));
    npTitle.textContent = c.title;
    npArtist.textContent = c.artist;
    npDur.textContent = c.time;
    hexA.textContent = c.accent;
    hexB.textContent = c.accent2;
    monoNote.hidden = i !== data.mono;
    npQueue.innerHTML = '';
    for (let k = 1; k <= 3; k++) {
      const q = data.covers[(i + k) % n];
      const li = document.createElement('li');
      li.className = 'q-row';
      li.innerHTML = `<i class="q-art" style="background:${q.art}"></i><span><b></b><em></em></span><small>${q.time}</small>`;
      li.querySelector('b')!.textContent = q.title;
      li.querySelector('em')!.textContent = q.artist;
      npQueue.appendChild(li);
    }
    if (d) gsap.from(npQueue.children, { autoAlpha: 0, x: 10, stagger: 0.05, duration: 0.35, ease: 'power2.out' });
    if (colourActive) setPalette(coverPal(i));
  }
  function setProgress(p: number) {
    gsap.set(npFill, { scaleX: p });
    npCur.textContent = mmss(p * secs(data.covers[track].time));
  }
  showTrack(0);
  setProgress(0.3);

  let colourPin: ScrollTrigger | null = null;
  let autoTl: gsap.core.Timeline | null = null;
  $('[data-np-next]', colour).addEventListener('click', () => {
    const next = (track + 1) % n;
    if (colourPin) {
      // В закреплённой сцене трек задаёт прокрутка: едем к началу следующего шага.
      const { start, end } = colourPin;
      scrollTo(start + ((next + 0.15) / n) * (end - start));
    } else {
      autoTl?.restart();
      showTrack(next);
      if (!autoTl) setProgress(0.3);
    }
  });

  // Пока сцена посередине экрана, страница красится под текущую обложку. Создаётся после
  // закрепления: иначе границы считаются без отступа, который добавляет pin.
  const colourPalette = () =>
    ScrollTrigger.create({
      trigger: colour,
      start: 'top 55%',
      end: 'bottom 55%',
      onToggle: (s) => {
        colourActive = s.isActive;
        if (s.isActive) setPalette(coverPal(track));
      },
    });

  function colourScene(pinned: boolean, motion: boolean) {
    if (pinned) {
      colourPin = ScrollTrigger.create({
        trigger: colour,
        start: 'top top',
        end: `+=${n * 35}%`,
        pin: '[data-colour-pin]',
        scrub: true,
        onUpdate: (s) => {
          const p = s.progress * n;
          const i = Math.min(n - 1, Math.floor(p));
          showTrack(i);
          setProgress(Math.min(1, p - i));
        },
      });
      colourPalette();
      return () => {
        colourPin = null;
      };
    }
    colourPalette();
    if (motion) {
      // Без закрепления треки сменяются сами, пока сцена на экране.
      autoTl = gsap.timeline({ repeat: -1, paused: true });
      autoTl.fromTo(npFill, { scaleX: 0 }, { scaleX: 1, duration: 4, ease: 'none', onUpdate() { npCur.textContent = mmss(this.progress() * secs(data.covers[track].time)); } });
      autoTl.eventCallback('onRepeat', () => showTrack((track + 1) % n));
      ScrollTrigger.create({ trigger: colour, start: 'top bottom', end: 'bottom top', onToggle: (s) => (s.isActive ? autoTl?.play() : autoTl?.pause()) });
      return () => {
        autoTl?.kill();
        autoTl = null;
      };
    }
  }

  // ── Твоя музыка: список доиграл, в очередь въезжают похожие ─────────
  function musicScene(motion: boolean) {
    const sim = $('[data-q-similar]');
    const head = $('h5', sim);
    const rows = $$('.q-row', sim);
    if (!motion) return;
    gsap.set(head, { autoAlpha: 0 });
    gsap.set(rows, { autoAlpha: 0, y: 12 });
    const tl = gsap.timeline({ repeat: -1, repeatDelay: 1.2, paused: true });
    tl.to(head, { autoAlpha: 1, duration: 0.5 }, 1)
      .to(rows, { autoAlpha: 1, y: 0, stagger: 0.14, duration: 0.5, ease: 'power3.out' }, 1.2)
      .to([head, ...rows], { autoAlpha: 0, duration: 0.4 }, '+=3.2')
      .set(rows, { y: 12 });
    ScrollTrigger.create({ trigger: '[data-queue]', start: 'top 85%', end: 'bottom top', onToggle: (s) => (s.isActive ? tl.play() : tl.pause()) });
    return () => tl.kill();
  }

  // ── Звук: эквалайзер включается и переключает пресеты прямо на скриншоте ─
  const eq = $('[data-eq]');
  const eqImg = $<HTMLImageElement>('[data-eq-img]', eq);
  const eqReady = () => eq.classList.add('ready');
  if (eqImg.complete && eqImg.naturalWidth) eqReady();
  else eqImg.addEventListener('load', eqReady, { once: true });
  const sw = $<HTMLButtonElement>('[data-eq-sw]', eq);
  const chipsBox = $('[data-eq-chips]', eq);
  const bandsBox = $('[data-eq-bands]', eq);
  const chips = $$<HTMLButtonElement>('[data-preset]', eq);
  const knobs = $$('[data-band-k]', eq);
  const vals = $$('[data-band-v]', eq);
  const hint = $('[data-eq-hint]', eq);
  // Ползунок 96 px, бегунок 12 px: ход ±42 px на ±12 дБ, то есть 3,5 px (0,21875em) на децибел.
  const gains = knobs.map(() => ({ g: 0 }));
  let eqOn = false;
  let preset = 0;
  let eqAuto: gsap.core.Timeline | null = null;
  const fmtDb = (g: number) => (g > 0 ? `+${g}` : String(g));
  function renderBand(j: number) {
    const g = gains[j].g;
    knobs[j].style.transform = `translateY(${(-g * 0.21875).toFixed(3)}em)`;
    vals[j].textContent = fmtDb(Math.round(g));
  }
  function setEqOn(on: boolean) {
    eqOn = on;
    sw.setAttribute('aria-checked', String(on));
    chipsBox.classList.toggle('off', !on);
    bandsBox.classList.toggle('off', !on);
    chips.forEach((c) => (c.tabIndex = on ? 0 : -1));
  }
  function applyPreset(i: number) {
    preset = i;
    chips.forEach((c, k) => c.classList.toggle('on', k === i));
    hint.textContent = data.hint.replace('{p}', data.presets[i]);
    EQ_PRESETS[i].forEach((target, j) => {
      gsap.to(gains[j], { g: target, duration: reduce() ? 0 : 0.7, delay: reduce() ? 0 : j * 0.035, ease: 'power3.out', overwrite: true, onUpdate: () => renderBand(j) });
    });
  }
  const stopEqAuto = () => {
    eqAuto?.kill();
    eqAuto = null;
  };
  sw.addEventListener('click', () => {
    stopEqAuto();
    setEqOn(!eqOn);
  });
  chips.forEach((c, k) =>
    c.addEventListener('click', () => {
      stopEqAuto();
      if (!eqOn) setEqOn(true);
      applyPreset(k);
    }),
  );
  // Кроссфейд: бегунок ездит между 3 и 8 секундами. Дорожка 156 px, ход бегунка 140 px.
  const xfKnob = $('[data-xf-knob]', eq);
  const xfFill = $('[data-xf-fill]', eq);
  const xfVal = $('[data-xf-val]', eq);
  const xf = { s: 3 };
  const renderXf = () => {
    xfKnob.style.transform = `translateX(${((140 * xf.s) / 12 / 16).toFixed(3)}em)`;
    xfFill.style.transform = `scaleX(${xf.s / 12})`;
    xfVal.textContent = `${Math.round(xf.s)} ${data.seconds}`;
  };
  renderXf();

  function soundScene(motion: boolean) {
    if (!motion) {
      setEqOn(true);
      applyPreset(4);
      return;
    }
    const order = [1, 4, 3, 6, 9, 2, 5, 8, 7, 0];
    eqAuto = gsap.timeline({ paused: true });
    eqAuto.call(() => setEqOn(true), [], 0.6);
    order.forEach((p, k) => eqAuto!.call(() => applyPreset(p), [], 1.3 + k * 2.3));
    eqAuto.to({}, { duration: 1.5 });
    eqAuto.eventCallback('onComplete', () => eqAuto?.restart(true, false));
    const xfTl = gsap.timeline({ repeat: -1, repeatDelay: 1.5, paused: true });
    xfTl.to(xf, { s: 8, duration: 2.4, ease: 'power2.inOut', onUpdate: renderXf }, 1.5).to(xf, { s: 3, duration: 2.4, ease: 'power2.inOut', onUpdate: renderXf }, '+=2');
    ScrollTrigger.create({
      trigger: eq,
      start: 'top 75%',
      end: 'bottom top',
      onToggle: (s) => {
        if (s.isActive) {
          eqAuto?.play();
          xfTl.play();
        } else {
          eqAuto?.pause();
          xfTl.pause();
        }
      },
    });
    return () => {
      stopEqAuto();
      xfTl.kill();
    };
  }

  // ── Мини-плеер: курсор жмёт кнопку, квадратик, полоска, снова окно ──
  // Места кнопок — доли размеров скриншотов (home 1342×789, square 278×317, compact 418×105).
  const mini = $('[data-mini]');
  const win = $('.mini-win', mini);
  const desk = $('.desk', mini);
  const sq = $('.mini-sq', mini);
  const strip = $('.mini-strip', mini);
  const cur = $('.cursor', mini);
  const rip = $('.ripple', mini);
  const BTN = { win: [0.853, 0.948], sqToStrip: [0.847, 0.085], stripExpand: [0.942, 0.55] } as const;
  let miniTl: gsap.core.Timeline | null = null;
  const at = (el: Element, [fx, fy]: readonly [number, number]) => {
    const r = el.getBoundingClientRect();
    const o = mini.getBoundingClientRect();
    return { x: r.left - o.left + r.width * fx, y: r.top - o.top + r.height * fy };
  };
  const click = (p: { x: number; y: number }) =>
    gsap
      .timeline()
      .to(cur, { scale: 0.82, duration: 0.09, yoyo: true, repeat: 1, transformOrigin: '0 0' })
      .set(rip, { x: p.x, y: p.y, scale: 0.3, opacity: 1 }, 0)
      .to(rip, { scale: 1.6, opacity: 0, duration: 0.5, ease: 'power2.out' }, 0);
  function buildMini() {
    miniTl?.kill();
    gsap.set([win, desk, sq, strip, cur, rip], { clearProps: 'transform,opacity,visibility' });
    const o = mini.getBoundingClientRect();
    const w = win.getBoundingClientRect();
    const pWin = at(win, BTN.win);
    const pSq = at(sq, BTN.sqToStrip);
    const pStrip = at(strip, BTN.stripExpand);
    const rs = sq.getBoundingClientRect();
    const rt = strip.getBoundingClientRect();
    const start = { x: w.left - o.left + w.width * 0.55, y: w.top - o.top + w.height * 0.45 };
    const fromBtn = { x: pWin.x - (rs.left - o.left + rs.width / 2), y: pWin.y - (rs.top - o.top + rs.height / 2) };
    const tl = gsap.timeline({ repeat: -1, repeatDelay: 0.8, paused: true, defaults: { ease: 'power2.inOut' } });
    tl.set(cur, { x: start.x, y: start.y, opacity: 0 })
      .set(rip, { opacity: 0, scale: 0.3 })
      .to(cur, { opacity: 1, duration: 0.3 })
      .to(cur, { x: pWin.x, y: pWin.y, duration: 1.1 })
      .add(click(pWin), '+=.15')
      .to(win, { scale: 0.04, autoAlpha: 0, transformOrigin: `${BTN.win[0] * 100}% ${BTN.win[1] * 100}%`, duration: 0.7, ease: 'power3.in' }, '+=.05')
      .to(desk, { opacity: 1, duration: 0.6 }, '<.2')
      .fromTo(sq, { x: fromBtn.x, y: fromBtn.y, scale: 0.15, autoAlpha: 0 }, { x: 0, y: 0, scale: 1, autoAlpha: 1, duration: 0.8, ease: 'back.out(1.3)', immediateRender: false }, '<.25')
      .to(cur, { x: pSq.x, y: pSq.y, duration: 1 }, '+=.3')
      .add(click(pSq), '+=.15')
      // Квадратик перетекает в полоску: оба держатся за правый нижний угол.
      .to(sq, { scaleX: rt.width / rs.width, scaleY: rt.height / rs.height, autoAlpha: 0, transformOrigin: '100% 100%', duration: 0.55, ease: 'power3.inOut' }, '+=.05')
      .fromTo(
        strip,
        { scaleX: rs.width / rt.width, scaleY: rs.height / rt.height, autoAlpha: 0, transformOrigin: '100% 100%' },
        { scaleX: 1, scaleY: 1, autoAlpha: 1, duration: 0.55, ease: 'power3.inOut', immediateRender: false },
        '<',
      )
      .to(cur, { x: pStrip.x, y: pStrip.y, duration: 0.9 }, '+=.4')
      .add(click(pStrip), '+=.15')
      .to(strip, { scale: 0.3, autoAlpha: 0, transformOrigin: '100% 50%', duration: 0.45, ease: 'power3.in' }, '+=.05')
      .to(desk, { opacity: 0, duration: 0.5 }, '<')
      .fromTo(win, { scale: 0.3, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, transformOrigin: '50% 50%', duration: 0.7, ease: 'power3.out', immediateRender: false }, '<.15')
      .to(cur, { opacity: 0, duration: 0.3 }, '<.3')
      .to({}, { duration: 0.6 });
    miniTl = tl;
  }
  let miniVisible = false;
  function miniScene(motion: boolean) {
    if (!motion) {
      gsap.set(win, { autoAlpha: 0 });
      gsap.set([desk, sq], { opacity: 1, visibility: 'visible' });
      return () => gsap.set([win, desk, sq], { clearProps: 'all' });
    }
    const st = ScrollTrigger.create({
      trigger: mini,
      start: 'top 70%',
      end: 'bottom 20%',
      onToggle: (s) => {
        miniVisible = s.isActive;
        if (!s.isActive) return miniTl?.pause();
        if (!miniTl) buildMini();
        miniTl!.play();
      },
    });
    return () => {
      st.kill();
      miniTl?.kill();
      miniTl = null;
    };
  }
  // Координаты кнопок зависят от размеров: после ресайза собираем сцену заново.
  let miniResize = 0;
  window.addEventListener('resize', () => {
    clearTimeout(miniResize);
    miniResize = window.setTimeout(() => {
      if (!miniTl) return;
      buildMini();
      if (miniVisible) miniTl!.play(0);
    }, 250);
  });

  // ── На стриме: настоящий виджет OBS в iframe, вид и фон меняются сами ──
  const obs = $('[data-obs]');
  const obsFrame = $<HTMLIFrameElement>('[data-obs-frame]', obs);
  const viewBtns = $$<HTMLButtonElement>('[data-wview]');
  const plateBtns = $$<HTMLButtonElement>('[data-wplate]');
  const ANCHOR: Record<string, string> = { card: 'bottom-left', strip: 'bottom', cover: 'top-left', text: 'bottom-left' };
  const PLATE: Record<string, Record<string, unknown>> = {
    cover: { plateMode: 'cover' },
    dark: { plateMode: 'dark' },
    light: { plateMode: 'light' },
    gradient: { plateMode: 'custom', plateColor: '#2a1050', plateGradient: true, plateColor2: '#c2408a', plateAngle: 135 },
  };
  let obsReady = false;
  const obsQueue: unknown[] = [];
  const post = (msg: unknown) => {
    if (!obsReady) return void obsQueue.push(msg);
    obsFrame.contentWindow?.postMessage(msg, location.origin);
  };
  obsFrame.addEventListener('load', () => {
    obsReady = true;
    obsQueue.splice(0).forEach(post);
  });
  // iframe живёт в размере сцены OBS (1920×1080) и уменьшается под кадр. На узком
  // экране кадр квадратный: виден кусок 800×800 у нижнего края по центру, и виджет
  // ставится туда, иначе он был бы с ноготь.
  const CROP = 800;
  let narrow: boolean | null = null;
  let curView = 'card';
  const anchorFor = (v: string) => (narrow ? 'bottom' : ANCHOR[v]);
  new ResizeObserver(([e]) => {
    const w = e.contentRect.width;
    const nowNarrow = w < 600;
    if (nowNarrow) {
      const s = w / CROP;
      obsFrame.style.transform = `translate(${(-((1920 - CROP) / 2) * s).toFixed(1)}px, ${(-(1080 - CROP) * s).toFixed(1)}px) scale(${s.toFixed(4)})`;
    } else {
      obsFrame.style.transform = `scale(${(w / 1920).toFixed(4)})`;
    }
    if (nowNarrow !== narrow) {
      narrow = nowNarrow;
      post({ type: 'settings', patch: { anchor: anchorFor(curView), scale: narrow ? 150 : 140 } });
    }
  }).observe(obs);
  const press = (list: HTMLButtonElement[], on: HTMLButtonElement) => list.forEach((b) => b.setAttribute('aria-pressed', String(b === on)));
  const setView = (v: string) => {
    curView = v;
    press(viewBtns, viewBtns.find((b) => b.dataset.wview === v)!);
    post({ type: 'settings', patch: { view: v, anchor: anchorFor(v) } });
  };
  const setPlate = (p: string) => {
    press(plateBtns, plateBtns.find((b) => b.dataset.wplate === p)!);
    post({ type: 'settings', patch: PLATE[p] });
  };
  // Нажатие останавливает автопереключение этого параметра; треки идут дальше.
  const manual = { view: false, plate: false };
  viewBtns.forEach((b) => b.addEventListener('click', () => ((manual.view = true), setView(b.dataset.wview!))));
  plateBtns.forEach((b) => b.addEventListener('click', () => ((manual.plate = true), setPlate(b.dataset.wplate!))));

  // Чат: реплики раз в пару секунд, на смену трека кто-нибудь спрашивает, что играет.
  const chatBox = $('[data-chat]', obs);
  const chatList = $('[data-chat-list]', obs);
  const chat = JSON.parse(chatBox.dataset.chatLines!) as { users: string[]; lines: string[]; ask: string; answer: string };
  const NICK_COLORS = ['#ff9a5c', '#4fd1c5', '#b5e655', '#c97df6', '#ff6dc8', '#6fb6ff', '#ffd36e', '#f086a7'];
  let chatN = 0;
  function say(text: string, user = chat.users[chatN % chat.users.length], animate = true) {
    chatN++;
    const li = document.createElement('li');
    const nick = document.createElement('i');
    nick.textContent = user;
    nick.style.color = NICK_COLORS[chat.users.indexOf(user) % NICK_COLORS.length];
    li.append(nick, text);
    chatList.append(li);
    while (chatList.children.length > 9) chatList.firstElementChild!.remove();
    if (animate) gsap.from(li, { autoAlpha: 0, y: 14, duration: 0.35, ease: 'power2.out' });
  }
  // Сразу несколько сообщений, чтобы чат не начинался пустым.
  for (let i = 0; i < 4; i++) say(chat.lines[i], undefined, false);
  let lineN = 4;
  const nextLine = () => say(chat.lines[lineN++ % chat.lines.length]);

  function streamScene(motion: boolean) {
    if (!motion) {
      post({ type: 'run', on: false });
      return;
    }
    const talk = gsap.timeline({ repeat: -1, paused: true });
    talk.call(nextLine, [], 2.3);
    const views = viewBtns.map((b) => b.dataset.wview!);
    const plates = plateBtns.map((b) => b.dataset.wplate!);
    let step = 0;
    // Каждые 6 с новый трек; каждый второй раз меняется вид, каждый третий — фон.
    const tl = gsap.timeline({ repeat: -1, paused: true });
    tl.call(
      () => {
        step++;
        post({ type: 'next' });
        if (step % 2 === 1) {
          gsap.delayedCall(1.2, () => say(chat.ask));
          gsap.delayedCall(2.4, () => say(chat.answer));
        }
        if (!manual.view && step % 2 === 0) setView(views[(step / 2) % views.length]);
        if (!manual.plate && step % 3 === 0) setPlate(plates[(step / 3) % plates.length]);
      },
      [],
      6,
    );
    const st = ScrollTrigger.create({
      trigger: obs,
      start: 'top 85%',
      end: 'bottom top',
      onToggle: (s) => {
        post({ type: 'run', on: s.isActive });
        [tl, talk].forEach((x) => (s.isActive ? x.play() : x.pause()));
      },
    });
    return () => {
      st.kill();
      [tl, talk].forEach((x) => x.kill());
    };
  }

  // ── Не замолкает: сеть пропала, трек продолжается с той же секунды ──
  function steadyScene(motion: boolean) {
    const card = $('[data-steady]');
    const fill = $('[data-st-fill]', card);
    const time = $('[data-st-cur]', card);
    const status = $('[data-st-status]', card);
    const text = $('[data-st-text]', card);
    const total = secs(data.covers[1].time);
    const pos = { p: 81 / total };
    const render = () => {
      gsap.set(fill, { scaleX: pos.p });
      time.textContent = mmss(pos.p * total);
    };
    render();
    if (!motion) return;
    const lostAt = 107 / total;
    const tl = gsap.timeline({ repeat: -1, paused: true });
    tl.set(pos, { p: 81 / total, onComplete: render })
      .to(pos, { p: lostAt, duration: 3, ease: 'none', onUpdate: render })
      .call(() => {
        text.textContent = data.steady.lost;
        status.classList.add('bad');
      })
      .to(status, { opacity: 1, duration: 0.3 })
      .to(fill, { opacity: 0.45, duration: 0.3 }, '<')
      .call(() => (text.textContent = data.steady.back), [], '+=1.4')
      .call(() => (text.textContent = `${data.steady.resumed} ${mmss(lostAt * total)}`), [], '+=1.1')
      .to(fill, { opacity: 1, duration: 0.3 })
      .to(pos, { p: 140 / total, duration: 3.6, ease: 'none', onUpdate: render })
      .to(status, { opacity: 0, duration: 0.4 }, '-=2.4');
    ScrollTrigger.create({ trigger: card, start: 'top 85%', end: 'bottom top', onToggle: (s) => (s.isActive ? tl.play() : tl.pause()) });
    return () => tl.kill();
  }

  // ── Вопросы: плавное раскрытие ──────────────────────────────────────
  // <details> открывается мгновенно, поэтому клик перехватываем и анимируем высоту ответа.
  $$<HTMLDetailsElement>('.faq details').forEach((d) => {
    const sum = $('summary', d);
    const body = $('.faq-a', d);
    let busy = false;
    sum.addEventListener('click', (e) => {
      if (reduce()) return;
      e.preventDefault();
      if (busy) return;
      busy = true;
      if (d.open) {
        gsap.fromTo(body, { height: body.offsetHeight, opacity: 1 }, {
          height: 0, opacity: 0, duration: 0.35, ease: 'power2.inOut',
          onComplete: () => { d.open = false; gsap.set(body, { clearProps: 'height,opacity' }); busy = false; ScrollTrigger.refresh(); },
        });
      } else {
        d.open = true;
        gsap.fromTo(body, { height: 0, opacity: 0 }, {
          height: 'auto', opacity: 1, duration: 0.4, ease: 'power2.out',
          onComplete: () => { gsap.set(body, { clearProps: 'height,opacity' }); busy = false; ScrollTrigger.refresh(); },
        });
      }
    });
  });

  // ── Появление блоков ────────────────────────────────────────────────
  function reveals(motion: boolean) {
    const els = $$('[data-reveal]');
    const tiles = $$('[data-tile]');
    if (!motion) {
      gsap.set([...els, ...tiles], { opacity: 1 });
      return;
    }
    gsap.set(els, { y: 26 });
    ScrollTrigger.batch(els, { start: 'top 88%', once: true, onEnter: (b) => gsap.to(b, { opacity: 1, y: 0, duration: 0.8, stagger: 0.08, ease: 'power3.out' }) });
    gsap.set(tiles, { y: 30, scale: 0.97 });
    ScrollTrigger.batch(tiles, { start: 'top 90%', once: true, onEnter: (b) => gsap.to(b, { opacity: 1, y: 0, scale: 1, duration: 0.7, stagger: 0.07, ease: 'power3.out' }) });
  }

  // ── Запуск ──────────────────────────────────────────────────────────
  const mm = gsap.matchMedia();
  let introDone = false;
  mm.add({ motion: '(prefers-reduced-motion: no-preference)', wide: '(min-width: 1024px) and (min-height: 640px)' }, (ctx) => {
    const { motion, wide } = ctx.conditions as Record<string, boolean>;
    if (!introDone) {
      introDone = true;
      heroIntro(motion);
      reveals(motion);
    }
    const cleanups = [colourScene(wide && motion, motion), musicScene(motion), soundScene(motion), miniScene(motion), streamScene(motion), steadyScene(motion)];
    paletteTriggers();
    return () => cleanups.forEach((c) => c && c());
  });

  document.fonts?.ready.then(() => ScrollTrigger.refresh());

  if (import.meta.env.DEV) (window as unknown as { __ec: object }).__ec = { mini: () => miniTl, eq: () => eqAuto, lenis: () => lenis, gsap, ScrollTrigger };
}
