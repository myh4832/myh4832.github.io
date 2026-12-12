/* Interactive scene at the top of the page. No dependencies.

   A cloud of particles starts as 3D Gaussian noise (t = 0) and flows along
   curved paths into the shape of a word (t = 1). The path of each particle is
   a quadratic Bezier curve x0 -> c -> x1, and its position is found by Euler
   integration of the curve's velocity with a chosen number of steps. With many
   steps the particle lands on its target; with few steps the discretization
   error shows up as a rougher sample.

   The target can also be a picture: an emoji typed into the box, or an image
   file (chosen, dropped on the scene, or pasted). Those particles carry the
   colour of the pixel they land on. An image never leaves the browser.

   Controls: drag to rotate, click to draw new noise, type a word to change the
   target, pick the number of steps. Scrolling the scene out of view runs time
   backwards, so the word dissolves into noise again. */
(() => {
  'use strict';

  const root = document.querySelector('[data-scene]');
  if (!root) return;
  const canvas = root.querySelector('[data-scene-canvas]');
  const ctx = canvas && canvas.getContext ? canvas.getContext('2d') : null;
  if (!ctx) { root.style.display = 'none'; return; }

  const stage = canvas.parentElement;
  const form = root.querySelector('[data-scene-form]');
  const input = form ? form.querySelector('input[type="text"]') : null;
  const fileInput = root.querySelector('[data-scene-file]');
  const stepButtons = Array.from(root.querySelectorAll('[data-steps]'));
  const tOut = root.querySelector('[data-scene-t]');

  const reduceQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const hoverQuery = window.matchMedia('(hover: hover) and (pointer: fine)');
  const DEFAULT_TEXT = (root.dataset.text || 'Hello').trim();
  const TAU = Math.PI * 2;
  const CAMERA = 4.2;        // camera distance in world units
  const DURATION = 2600;     // ms for one run from noise to sample
  const CURL = 0.085;        // how far the paths bend away from a straight line

  const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const gauss = () => {
    let u = 0;
    while (u === 0) u = Math.random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * Math.random());
  };

  const s = {
    w: 0, h: 0, dpr: 1, scale: 1,
    count: 0,
    text: DEFAULT_TEXT,
    image: null,               // a small canvas holding the picture to sample, if any
    defaultImage: null,        // the picture the scene opens with, if the page names one
    hold: false,               // stay at t = 0 while that picture is loading
    dotSide: 0,                // picture dots: side of one dot in device pixels (0 = sized like text dots)
    owned: 0,                  // how many particles carry a colour of their own
    steps: 64,
    animStart: 0, animT: 0, t: 0,
    userYaw: 0, userPitch: 0,
    visible: true,
    ink: '#1d2433', accent: '#2f5bea',
    lastShown: '',
  };
  const pointer = { x: 0, y: 0, inside: false, down: false, startX: 0, startY: 0, lastX: 0, lastY: 0, moved: 0, downAt: 0 };

  let x0 = new Float32Array(0);   // noise
  let x1 = new Float32Array(0);   // target
  let va = new Float32Array(0);   // 2 (c - x0)
  let vb = new Float32Array(0);   // 2 (x1 - c)
  let bend = new Float32Array(0); // per-particle randomness for the control point
  let base = new Uint8Array(0);   // 1 = accent colour, for particles without a colour of their own
  let kind = new Uint8Array(0);   // 0 ink, 1 accent, 2 = own colour (col)
  let col = new Uint32Array(0);   // that colour, packed the way a canvas pixel is (alpha left empty)
  let pixImg = null;              // frame buffer the coloured particles are written into
  let pix = null;
  let size = new Float32Array(0);
  let sxBuf = new Float32Array(0);
  let syBuf = new Float32Array(0);
  let srBuf = new Float32Array(0);

  /* ---------- Setup ---------- */
  const readColors = () => {
    const cs = getComputedStyle(root);
    s.ink = cs.getPropertyValue('--scene-ink').trim() || s.ink;
    s.accent = cs.getPropertyValue('--scene-accent').trim() || s.accent;
  };

  const allocate = (count) => {
    s.count = count;
    x0 = new Float32Array(count * 3);
    x1 = new Float32Array(count * 3);
    va = new Float32Array(count * 3);
    vb = new Float32Array(count * 3);
    bend = new Float32Array(count);
    base = new Uint8Array(count);
    kind = new Uint8Array(count);
    col = new Uint32Array(count);
    size = new Float32Array(count);
    sxBuf = new Float32Array(count);
    syBuf = new Float32Array(count);
    srBuf = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      base[i] = Math.random() < 0.14 ? 1 : 0;
      kind[i] = base[i];
      size[i] = 0.7 + Math.random() * 0.6 + (base[i] ? 0.2 : 0);
      bend[i] = gauss();
    }
  };

  const halfWidth = () => s.w / (2 * s.scale);
  const halfHeight = () => s.h / (2 * s.scale);

  const drawNoise = () => {
    const sx = Math.min(halfWidth() * 0.5, 1.15);
    for (let i = 0; i < s.count; i++) {
      x0[i * 3] = gauss() * sx;
      x0[i * 3 + 1] = gauss() * 0.36;
      x0[i * 3 + 2] = gauss() * 0.42;
    }
  };

  /* ---------- Targets ----------
     Whatever is to be generated is first drawn on an offscreen canvas; the
     particles are then given positions (and, for pictures, colours) from its
     opaque pixels. */
  let EMOJI = null;
  try { EMOJI = new RegExp('\\p{Extended_Pictographic}|\\p{Regional_Indicator}', 'gu'); } catch (err) { /* treated as text */ }
  const isEmojiOnly = (text) => {
    if (!EMOJI) return false;
    const rest = text.replace(EMOJI, '');
    return rest.length < text.length && rest.replace(/[\s\u200d\ufe0f\u20e3\u{1F3FB}-\u{1F3FF}]/gu, '') === '';
  };

  const rasterText = (text) => {
    const picture = isEmojiOnly(text);
    const words = text.split(/\s+/).filter(Boolean);
    const narrow = s.w / s.h < 1.45;
    const lines = narrow && words.length > 1 && !picture ? words : [words.join(' ')];
    const px = picture && text.length <= 8 ? 320 : 180;
    const font = picture
      ? `${px}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`
      : `700 ${px}px Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Arial, sans-serif`;

    const off = document.createElement('canvas');
    const octx = off.getContext('2d', { willReadFrequently: true });
    octx.font = font;
    let maxW = 1;
    lines.forEach((line) => { maxW = Math.max(maxW, octx.measureText(line).width); });
    const lineH = px * 1.02;
    const tw = Math.min(4096, Math.ceil(maxW + 40));
    const th = Math.ceil(lineH * lines.length + 40);
    off.width = tw;
    off.height = th;
    octx.font = font;
    octx.textAlign = 'center';
    octx.textBaseline = 'middle';
    octx.fillStyle = '#000';
    lines.forEach((line, i) => {
      octx.fillText(line, tw / 2, 20 + lineH * (i + 0.5));
    });
    return { data: octx.getImageData(0, 0, tw, th).data, tw, th, picture };
  };

  const rasterImage = (img) => ({
    data: img.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, img.width, img.height).data,
    tw: img.width,
    th: img.height,
    picture: true,
  });

  const opaqueCount = (src) => {
    let n = 0;
    for (let p = 3; p < src.data.length; p += 4) if (src.data[p] > 110) n++;
    return n;
  };

  /* World units per pixel of the drawing, so that it fits the stage. */
  const fitUnit = (src) => Math.min(
    (halfWidth() * 2 * 0.84) / src.tw,
    (halfHeight() * 2 * (src.picture ? (s.w < 520 ? 0.56 : 0.72) : 0.5)) / src.th
  );

  /* A picture gets about one dot per 1.5 x 1.5 device pixels of its size on
     screen, but never more dots than it has pixels. */
  const particleCount = (src) => {
    const small = s.w < 520;
    if (!src.picture) return small ? 1700 : 3400;
    src.opaque = opaqueCount(src);
    const px = fitUnit(src) * s.scale * s.dpr;
    const most = Math.min(src.opaque, small ? 26000 : 72000);
    return Math.round(Math.min(most, Math.max(4000, (src.opaque * px * px) / 2.25)));
  };

  /* Opaque cells of the drawing. Text keeps its loose 3px grid; a picture gets
     a grid with about one cell per particle, so that it is covered evenly. */
  const collect = (src, count) => {
    const { data, tw, th } = src;
    const stride = src.picture ? Math.max(1, Math.sqrt(src.opaque / Math.max(1, count))) : 3;
    const cells = [];
    for (let gy = stride / 2; gy < th; gy += stride) {
      for (let gx = stride / 2; gx < tw; gx += stride) {
        if (data[(Math.floor(gy) * tw + Math.floor(gx)) * 4 + 3] > 110) cells.push(Math.floor(gx), Math.floor(gy));
      }
    }
    return cells.length < 40 ? null : { cells, stride };
  };

  const assign = (src, cells, stride) => {
    const { data, tw, th, picture } = src;
    const n = cells.length / 2;
    const unit = fitUnit(src);
    let order = null;
    if (picture) {
      order = new Uint32Array(n);
      for (let i = 0; i < n; i++) order[i] = i;
      for (let i = n - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const t = order[i]; order[i] = order[j]; order[j] = t;
      }
    }
    const jitter = stride * (picture ? 0.25 : 1);
    const depth = picture ? 0.008 : 0.05;
    let owned = 0;
    for (let i = 0; i < s.count; i++) {
      const c = (picture ? order[i % n] : Math.floor(Math.random() * n)) * 2;
      const x = cells[c];
      const y = cells[c + 1];
      const q = (y * tw + x) * 4;
      const r = data[q], g = data[q + 1], b = data[q + 2];
      x1[i * 3] = (x + (Math.random() - 0.5) * jitter - tw / 2) * unit;
      x1[i * 3 + 1] = (y + (Math.random() - 0.5) * jitter - th / 2) * unit - 0.04;
      x1[i * 3 + 2] = (Math.random() - 0.5) * depth;
      // Black text takes the theme's ink; anything coloured keeps its colour.
      if (picture || Math.max(r, g, b) > 48) {
        kind[i] = 2;
        col[i] = (b << 16) | (g << 8) | r;
        owned++;
        // a shallow relief: dark parts sit a little in front of light ones
        if (picture) x1[i * 3 + 2] += (0.5 - (0.299 * r + 0.587 * g + 0.114 * b) / 255) * 0.05;
      } else {
        kind[i] = base[i];
      }
    }
    s.owned = owned;
    // Picture dots are wider than their spacing, so that no background shows through.
    s.dotSide = picture ? Math.max(1.5, stride * unit * s.scale * s.dpr * 1.7) : 0;
  };

  /* Control point c = midpoint + a sideways swirl; store the two velocity terms. */
  const buildPaths = () => {
    for (let i = 0; i < s.count; i++) {
      const k = i * 3;
      const dx = x1[k] - x0[k];
      const dy = x1[k + 1] - x0[k + 1];
      const cx = (x0[k] + x1[k]) / 2 - dy * CURL;
      const cy = (x0[k + 1] + x1[k + 1]) / 2 + dx * CURL;
      const cz = (x0[k + 2] + x1[k + 2]) / 2 + bend[i] * 0.12;
      va[k] = 2 * (cx - x0[k]);
      va[k + 1] = 2 * (cy - x0[k + 1]);
      va[k + 2] = 2 * (cz - x0[k + 2]);
      vb[k] = 2 * (x1[k] - cx);
      vb[k + 1] = 2 * (x1[k + 1] - cy);
      vb[k + 2] = 2 * (x1[k + 2] - cz);
    }
  };

  const restart = () => {
    if (reduceQuery.matches) {
      s.animT = 1;
      s.t = 1;
    } else {
      s.animStart = performance.now();
      s.animT = 0;
    }
    kick();
  };

  /* Rebuild the target from the current image or text. */
  const setTarget = () => {
    let src = s.image ? rasterImage(s.image) : rasterText(s.text);
    let count = particleCount(src);
    let got = collect(src, count);
    if (!got) {
      s.image = null;
      s.text = DEFAULT_TEXT;
      src = rasterText(DEFAULT_TEXT);
      count = particleCount(src);
      got = collect(src, count);
      if (!got) return;
    }
    if (count !== s.count) {
      allocate(count);
      drawNoise();
    }
    assign(src, got.cells, got.stride);
    buildPaths();
  };

  const resample = () => {
    drawNoise();
    buildPaths();
    restart();
  };

  /* Load a picture, shrink it onto a canvas of at most 512 px and hand that to `done`
     (null if it could not be read). */
  const loadPicture = (url, done) => {
    const img = new Image();
    img.onload = () => {
      if (!img.naturalWidth || !img.naturalHeight) { done(null); return; }
      const k = Math.min(1, 512 / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * k));
      c.height = Math.max(1, Math.round(img.naturalHeight * k));
      c.getContext('2d', { willReadFrequently: true }).drawImage(img, 0, 0, c.width, c.height);
      done(c);
    };
    img.onerror = () => done(null);
    img.src = url;
  };

  const useImage = (file) => {
    if (!file || !/^image\//.test(file.type)) return;
    const url = URL.createObjectURL(file);
    loadPicture(url, (c) => {
      URL.revokeObjectURL(url);
      if (!c) return;
      s.image = c;
      if (input) input.value = '';
      setTarget();
      resample();
    });
  };

  const resize = () => {
    const rect = stage.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    s.w = rect.width;
    s.h = rect.height;
    s.dpr = Math.min(2, window.devicePixelRatio || 1);
    s.scale = s.h / 2.2;
    canvas.width = Math.round(s.w * s.dpr);
    canvas.height = Math.round(s.h * s.dpr);
    setTarget();
    kick();
  };

  /* ---------- Frame ---------- */
  let raf = 0;
  let lastNow = 0;

  /* Weights of the two velocity terms after integrating to time t with n Euler steps. */
  const weights = (t, n) => {
    const u = clamp(t) * n;
    const k = Math.min(n, Math.floor(u));
    const frac = k === n ? 0 : u - k;
    const tri = (k * (k - 1)) / (2 * n * n);
    return [
      k / n - tri + (frac * (1 - k / n)) / n,
      tri + (frac * (k / n)) / n,
    ];
  };

  const frame = (now) => {
    raf = 0;
    const dt = lastNow ? Math.min(64, now - lastNow) : 16;
    lastNow = now;
    const reduced = reduceQuery.matches;

    // Time: the run from noise to sample, pulled back by how far the scene is scrolled away.
    if (s.hold) s.animT = 0;
    else if (!reduced && s.animT < 1) s.animT = clamp((now - s.animStart) / DURATION);
    const rect = stage.getBoundingClientRect();
    const restTop = Math.min(rect.top + window.scrollY, window.innerHeight * 0.12);
    const gone = clamp((restTop - rect.top) / (rect.height * 0.8));
    const target = s.animT * (1 - gone);
    s.t = reduced ? target : (Math.abs(target - s.t) < 0.0005 ? target : lerp(s.t, target, 1 - Math.pow(0.8, dt / 16.67)));

    if (tOut) {
      const shown = s.t.toFixed(2);
      if (shown !== s.lastShown) { tOut.textContent = shown; s.lastShown = shown; }
    }

    // Camera: a slow idle sway plus whatever the visitor dragged.
    if (!pointer.down) {
      const ease = Math.pow(0.95, dt / 16.67);
      s.userYaw *= ease;
      s.userPitch *= ease;
    }
    const yaw = s.userYaw + (reduced ? 0 : Math.sin(now * 0.00042) * 0.2);
    const pitch = s.userPitch + 0.06 + (reduced ? 0 : Math.sin(now * 0.00031) * 0.035);
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);

    const [wa, wb] = weights(s.t, s.steps);
    const ox = (s.w / 2) * s.dpr;
    const oy = (s.h * 0.47) * s.dpr;
    const unit = s.scale * s.dpr;
    const repel = pointer.inside && !pointer.down && hoverQuery.matches && !reduced;
    const px = pointer.x * s.dpr, py = pointer.y * s.dpr;
    const R = 80 * s.dpr;

    for (let i = 0; i < s.count; i++) {
      const k = i * 3;
      const x = x0[k] + wa * va[k] + wb * vb[k];
      const y = x0[k + 1] + wa * va[k + 1] + wb * vb[k + 1];
      const z = x0[k + 2] + wa * va[k + 2] + wb * vb[k + 2];
      // rotate around Y, then X
      const xr = x * cy + z * sy;
      const zr = -x * sy + z * cy;
      const yr = y * cp - zr * sp;
      const zc = y * sp + zr * cp;
      const persp = CAMERA / (CAMERA - zc);
      let sx = ox + xr * unit * persp;
      let syy = oy + yr * unit * persp;
      if (repel) {
        const ddx = sx - px, ddy = syy - py;
        const d2 = ddx * ddx + ddy * ddy;
        if (d2 < R * R && d2 > 0.01) {
          const d = Math.sqrt(d2);
          const push = (1 - d / R) * (1 - d / R) * 26 * s.dpr;
          sx += (ddx / d) * push;
          syy += (ddy / d) * push;
        }
      }
      sxBuf[i] = sx;
      syBuf[i] = syy;
      // half the side of a picture dot, or the radius of a text dot
      srBuf[i] = kind[i] === 2 && s.dotSide ? 0.5 * s.dotSide * persp : size[i] * persp * s.dpr;
    }

    // Particles with a colour of their own are written straight into a frame
    // buffer as small squares: any number of colours, and fast enough for a
    // dense picture. The buffer replaces the canvas, so it goes first.
    if (s.owned) {
      const W = canvas.width, H = canvas.height;
      if (!pixImg || pixImg.width !== W || pixImg.height !== H) {
        pixImg = ctx.createImageData(W, H);
        pix = new Uint32Array(pixImg.data.buffer);
      } else {
        pix.fill(0);
      }
      const alpha = Math.round(255 * (0.45 + 0.55 * s.t)) << 24;
      for (let i = 0; i < s.count; i++) {
        if (kind[i] !== 2) continue;
        const half = s.dotSide ? srBuf[i] : srBuf[i] * 0.9;
        let xa = Math.round(sxBuf[i] - half), xb = Math.round(sxBuf[i] + half);
        let ya = Math.round(syBuf[i] - half), yb = Math.round(syBuf[i] + half);
        if (xb <= xa) xb = xa + 1;
        if (yb <= ya) yb = ya + 1;
        if (xa < 0) xa = 0;
        if (ya < 0) ya = 0;
        if (xb > W) xb = W;
        if (yb > H) yb = H;
        const c = col[i] | alpha;
        for (let y = ya; y < yb; y++) {
          const row = y * W;
          for (let x = xa; x < xb; x++) pix[row + x] = c;
        }
      }
      ctx.putImageData(pixImg, 0, 0);
    } else {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    for (let pass = 0; pass < 2; pass++) {
      ctx.fillStyle = pass ? s.accent : s.ink;
      ctx.globalAlpha = (pass ? 0.55 : 0.3) + (pass ? 0.4 : 0.5) * s.t;
      ctx.beginPath();
      let any = false;
      for (let i = 0; i < s.count; i++) {
        if (kind[i] !== pass) continue;
        any = true;
        ctx.moveTo(sxBuf[i] + srBuf[i], syBuf[i]);
        ctx.arc(sxBuf[i], syBuf[i], srBuf[i], 0, TAU);
      }
      if (any) ctx.fill();
    }
    ctx.globalAlpha = 1;

    if (s.visible && !document.hidden && !reduced) kick();
    else lastNow = 0;
  };

  function kick() {
    if (!raf && s.count) raf = requestAnimationFrame(frame);
  }

  /* ---------- Interaction ---------- */
  const local = (e) => {
    const r = canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    const [x, y] = local(e);
    Object.assign(pointer, { down: true, startX: x, startY: y, lastX: x, lastY: y, moved: 0, downAt: performance.now(), x, y });
    canvas.classList.add('is-dragging');
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* not capturable */ }
    kick();
  });

  canvas.addEventListener('pointermove', (e) => {
    const [x, y] = local(e);
    pointer.x = x;
    pointer.y = y;
    pointer.inside = true;
    if (pointer.down) {
      const dx = x - pointer.lastX, dy = y - pointer.lastY;
      pointer.moved += Math.abs(dx) + Math.abs(dy);
      s.userYaw = clamp(s.userYaw + dx * 0.007, -1.3, 1.3);
      s.userPitch = clamp(s.userPitch + dy * 0.005, -0.7, 0.7);
      pointer.lastX = x;
      pointer.lastY = y;
    }
    kick();
  });

  const release = (e, cancelled) => {
    if (!pointer.down) return;
    pointer.down = false;
    canvas.classList.remove('is-dragging');
    const quick = performance.now() - pointer.downAt < 450;
    if (!cancelled && pointer.moved < 6 && quick) resample();
    kick();
  };
  canvas.addEventListener('pointerup', (e) => release(e, false));
  canvas.addEventListener('pointercancel', (e) => release(e, true));
  canvas.addEventListener('pointerleave', () => { pointer.inside = false; kick(); });

  if (form && input) {
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      // an empty box goes back to what the scene opened with
      s.text = input.value.trim() || DEFAULT_TEXT;
      s.image = input.value.trim() ? null : s.defaultImage;
      setTarget();
      resample();
    });
    // an image on the clipboard can be pasted straight into the box
    input.addEventListener('paste', (e) => {
      const files = e.clipboardData ? Array.from(e.clipboardData.files || []) : [];
      const img = files.find((f) => /^image\//.test(f.type));
      if (img) { e.preventDefault(); useImage(img); }
    });
  }

  if (fileInput) {
    fileInput.addEventListener('change', () => {
      useImage(fileInput.files && fileInput.files[0]);
      fileInput.value = '';
    });
  }
  const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).indexOf('Files') >= 0;
  stage.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    stage.classList.add('is-drop');
  });
  stage.addEventListener('dragleave', () => stage.classList.remove('is-drop'));
  stage.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    stage.classList.remove('is-drop');
    useImage(e.dataTransfer.files[0]);
  });

  stepButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      s.steps = Math.max(1, parseInt(btn.dataset.steps, 10) || 64);
      stepButtons.forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
      restart();
    });
  });

  /* ---------- Lifecycle ---------- */
  if ('IntersectionObserver' in window) {
    new IntersectionObserver((entries) => {
      s.visible = entries[0].isIntersecting;
      if (s.visible) kick();
    }).observe(stage);
  }
  if ('ResizeObserver' in window) new ResizeObserver(resize).observe(stage);
  else window.addEventListener('resize', resize);

  window.addEventListener('scroll', kick, { passive: true });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) kick(); });
  if (reduceQuery.addEventListener) reduceQuery.addEventListener('change', () => { restart(); });

  new MutationObserver(() => { readColors(); kick(); })
    .observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  readColors();
  resize();
  // Open with the page's picture when it names one, otherwise with the text.
  if (root.dataset.image) {
    s.hold = true;
    loadPicture(root.dataset.image, (c) => {
      s.hold = false;
      if (c) {
        s.defaultImage = c;
        s.image = c;
        setTarget();
      }
      restart();
    });
  } else {
    restart();
  }

  // The word is drawn with the page font; redo it once the font has loaded.
  if (document.fonts && document.fonts.load) {
    document.fonts.load('700 180px Inter').then(() => { if (!s.image) { setTarget(); kick(); } }).catch(() => {});
  }
})();
