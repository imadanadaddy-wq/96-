/* ===== 메인 화면 날씨 연출 (대구 북구) =====
 * 비: 하단에 우산 든 세 친구 + 빗줄기·물방울
 * 눈: 하단에 눈사람과 세 친구 + 눈송이
 * 미리보기: 주소 뒤에 ?wx=rain 또는 ?wx=snow
 */
(function () {
  'use strict';
  const reduceMotion = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---------- 날씨 코드 → 연출 ----------
  function kindOf(code) {
    if ([71, 73, 75, 77, 85, 86].includes(code)) return 'snow';
    if ([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99].includes(code)) return 'rain';
    return null;
  }

  // ---------- DOM ----------
  const canvas = document.createElement('canvas');
  canvas.className = 'wx-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d');

  let kind = null, onMain = false, running = false, W = 0, H = 0, parts = [], splashes = [], last = 0;

  // 로고 옆 작은 캐릭터 배지
  function makeBadge() {
    const wrap = document.createElement('span');
    wrap.className = 'wx-badge';
    wrap.dataset.kind = kind || '';
    wrap.setAttribute('aria-hidden', 'true');
    const names = kind === 'rain' ? ['rain-usagi', 'rain-chiikawa', 'rain-hachiware'] : kind === 'snow' ? ['snow-group'] : [];
    names.forEach((n, i) => {
      const im = new Image();
      im.src = '/img/wx/' + n + '.webp';
      im.alt = '';
      im.className = 'wx-mini';
      im.style.animationDelay = (-i * 0.8) + 's';
      wrap.appendChild(im);
    });
    return wrap;
  }
  function placeBadge() {
    const brand = document.querySelector('#app .brand');
    const old = brand && brand.querySelector('.wx-badge');
    const want = !!kind && onMain;
    if (!brand) return;
    if (!want) { if (old) old.remove(); return; }
    if (old && old.dataset.kind === kind) return;
    if (old) old.remove();
    const logo = brand.firstElementChild;
    logo.insertAdjacentElement('afterend', makeBadge());
  }

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth; H = window.innerHeight;
    canvas.width = W * dpr; canvas.height = H * dpr;
    canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  const rnd = (a, b) => a + Math.random() * (b - a);

  function seed() {
    parts = []; splashes = [];
    const k = Math.min(1.6, Math.max(0.8, (W * H) / (390 * 844)));
    if (kind === 'rain') for (let i = 0; i < 150 * k; i++) parts.push(drop(true));
    if (kind === 'snow') for (let i = 0; i < 140 * k; i++) parts.push(flake(true));
  }
  function drop(init) {
    const z = rnd(0.4, 1);
    return { x: rnd(-40, W + 20), y: init ? rnd(-H, H) : rnd(-60, -10), z,
      len: 7 + z * 13, v: 230 + z * 270, a: 0.16 + z * 0.34 };
  }
  function flake(init) {
    const z = Math.pow(Math.random(), 1.4);
    return { x: rnd(0, W), y: init ? rnd(-20, H) : rnd(-20, -4), z,
      r: 1 + z * 3.2, v: 9 + z * 22, ph: rnd(0, 6.28), sw: rnd(0.3, 0.8), amp: 6 + z * 18, a: 0.35 + z * 0.55 };
  }

  function frame(t) {
    if (!running) return;
    const dt = Math.min(0.05, (t - last) / 1000 || 0.016); last = t;
    ctx.clearRect(0, 0, W, H);
    const ground = H - 6;
    if (kind === 'rain') {
      ctx.lineCap = 'round';
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i];
        p.y += p.v * dt; p.x += p.v * 0.12 * dt;
        if (p.y > ground) {
          if (p.z > 0.7 && splashes.length < 40) splashes.push({ x: p.x, y: ground - rnd(0, 18), r: 1, a: 0.45 });
          parts[i] = drop(false); continue;
        }
        ctx.strokeStyle = 'rgba(160,200,245,' + p.a.toFixed(3) + ')';
        ctx.lineWidth = 0.7 + p.z;
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - p.len * 0.12, p.y - p.len); ctx.stroke();
      }
      ctx.lineWidth = 1;
      for (let i = splashes.length - 1; i >= 0; i--) {
        const s = splashes[i];
        s.r += 30 * dt; s.a -= 0.9 * dt;
        if (s.a <= 0) { splashes.splice(i, 1); continue; }
        ctx.strokeStyle = 'rgba(180,215,250,' + s.a.toFixed(3) + ')';
        ctx.beginPath(); ctx.ellipse(s.x, s.y, s.r, s.r * 0.3, 0, 0, 6.283); ctx.stroke();
      }
    } else if (kind === 'snow') {
      const ts = t / 1000;
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i];
        p.y += p.v * dt; p.x += (Math.sin(ts * p.sw + p.ph) * p.amp * 0.35 + 3 * p.z) * dt;
        if (p.y > H + 6 || p.x > W + 10) { parts[i] = flake(false); continue; }
        const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 1.8);
        g.addColorStop(0, 'rgba(255,255,255,' + p.a.toFixed(3) + ')');
        g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r * 1.8, 0, 6.283); ctx.fill();
      }
    }
    requestAnimationFrame(frame);
  }

  function sync() {
    const show = !!kind && onMain;
    document.body.classList.toggle('wx-on', show);
    document.body.dataset.wx = show ? kind : '';
    if (show && !running && !reduceMotion && !document.hidden) {
      running = true; last = performance.now(); resize(); seed(); requestAnimationFrame(frame);
    } else if (!show && running) {
      running = false; ctx.clearRect(0, 0, W, H);
    }
  }

  function watchMain() {
    const app = document.getElementById('app');
    if (!app) return;
    const check = () => { const m = !!app.querySelector('.role-grid'); if (m !== onMain) { onMain = m; sync(); } placeBadge(); };
    new MutationObserver(check).observe(app, { childList: true });
    check();
  }

  async function load() {
    const q = new URLSearchParams(location.search).get('wx');
    let k = q === 'rain' || q === 'snow' ? q : null;
    if (!k && !q) {
      try { const r = await fetch('/api/weather', { cache: 'no-store' }); if (r.ok) k = kindOf((await r.json()).code); } catch (e) {}
    }
    if (k !== kind) { kind = k; if (running) seed(); sync(); placeBadge(); }
  }

  function init() {
    document.body.prepend(canvas);
    window.addEventListener('resize', () => { if (running) { resize(); seed(); } });
    document.addEventListener('visibilitychange', () => { if (document.hidden) running = false; else sync(); });
    watchMain();
    load();
    if (!new URLSearchParams(location.search).get('wx')) setInterval(load, 10 * 60 * 1000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
