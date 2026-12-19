/* 홈 화면 바로가기 안내
 * - 홈 화면 아이콘으로 열었으면(standalone) 아무것도 안 띄운다.
 * - 안드로이드 크롬/삼성인터넷: 앱 설치 창을 버튼 한 번으로 띄운다(브라우저 정책상 완전 자동은 불가).
 * - 아이폰 사파리/크롬: 설치 API가 없어 "공유 → 홈 화면에 추가" 순서를 그림으로 안내.
 * - 카카오톡·메신저 등 앱 안 브라우저: 홈 화면 추가가 안 되므로 크롬/사파리로 열도록 안내.
 * - "다음에"를 누르면 3일 동안 안 띄운다. 첫 화면을 열 때 한 번만 띄운다.
 */
(function () {
  // 레거시: 안내 창 자동 표시는 꺼 둠 (2026-12-20). 다시 쓰려면 true.
  // 꺼져 있어도 ?install=ios|android|inapp 로 미리보기는 가능. 아이콘·manifest는 그대로 유지.
  const ENABLED = false;
  const KEY_DONE = 'knuh.install.done';
  const KEY_LATER = 'knuh.install.later';
  const ls = {
    get: k => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
  };
  const ua = navigator.userAgent || '';
  const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const isIOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/.test(ua);
  const inApp = /KAKAOTALK|NAVER\(inapp|Line\/|Instagram|FBAN|FBAV|DaumApps|everytimeApp|; wv\)/i.test(ua);
  const isKakao = /KAKAOTALK/i.test(ua);
  const isSamsung = /SamsungBrowser/.test(ua);
  const isIOSChrome = isIOS && /CriOS/.test(ua);
  const isMobile = isIOS || isAndroid;

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
  }

  if (isStandalone()) { ls.set(KEY_DONE, '1'); return; }

  let deferred = null;
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    deferred = e;
    const btn = document.getElementById('instGo');
    if (btn) btn.disabled = false;
  });
  window.addEventListener('appinstalled', () => { ls.set(KEY_DONE, '1'); close(); });

  // 홈 화면 앱이 이미 있는지 (안드로이드 크롬만 알려줌)
  async function alreadyInstalled() {
    try {
      if (!navigator.getInstalledRelatedApps) return false;
      const apps = await navigator.getInstalledRelatedApps();
      return apps.length > 0;
    } catch { return false; }
  }

  function close() {
    const el = document.getElementById('instSheet');
    if (el) { el.classList.remove('show'); setTimeout(() => el.remove(), 250); }
  }
  function later() { ls.set(KEY_LATER, String(Date.now())); close(); }

  const shareIcon = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V3"/><path d="m7 8 5-5 5 5"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/></svg>';
  const plusIcon = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="4"/><path d="M12 8v8M8 12h8"/></svg>';

  function body(mode) {
    if (mode === 'inapp') {
      const ext = isAndroid ? '크롬' : '사파리';
      return `
        <p class="inst-desc">지금은 메신저 안 화면이라 홈 화면에 추가할 수 없어요. <b>${ext}</b>로 열어서 추가해 주세요.</p>
        ${isAndroid || isKakao ? `<button class="btn btn-primary inst-go" id="instOpen">${ext}로 열기</button>`
          : `<ol class="inst-steps"><li>오른쪽 아래(또는 위) <b>⋯</b> 버튼</li><li><b>Safari로 열기</b> (또는 기본 브라우저로 열기)</li><li>열린 화면에서 다시 안내를 따라 주세요</li></ol>`}`;
    }
    if (mode === 'ios') {
      return `
        <p class="inst-desc">아이폰은 직접 추가해야 해요. 10초면 돼요.</p>
        <ol class="inst-steps">
          ${isIOSChrome
            ? `<li>주소창 오른쪽 <b>공유</b> 버튼 <span class="inst-ic">${shareIcon}</span> 누르기<br><small>안 보이면 <b>⋯</b> → 맨 아래 <b>Chrome 공유</b></small></li>`
            : `<li>화면 아래 <b>공유</b> 버튼 <span class="inst-ic">${shareIcon}</span> 누르기<br><small>안 보이면 <b>⋯</b> 를 먼저 누르세요</small></li>`}
          <li>목록을 <b>맨 아래쪽까지</b> 내려서 <b>홈 화면에 추가</b> <span class="inst-ic">${plusIcon}</span><br><small>복사·인쇄 등이 있는 칸 아래에 있어요</small></li>
          <li><b>웹 앱으로 열기</b>는 켜진 그대로 두고 오른쪽 위 <b>추가</b></li>
        </ol>
        <button class="btn btn-primary inst-go" id="instOk">확인했어요</button>`;
    }
    // android
    return `
      <p class="inst-desc">버튼을 누르고 <b>설치</b>(또는 <b>추가</b>)를 누르면 홈 화면에 아이콘이 생겨요.</p>
      <button class="btn btn-primary inst-go" id="instGo" ${deferred ? '' : 'disabled'}>홈 화면에 추가</button>
      <p class="inst-fallback" id="instFallback" hidden>버튼이 안 되면 브라우저 메뉴 <b>⋮</b>(삼성 인터넷은 <b>≡</b>) → <b>홈 화면에 추가</b> 또는 <b>현재 페이지 추가 → 홈 화면</b></p>`;
  }

  function show(mode) {
    if (document.getElementById('instSheet')) return;
    const el = document.createElement('div');
    el.id = 'instSheet'; el.className = 'inst-wrap';
    el.innerHTML = `
      <div class="inst-dim"></div>
      <div class="inst-sheet" role="dialog" aria-label="홈 화면에 추가">
        <div class="inst-head">
          <img src="/img/icon-192.png" alt="" class="inst-icon">
          <div><div class="inst-title">홈 화면에 추가해 두세요</div><div class="inst-sub">다음부터 아이콘 한 번으로 바로 열려요</div></div>
        </div>
        ${body(mode)}
        <button class="inst-later" id="instLater">다음에</button>
      </div>`;
    document.body.appendChild(el);
    requestAnimationFrame(() => el.classList.add('show'));
    el.querySelector('.inst-dim').addEventListener('click', later);
    el.querySelector('#instLater').addEventListener('click', later);
    const ok = el.querySelector('#instOk');
    // 아이폰은 홈 화면 앱과 사파리가 저장공간을 따로 써서 추가했는지 알 수 없다 → 30일 동안 안 띄움
    if (ok) ok.addEventListener('click', () => { ls.set(KEY_LATER, String(Date.now() + 27 * 864e5)); close(); });
    const open = el.querySelector('#instOpen');
    if (open) open.addEventListener('click', () => {
      const url = location.origin + '/';
      if (isKakao) location.href = 'kakaotalk://web/openExternal?url=' + encodeURIComponent(url);
      else location.href = 'intent://' + location.host + '/#Intent;scheme=https;package=com.android.chrome;end';
    });
    const go = el.querySelector('#instGo');
    if (go) {
      go.addEventListener('click', async () => {
        if (!deferred) return;
        deferred.prompt();
        const r = await deferred.userChoice.catch(() => null);
        deferred = null;
        if (r && r.outcome === 'accepted') { ls.set(KEY_DONE, '1'); close(); }
        else go.disabled = true;
      });
      // 몇 초 지나도 설치 창을 못 받으면(삼성 인터넷 등) 메뉴로 추가하는 방법을 보여준다
      setTimeout(() => { if (!deferred) { const f = document.getElementById('instFallback'); if (f) f.hidden = false; } }, 2500);
    }
  }

  async function start() {
    if (!ENABLED && !/[?&]install=/.test(location.search)) return;
    if (!isMobile && !/[?&]install=/.test(location.search)) return;   // PC는 안 띄움
    if (ls.get(KEY_DONE) && !/[?&]install=/.test(location.search)) return;
    const t = Number(ls.get(KEY_LATER) || 0);
    if (Date.now() - t < 3 * 864e5 && !/[?&]install=/.test(location.search)) return;
    if (isAndroid && !inApp && await alreadyInstalled()) { ls.set(KEY_DONE, '1'); return; }
    const forced = (location.search.match(/[?&]install=(\w+)/) || [])[1];   // 미리보기: ?install=ios|android|inapp
    const mode = forced || (inApp ? 'inapp' : isIOS ? 'ios' : 'android');
    show(mode);
  }
  window.addEventListener('load', () => setTimeout(start, 1200));
})();
