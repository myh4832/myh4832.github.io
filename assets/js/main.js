/* Page behaviour: theme toggle, scroll-linked touches, news toggle.
   No dependencies. Everything here is an enhancement: the page reads fine
   without it, and motion is skipped when the visitor prefers reduced motion. */
(() => {
  'use strict';

  const root = document.documentElement;
  const $ = (sel, el = document) => el.querySelector(sel);
  const $$ = (sel, el = document) => Array.from(el.querySelectorAll(sel));
  const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));

  const reduceQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const hasIO = 'IntersectionObserver' in window;

  /* ---------- Theme ---------- */
  const themeMeta = $('meta[name="theme-color"]');
  const themeBtn = $('[data-theme-toggle]');
  const themeLabel = $('[data-theme-label]');
  const syncTheme = () => {
    const dark = root.dataset.theme === 'dark';
    if (themeMeta) themeMeta.content = dark ? '#0f1115' : '#ffffff';
    if (themeLabel) themeLabel.textContent = dark ? 'Light' : 'Dark';
  };
  syncTheme();
  if (themeBtn) {
    themeBtn.addEventListener('click', () => {
      const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
      root.dataset.theme = next;
      try { localStorage.setItem('theme', next); } catch (e) { /* private mode */ }
      syncTheme();
    });
  }

  /* ---------- Reveal on scroll ---------- */
  const revealEls = $$('[data-reveal]');
  if (hasIO && !reduceQuery.matches) {
    const io = new IntersectionObserver((entries) => {
      // Items that arrive together come in one after another.
      let order = 0;
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        entry.target.style.setProperty('--d', `${Math.min(order++, 5) * 60}ms`);
        entry.target.classList.add('is-in');
        io.unobserve(entry.target);
      });
    }, { rootMargin: '0px 0px -6% 0px', threshold: 0.05 });
    revealEls.forEach((el) => io.observe(el));
  } else {
    revealEls.forEach((el) => el.classList.add('is-in'));
  }

  /* ---------- Sidebar: mark the section being read ---------- */
  const spy = $('[data-spy]');
  const spyMark = $('[data-spy-mark]');
  const spyLinks = spy ? $$('a', spy) : [];
  const sections = spyLinks
    .map((a) => document.getElementById(a.getAttribute('href').slice(1)))
    .filter(Boolean);
  let currentLink = null;

  const setCurrent = (link) => {
    if (link === currentLink) return;
    if (currentLink) currentLink.classList.remove('is-current');
    currentLink = link;
    if (!link) {
      if (spyMark) spyMark.classList.remove('is-on');
      return;
    }
    link.classList.add('is-current');
    if (spyMark) {
      spyMark.style.setProperty('--spy-y', `${link.offsetTop + (link.offsetHeight - spyMark.offsetHeight) / 2}px`);
      spyMark.classList.add('is-on');
    }
  };

  const updateSpy = () => {
    if (!sections.length) return;
    const line = window.innerHeight * 0.3;
    let active = null;
    sections.forEach((sec, i) => {
      if (sec.getBoundingClientRect().top <= line) active = spyLinks[i];
    });
    // At the very bottom the last section may never reach the line.
    if (window.innerHeight + window.scrollY >= root.scrollHeight - 4) active = spyLinks[spyLinks.length - 1];
    setCurrent(active);
  };

  /* ---------- Timelines: the rail fills as you read down ---------- */
  const timelines = $$('[data-timeline]').map((el) => ({ el, items: $$('[data-tl]', el) }));
  const updateTimelines = () => {
    const line = window.innerHeight * 0.72;
    timelines.forEach(({ el, items }) => {
      const r = el.getBoundingClientRect();
      if (r.bottom < -200 || r.top > window.innerHeight + 200) return;
      const p = reduceQuery.matches ? 1 : clamp((line - r.top) / Math.max(1, r.height));
      el.style.setProperty('--tl-p', p.toFixed(4));
      items.forEach((item) => {
        const passed = reduceQuery.matches || item.getBoundingClientRect().top + 16 < line;
        item.classList.toggle('is-passed', passed);
      });
    });
  };

  /* ---------- Progress bar ---------- */
  const progressBar = $('[data-progress]');
  const updateProgress = () => {
    if (!progressBar) return;
    const max = Math.max(1, root.scrollHeight - window.innerHeight);
    progressBar.style.transform = `scaleX(${clamp(window.scrollY / max).toFixed(4)})`;
  };

  /* ---------- One scroll handler, at most once per frame ---------- */
  let frame = 0;
  const update = () => {
    frame = 0;
    updateProgress();
    updateSpy();
    updateTimelines();
  };
  const kick = () => { if (!frame) frame = requestAnimationFrame(update); };
  window.addEventListener('scroll', kick, { passive: true });
  window.addEventListener('resize', kick);
  window.addEventListener('load', kick);
  kick();

  /* ---------- Publications: selected / all ---------- */
  const pubList = $('[data-pubs]');
  const pubToggle = $('[data-pubs-toggle]');
  if (pubList && pubToggle) {
    pubToggle.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-view]');
      if (!btn) return;
      pubList.classList.toggle('is-all', btn.dataset.view === 'all');
      $$('button[data-view]', pubToggle).forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
      kick();
    });
  }

  /* ---------- News: show all ---------- */
  const newsList = $('[data-news]');
  const newsBtn = $('[data-news-toggle]');
  if (newsList && newsBtn) {
    const closedLabel = newsBtn.textContent;
    newsBtn.addEventListener('click', () => {
      const open = newsList.classList.toggle('is-open');
      newsBtn.setAttribute('aria-expanded', String(open));
      newsBtn.textContent = open ? 'Show less' : closedLabel;
      if (open) $$('.is-extra', newsList).forEach((li) => li.classList.add('is-in'));
      kick();
    });
  }
})();
