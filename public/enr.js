/* ===== 보이스ENR 명단 작성 (나이트용) =====
 * 병실 명단 사진 → 폰 브라우저 안에서 글자 인식(Tesseract.js) → 확인·수정 → A4 가로 바코드 시트 인쇄
 * 사진과 번호는 서버로 보내지 않는다. 이름은 앞 두 글자만 남기고 가린다(이영순 → 이영O).
 */
(function () {
  'use strict';

  const TESS_SRC = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------- 이름 가리기 ----------
  function maskName(raw) {
    const s = String(raw || '').replace(/\s+/g, '');
    const m = s.match(/^([가-힣]+)([A-Za-z])?/);
    if (!m) return '';
    const core = m[1], suf = m[2] ? ' ' + m[2].toUpperCase() : '';
    let shown;
    if (core.length >= 3) shown = core.slice(0, 2) + 'O';
    else if (core.length === 2) shown = core[0] + 'O';
    else shown = 'O';
    return shown + suf;
  }

  // ---------- 상태 ----------
  let host = null, onExit = null;
  let stage = 'pick';          // pick | preview | reading | review | sheet
  let photoUrl = null, photoBlob = null;
  let progress = { label: '', pct: 0 };
  let sheet = { date: '', rows: [] };   // rows: [{room, num, name}]
  let worker = null;

  // ---------- 화면 ----------
  function render() {
    if (!host) return;
    if (stage === 'pick') return renderPick();
    if (stage === 'preview') return renderPreview();
    if (stage === 'reading') return renderReading();
    if (stage === 'review') return renderReview();
    if (stage === 'sheet') return renderSheet();
  }

  function renderPick() {
    host.innerHTML = `
      <div class="card step-card enr-card">
        <h2 class="step-h">명단 사진</h2>
        <p class="step-desc">병실 명단을 찍거나 저장된 사진을 올려주세요. 사진과 번호는 서버로 보내지 않고 이 폰 안에서만 처리돼요.</p>
        <div class="enr-pick">
          <label class="enr-pick-btn">
            <input type="file" accept="image/*" capture="environment" id="enrCam" hidden>
            <span class="enr-pick-ico">📷</span><b>사진 촬영</b><small>카메라로 바로 찍기</small>
          </label>
          <label class="enr-pick-btn">
            <input type="file" accept="image/*" id="enrFile" hidden>
            <span class="enr-pick-ico">🖼️</span><b>사진 올리기</b><small>폰에 저장된 사진</small>
          </label>
        </div>
        <div class="enr-tips">
          <b>이렇게 찍어주세요</b>
          <ul>
            <li><b>등록번호가 잘리지 않게</b> (가장 중요)</li>
            <li>병실·등록번호·환자명 칸이 다 나오게</li>
            <li>표가 기울지 않게 정면에서</li>
            <li>그림자·빛 반사 없이 밝은 곳에서</li>
          </ul>
        </div>
      </div>`;
    const onPick = (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      if (photoUrl) URL.revokeObjectURL(photoUrl);
      photoBlob = f; photoUrl = URL.createObjectURL(f);
      stage = 'preview'; render();
    };
    host.querySelector('#enrCam').addEventListener('change', onPick);
    host.querySelector('#enrFile').addEventListener('change', onPick);
  }

  function renderPreview() {
    host.innerHTML = `
      <div class="card step-card enr-card">
        <h2 class="step-h">사진 확인</h2>
        <p class="step-desc">번호가 또렷하게 보이면 다음을 눌러주세요.</p>
        <div class="enr-photo"><img src="${photoUrl}" alt="올린 명단 사진"></div>
      </div>
      <div class="step-action enr-actions">
        <button class="btn btn-ghost" id="enrRepick">다시 선택</button>
        <button class="btn btn-primary" id="enrNext">다음</button>
      </div>`;
    host.querySelector('#enrRepick').addEventListener('click', () => { stage = 'pick'; render(); });
    host.querySelector('#enrNext').addEventListener('click', startReading);
  }

  function renderReading() {
    host.innerHTML = `
      <div class="card step-card enr-card enr-reading">
        <div class="enr-spinner"></div>
        <h2 class="step-h">명단 읽는 중…</h2>
        <p class="step-desc" id="enrProgLabel">${esc(progress.label)}</p>
        <div class="enr-bar"><i id="enrProgBar" style="width:${Math.round(progress.pct * 100)}%"></i></div>
        <p class="enr-note">처음 한 번은 글자 인식 파일(약 5MB)을 받느라 조금 더 걸려요.</p>
      </div>`;
  }
  function setProgress(label, pct) {
    progress = { label, pct };
    const l = document.getElementById('enrProgLabel'), b = document.getElementById('enrProgBar');
    if (l) l.textContent = label;
    if (b) b.style.width = Math.round(pct * 100) + '%';
  }

  function numOk(n) { return !n || /^\d{6,9}$/.test(n); }
  function roomOk(r) { return /^\d{3,5}$/.test(r); }

  function labelled(rows) {
    const cnt = {};
    return rows.map(r => { cnt[r.room] = (cnt[r.room] || 0) + 1; return { ...r, idx: cnt[r.room] }; });
  }

  function renderReview() {
    const rows = labelled(sheet.rows);
    const bad = rows.some(r => !numOk(r.num) || !roomOk(r.room));
    host.innerHTML = `
      <div class="card step-card enr-card">
        <h2 class="step-h">읽은 결과 확인</h2>
        <p class="step-desc">사진과 번호가 맞는지 꼭 확인해 주세요. 틀린 칸은 눌러서 고칠 수 있어요. 번호가 없는 줄은 빈 병상으로 나가요.</p>
        <label class="enr-date">날짜 <input type="text" id="enrDate" value="${esc(sheet.date)}" placeholder="2026-12-19" inputmode="numeric"></label>
        <div class="enr-rows">
          <div class="enr-row enr-row-h"><span>병실</span><span>등록번호</span><span>이름</span><span></span></div>
          ${rows.map((r, i) => `
            <div class="enr-row" data-i="${i}">
              <span class="enr-room"><input value="${esc(r.room)}" data-f="room" inputmode="numeric" class="${roomOk(r.room) ? '' : 'bad'}" aria-label="병실"><em>-${r.idx}</em></span>
              <input value="${esc(r.num)}" data-f="num" inputmode="numeric" placeholder="빈 병상" class="${numOk(r.num) ? '' : 'bad'}" aria-label="등록번호">
              <input value="${esc(r.name)}" data-f="name" placeholder="-" aria-label="이름">
              <button class="enr-del" data-del="${i}" aria-label="줄 삭제">×</button>
            </div>`).join('')}
        </div>
        <button class="btn btn-ghost btn-sm enr-add" id="enrAdd">+ 줄 추가</button>
      </div>
      <div class="step-action enr-actions">
        <button class="btn btn-ghost" id="enrRetake">사진 다시</button>
        <button class="btn btn-primary" id="enrMake" ${bad || !rows.length ? 'disabled' : ''}>${bad ? '빨간 칸을 고쳐주세요' : '바코드 만들기'}</button>
      </div>`;

    host.querySelector('#enrDate').addEventListener('input', e => { sheet.date = e.target.value.trim(); });
    host.querySelectorAll('.enr-row[data-i] input').forEach(inp => {
      inp.addEventListener('change', e => {
        const i = Number(e.target.closest('.enr-row').dataset.i), f = e.target.dataset.f;
        let v = e.target.value.trim();
        if (f === 'num' || f === 'room') v = v.replace(/\D/g, '');
        if (f === 'name') v = maskName(v) || v.slice(0, 8);
        sheet.rows[i][f] = v;
        renderReview();
      });
    });
    host.querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', () => {
      sheet.rows.splice(Number(b.dataset.del), 1); renderReview();
    }));
    host.querySelector('#enrAdd').addEventListener('click', () => {
      const last = sheet.rows[sheet.rows.length - 1];
      sheet.rows.push({ room: last ? last.room : '', num: '', name: '' }); renderReview();
    });
    host.querySelector('#enrRetake').addEventListener('click', () => { stage = 'pick'; render(); });
    host.querySelector('#enrMake').addEventListener('click', () => { stage = 'sheet'; render(); });
  }

  // ---------- 바코드 시트 ----------
  function groups(rows) {
    const out = [];
    labelled(rows).forEach(r => {
      let g = out[out.length - 1];
      if (!g || g.room !== r.room) { g = { room: r.room, cells: [] }; out.push(g); }
      g.cells.push(r);
    });
    return out;
  }
  // A4 가로 페이지를 300dpi 캔버스로 직접 그린다 (폰 인쇄 설정과 무관하게 항상 같은 모양)
  const DPI_K = 300 / 25.4;                 // mm → px
  const PW = Math.round(297 * DPI_K), PH = Math.round(210 * DPI_K);
  const FONT = "'Pretendard Variable', Pretendard, 'Apple SD Gothic Neo', 'Noto Sans KR', sans-serif";
  function pages() {
    const gs = groups(sheet.rows), out = [];
    for (let i = 0; i < gs.length; i += 5) out.push(gs.slice(i, i + 5));
    return out;
  }
  function drawPage(pg, pi, total) {
    const mm = v => Math.round(v * DPI_K);
    const c = document.createElement('canvas'); c.width = PW; c.height = PH;
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, PW, PH);
    const M = 8, GAP = 3, HEAD = 7.5;
    g.fillStyle = '#111'; g.textBaseline = 'alphabetic';
    g.font = `700 ${mm(5)}px ${FONT}`; g.textAlign = 'left';
    g.fillText('보이스ENR 명단 (나이트)', mm(M), mm(M + 5));
    g.font = `400 ${mm(3.6)}px ${FONT}`; g.fillStyle = '#555'; g.textAlign = 'right';
    g.fillText(sheet.date + (total > 1 ? ` · ${pi + 1}/${total}` : ''), mm(297 - M), mm(M + 5));
    const cols = Math.max(pg.length, 3);
    const colW = (297 - 2 * M - GAP * (cols - 1)) / cols;
    const top = M + 9;
    const maxRows = Math.max(...pg.map(gr => gr.cells.length), 1);
    const cellH = Math.min(43, (210 - top - HEAD - M) / maxRows);
    pg.forEach((gr, ci) => {
      const x = M + ci * (colW + GAP);
      g.fillStyle = '#222'; g.fillRect(mm(x), mm(top), mm(colW), mm(HEAD));
      g.fillStyle = '#fff'; g.font = `700 ${mm(5)}px ${FONT}`; g.textAlign = 'center';
      g.fillText(gr.room, mm(x + colW / 2), mm(top + HEAD - 2));
      gr.cells.forEach((cell, ri) => {
        const y = top + HEAD + ri * cellH;
        g.strokeStyle = '#999'; g.lineWidth = mm(0.3);
        g.strokeRect(mm(x), mm(y), mm(colW), mm(cellH));
        g.fillStyle = '#111'; g.textAlign = 'left'; g.font = `700 ${mm(4.3)}px ${FONT}`;
        g.fillText(`${gr.room}-${cell.idx}`, mm(x + 2), mm(y + 6));
        if (cell.name) { g.textAlign = 'right'; g.font = `400 ${mm(3.7)}px ${FONT}`; g.fillStyle = '#333'; g.fillText(cell.name, mm(x + colW - 2), mm(y + 6)); }
        if (!cell.num) {
          g.textAlign = 'center'; g.fillStyle = '#aaa'; g.font = `400 ${mm(3.5)}px ${FONT}`;
          g.fillText('빈 병상', mm(x + colW / 2), mm(y + cellH / 2 + 2));
          return;
        }
        // 바코드: 모듈(막대 한 칸) 폭을 정수 픽셀로 맞춰 선명하게
        const bcTop = y + 8.5, bcBot = y + cellH - 7, bcH = Math.max(6, Math.min(22, bcBot - bcTop));
        const tmp = document.createElement('canvas');
        let mod = 4;
        for (; mod >= 2; mod--) {
          window.JsBarcode(tmp, cell.num, { format: 'CODE128', displayValue: false, margin: 0, width: mod, height: mm(bcH), background: '#ffffff', lineColor: '#000000' });
          if (tmp.width <= mm(colW - 8)) break;
        }
        g.imageSmoothingEnabled = false;
        g.drawImage(tmp, Math.round(mm(x + colW / 2) - tmp.width / 2), mm(bcTop + (bcBot - bcTop - bcH) / 2));
        g.fillStyle = '#111'; g.textAlign = 'center'; g.font = `400 ${mm(3.9)}px ${FONT}`;
        g.fillText(cell.num, mm(x + colW / 2), mm(y + cellH - 2.2));
      });
    });
    return c;
  }
  let pageCanvases = [], pdfBlob = null;
  async function buildPages() {
    try { if (document.fonts && document.fonts.ready) await document.fonts.ready; } catch (e) {}
    const ps = pages();
    pageCanvases = ps.map((pg, i) => drawPage(pg, i, ps.length));
    pdfBlob = null;
  }
  function loadScript(src) {
    return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('PDF 도구를 불러오지 못했어요. 인터넷 연결을 확인해 주세요.')); document.head.appendChild(s); });
  }
  async function makePdf() {
    if (pdfBlob) return pdfBlob;
    if (!window.jspdf) await loadScript('https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js');
    const doc = new window.jspdf.jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4', compress: true });
    pageCanvases.forEach((c, i) => {
      if (i) doc.addPage('a4', 'landscape');
      doc.addImage(c.toDataURL('image/png'), 'PNG', 0, 0, 297, 210, undefined, 'FAST');
    });
    pdfBlob = doc.output('blob');
    return pdfBlob;
  }
  function pdfName() { return `ENR_${(sheet.date || 'list').replace(/[^\d-]/g, '')}.pdf`; }

  async function renderSheet() {
    host.innerHTML = `
      <div class="enr-sheet-imgs" id="enrImgs"><div class="enr-spinner"></div></div>
      <p class="enr-note">A4 가로 PDF로 만들어져요. <b>공유</b>를 누르면 KNUH 앱 등으로 바로 보낼 수 있어요.</p>
      <div class="step-action enr-actions enr-actions-3">
        <button class="btn btn-ghost" id="enrEdit">수정</button>
        <button class="btn btn-ghost" id="enrSave">PDF 저장</button>
        <button class="btn btn-primary" id="enrShare">공유</button>
      </div>`;
    host.querySelector('#enrEdit').addEventListener('click', () => { stage = 'review'; render(); });
    host.querySelector('#enrSave').addEventListener('click', savePdf);
    host.querySelector('#enrShare').addEventListener('click', sharePdf);
    await buildPages();
    const box = document.getElementById('enrImgs');
    if (!box) return;
    box.innerHTML = pageCanvases.map(c => `<img src="${c.toDataURL('image/jpeg', 0.85)}" alt="바코드 시트 미리보기">`).join('');
  }
  async function savePdf() {
    try {
      const blob = await makePdf();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = pdfName();
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    } catch (e) { alert(e.message || 'PDF를 만들지 못했어요'); }
  }
  async function sharePdf() {
    try {
      const blob = await makePdf();
      const file = new File([blob], pdfName(), { type: 'application/pdf' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: pdfName() });
      } else {
        alert('이 브라우저는 바로 공유를 지원하지 않아요. PDF를 저장한 뒤 보내주세요.');
        savePdf();
      }
    } catch (e) { if (e && e.name !== 'AbortError') alert(e.message || '공유하지 못했어요'); }
  }

  // ---------- 이미지 전처리 ----------
  function loadImage(blob) {
    return new Promise((res, rej) => {
      const im = new Image();
      im.onload = () => res(im);
      im.onerror = () => rej(new Error('사진을 열 수 없어요'));
      im.src = URL.createObjectURL(blob);
    });
  }

  // 종이 부분만 잘라 흑백으로 만들고 표 선을 지운다
  async function preprocess(blob) {
    const im = await loadImage(blob);
    const MAX = 2000;
    const s = Math.min(1, MAX / Math.max(im.naturalWidth, im.naturalHeight));
    const W = Math.round(im.naturalWidth * s), H = Math.round(im.naturalHeight * s);
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(im, 0, 0, W, H);
    URL.revokeObjectURL(im.src);
    const px = g.getImageData(0, 0, W, H).data;
    const lum = new Float32Array(W * H), paper = new Uint8Array(W * H);
    for (let i = 0, p = 0; i < W * H; i++, p += 4) {
      const r = px[p], gg = px[p + 1], b = px[p + 2];
      const L = (r + gg + b) / 3, S = Math.max(r, gg, b) - Math.min(r, gg, b);
      lum[i] = L; paper[i] = (L > 110 && S < 18) ? 1 : 0;
    }
    // 종이 영역: 종이 비율이 높은 가장 긴 열/행 구간
    const smooth = (f) => {          // 표 선 몇 픽셀에 영역이 끊기지 않게 41px 평균
      const o = new Float32Array(f.length), R2 = 20; let s3 = 0;
      const pre = new Float64Array(f.length + 1);
      for (let i = 0; i < f.length; i++) pre[i + 1] = pre[i] + f[i];
      for (let i = 0; i < f.length; i++) { const a = Math.max(0, i - R2), b2 = Math.min(f.length, i + R2 + 1); o[i] = (pre[b2] - pre[a]) / (b2 - a); }
      return o;
    };
    const run = (frac0) => { const frac = smooth(frac0); let best = [0, frac.length], cur = -1; let bl = 0;
      for (let i = 0; i <= frac.length; i++) {
        const on = i < frac.length && frac[i] > 0.35;
        if (on && cur < 0) cur = i;
        if (!on && cur >= 0) { if (i - cur > bl) { bl = i - cur; best = [cur, i]; } cur = -1; }
      } return bl > 20 ? best : [0, frac.length]; };
    const colF = new Float32Array(W), rowF = new Float32Array(H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) colF[x] += paper[y * W + x];
    for (let x = 0; x < W; x++) colF[x] /= H;
    const [x0, x1] = run(colF);
    for (let y = 0; y < H; y++) { let s2 = 0; for (let x = x0; x < x1; x++) s2 += paper[y * W + x]; rowF[y] = s2 / (x1 - x0); }
    const [y0, y1] = run(rowF);
    const w = x1 - x0, h = y1 - y0;
    // 적분영상으로 지역 평균 → 적응형 이진화
    const I = new Float64Array((w + 1) * (h + 1));
    for (let y = 0; y < h; y++) { let rs = 0; for (let x = 0; x < w; x++) { rs += lum[(y + y0) * W + x + x0]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + rs; } }
    const R = 20, ink = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const ya = Math.max(0, y - R), yb = Math.min(h, y + R + 1);
      for (let x = 0; x < w; x++) {
        const xa = Math.max(0, x - R), xb = Math.min(w, x + R + 1);
        const sum = I[yb * (w + 1) + xb] - I[ya * (w + 1) + xb] - I[yb * (w + 1) + xa] + I[ya * (w + 1) + xa];
        const mean = sum / ((yb - ya) * (xb - xa));
        ink[y * w + x] = lum[(y + y0) * W + x + x0] < mean - 18 ? 1 : 0;
      }
    }
    // 표 선 지우기: 가로/세로로 60px 넘게 이어진 검은 줄
    const line = new Uint8Array(w * h), L = 60;
    for (let y = 0; y < h; y++) { let st = -1; for (let x = 0; x <= w; x++) { const on = x < w && ink[y * w + x]; if (on && st < 0) st = x; if (!on && st >= 0) { if (x - st >= L) for (let k = st; k < x; k++) line[y * w + k] = 1; st = -1; } } }
    for (let x = 0; x < w; x++) { let st = -1; for (let y = 0; y <= h; y++) { const on = y < h && ink[y * w + x]; if (on && st < 0) st = y; if (!on && st >= 0) { if (y - st >= L) for (let k = st; k < y; k++) line[k * w + x] = 1; st = -1; } } }
    const out = document.createElement('canvas'); out.width = w; out.height = h;
    const og = out.getContext('2d'); const od = og.createImageData(w, h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let near = 0;
      for (let dy = -2; dy <= 2 && !near; dy++) for (let dx = -2; dx <= 2; dx++) {
        const yy = y + dy, xx = x + dx;
        if (yy >= 0 && yy < h && xx >= 0 && xx < w && line[yy * w + xx]) { near = 1; break; }
      }
      const v = ink[y * w + x] && !near ? 0 : 255, p = (y * w + x) * 4;
      od.data[p] = od.data[p + 1] = od.data[p + 2] = v; od.data[p + 3] = 255;
    }
    og.putImageData(od, 0, 0);
    return out;
  }

  // ---------- 인식 ----------
  function loadTesseract() {
    if (window.Tesseract) return Promise.resolve();
    return new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = TESS_SRC; s.onload = res; s.onerror = () => rej(new Error('글자 인식 도구를 불러오지 못했어요. 인터넷 연결을 확인해 주세요.'));
      document.head.appendChild(s);
    });
  }

  function parse(sparse, block) {
    const words = sparse.words || [];
    const cy = (b) => (b.y0 + b.y1) / 2;
    const digits = (t) => t.replace(/[^\d]/g, '');
    const rooms = [], nums = [];
    const dateRe = /(20\d{2})\s?[-.~/]\s?(\d{1,2})\s?[-.~/]\s?(\d{1,2})/;
    const fmt = (dm) => `${dm[1]}-${dm[2].padStart(2, '0')}-${dm[3].padStart(2, '0')}`;
    let date = '';
    const bdm = (block.text || '').match(dateRe);
    if (bdm) date = fmt(bdm);
    words.forEach(wd => {
      const t = wd.text.trim();
      const dm = t.match(dateRe);
      if (dm && !date) date = fmt(dm);
      if (/^[^\d]{0,2}\d{4}[^\d]{0,2}$/.test(t) && !/^20\d{2}$/.test(digits(t))) rooms.push({ v: digits(t), x: wd.bbox.x0, y: cy(wd.bbox) });
      else if (/^\D{0,2}\d{6,9}\D{0,2}$/.test(t)) nums.push({ v: digits(t), x: wd.bbox.x0, x1: wd.bbox.x1, y: cy(wd.bbox) });
    });
    if (!rooms.length) return { date, rows: [] };
    // 병실 열: 가장 왼쪽 무리의 4자리 숫자
    const xs = rooms.map(r => r.x).sort((a, b) => a - b);
    const xMed = xs[Math.floor(xs.length / 2)];
    const roomCol = rooms.filter(r => Math.abs(r.x - xMed) < 80).sort((a, b) => a.y - b.y);
    const gaps = []; for (let i = 1; i < roomCol.length; i++) gaps.push(roomCol[i].y - roomCol[i - 1].y);
    gaps.sort((a, b) => a - b);
    const rowH = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 100;
    const bwords = (block.words || []).map(w => ({ y: cy(w.bbox), x0: w.bbox.x0, x1: w.bbox.x1, text: w.text }));
    const used = new Set();
    const rows = roomCol.map(r => {
      let best = null;
      nums.forEach((n, i) => {
        if (used.has(i) || n.x <= r.x) return;
        const d = Math.abs(n.y - r.y);
        if (d < rowH * 0.45 && (!best || d < best.d)) best = { i, d, v: n.v };
      });
      if (best) used.add(best.i);
      let name = '';
      if (best) {
        // 이름 = 등록번호 바로 오른쪽 칸의 한글 (위치로 판단해서 다른 칸 글자를 잡지 않게)
        const nb = nums[best.i], nw = nb.x1 - nb.x;
        const cand = bwords.filter(w => Math.abs(w.y - r.y) < rowH * 0.4 && w.x0 > nb.x1 - 4 && w.x0 < nb.x1 + nw * 2.2 && /[가-힣]/.test(w.text))
          .sort((p, q) => p.x0 - q.x0);
        if (cand.length) {
          // 가장 가까운 한글 덩어리와 바로 붙어 있는 조각만 이어 붙임
          let txt = cand[0].text, end = cand[0].x1;
          for (let k = 1; k < cand.length; k++) { if (cand[k].x0 - end < nw * 0.25) { txt += cand[k].text; end = cand[k].x1; } else break; }
          const m = txt.replace(/\s+/g, '').match(/([가-힣]{2,4})([A-Z](?![\/\w]))?/);
          if (m) name = maskName(m[1] + (m[2] || ''));
        }
      }
      return { room: r.v, num: best ? best.v : '', name, y: r.y, numX: best ? nums[best.i].x : 0, numX1: best ? nums[best.i].x1 : 0 };
    });
    // 병실 번호 오인식 보정: 윗줄과 한 자리만 다르고 숫자 차이가 크면 윗줄 병실로
    for (let i = 1; i < rows.length; i++) {
      const a = rows[i - 1].room, b = rows[i].room;
      if (a === b || a.length !== b.length) continue;
      let diff = 0; for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) diff++;
      const next = rows[i + 1] && rows[i + 1].room;
      if (diff === 1 && Math.abs(Number(a) - Number(b)) > 50 && next !== b) rows[i].room = a;
    }
    return { date, rows, rowH };
  }

  async function startReading() {
    stage = 'reading'; progress = { label: '사진 정리 중…', pct: 0.03 }; render();
    try {
      const canvas = await preprocess(photoBlob);
      setProgress('글자 인식 도구 준비 중…', 0.08);
      await loadTesseract();
      if (!worker) {
        worker = await window.Tesseract.createWorker('kor+eng', 1, {
          logger: m => {
            if (m.status === 'loading language traineddata') setProgress('인식 파일 받는 중…', 0.1 + 0.3 * (m.progress || 0));
            else if (m.status === 'recognizing text') setProgress(`명단 읽는 중… (${passNo}/2)`, 0.4 + 0.3 * (passNo - 1) + 0.3 * (m.progress || 0));
          }
        });
      }
      passNo = 1;
      await worker.setParameters({ tessedit_pageseg_mode: '11' });
      const sparse = (await worker.recognize(canvas)).data;
      passNo = 2;
      await worker.setParameters({ tessedit_pageseg_mode: '6' });
      const block = (await worker.recognize(canvas)).data;
      const res = parse(sparse, block);
      if (!res.rows.length) throw new Error('병실 번호를 찾지 못했어요. 표가 잘 보이게 다시 찍어주세요.');
      const missing = res.rows.filter(r => r.num && !r.name);
      if (missing.length) {
        setProgress('이름 다시 읽는 중…', 0.95);
        await worker.setParameters({ tessedit_pageseg_mode: '7' });
        for (const r of missing) {
          const w = r.numX1 - r.numX, x = Math.round(r.numX1 + w * 0.12), cw = Math.round(w * 1.9);
          const hh = Math.round(res.rowH * 0.42), y = Math.round(r.y - hh / 2);
          const c2 = document.createElement('canvas'); c2.width = cw * 2; c2.height = hh * 2;
          const g2 = c2.getContext('2d'); g2.fillStyle = '#fff'; g2.fillRect(0, 0, c2.width, c2.height);
          g2.drawImage(canvas, x, y, cw, hh, 0, 0, cw * 2, hh * 2);
          const t = (await worker.recognize(c2)).data.text || '';
          const m = t.replace(/\s+/g, '').match(/([가-힣]{2,4})([A-Z](?![\/\w]))?/);
          if (m) r.name = maskName(m[1] + (m[2] || ''));
        }
      }
      res.rows = res.rows.map(({ room, num, name }) => ({ room, num, name }));
      sheet = { date: res.date || new Date().toISOString().slice(0, 10), rows: res.rows };
      stage = 'review'; render();
    } catch (e) {
      console.error(e);
      alert(e.message || '명단을 읽지 못했어요');
      stage = 'preview'; render();
    }
  }
  let passNo = 1;

  // ---------- 바깥에 여는 API ----------
  window.KnuhEnr = {
    mount(el, opts) {
      host = el; onExit = opts && opts.onExit;
      if (stage === 'reading') stage = 'preview';
      render();
    },
    back() {   // 이 화면 안에서 한 단계 뒤로. 첫 화면이면 false
      if (stage === 'sheet') { stage = 'review'; render(); return true; }
      if (stage === 'review') { stage = 'pick'; render(); return true; }
      if (stage === 'preview') { stage = 'pick'; render(); return true; }
      if (stage === 'reading') return true;
      return false;
    },
    reset() { stage = 'pick'; sheet = { date: '', rows: [] }; if (photoUrl) URL.revokeObjectURL(photoUrl); photoUrl = null; photoBlob = null; },
    _maskName: maskName,
    _parse: parse
  };
})();
