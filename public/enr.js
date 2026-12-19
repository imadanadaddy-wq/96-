/* ===== 보이스ENR 명단 작성 (나이트용) =====
 * 병실 명단 사진 → 폰 브라우저 안에서 글자 인식(Tesseract.js) → 확인·수정 → A4 가로 바코드 시트 인쇄
 * 사진과 번호는 서버로 보내지 않는다. (인식 개선용으로 고친·헷갈린 숫자 '한 글자' 이미지만 보내고, 서버는 하루 한 번 학습 후 지운다.) 이름은 앞 두 글자만 남기고 가린다(이영순 → 이영O).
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
        <p class="step-desc">병실 명단을 찍거나 저장된 사진을 올려주세요. 사진과 번호는 서버로 보내지 않고 이 폰 안에서만 처리돼요. (인식 개선을 위해 고친 숫자 한 글자 이미지만 잠깐 저장했다가 학습 후 지워요.)</p>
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
  // 병실은 고정 (팀별, 위→아래 순서)
  const TEAMS = [
    ['9601', '9602', '9604', '9605', '9606'],
    ['9607', '9608', '9609'],
    ['9603', '9610', '9611', '9612'],
  ];
  const ALL_ROOMS = TEAMS.flat();
  function roomOk(r) { return ALL_ROOMS.includes(r); }
  function hd(a, b) {                       // 자리별로 다른 숫자 개수
    if (!a) return 0.6;                     // 못 읽은 칸: 어디든 조금의 비용
    if (a.length !== b.length) return 3;
    let d = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++;
    return d;
  }
  function pickTeam(rows) {
    let best = TEAMS[0], bestCost = Infinity;
    for (const t of TEAMS) {
      const c = rows.reduce((sum, r) => sum + (r.obs ? Math.min(...t.map(x => hd(r.obs, x))) : 0), 0);
      if (c < bestCost) { bestCost = c; best = t; }
    }
    return best;
  }
  // 병실별 침대 수 (고정): 9601·9602 1인실, 9603 2인실, 나머지 4인실
  const BEDS = { '9601': 1, '9602': 1, '9603': 2 };
  const bedsOf = r => BEDS[r] || 4;
  // 읽은 줄들을 팀의 고정 칸(병실-침대)에 순서대로 맞춘다.
  // 팀의 병실·침대 칸은 항상 다 나온다. 용지에 없는(공실) 병실은 빈 병상, 나온 병실의 못 찾은 칸은 빈 병상 + 노란 칸.
  function alignTemplate(rows, team) {
    const slots = [];
    team.forEach(room => { for (let b = 0; b < bedsOf(room); b++) slots.push(room); });
    const n = rows.length, m = slots.length;
    const SKIP = 1.0, DROP = 1.2, DROP_NUM = 50;
    const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(Infinity));
    const mv = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(''));
    dp[0][0] = 0;
    for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) {
      const c = dp[i][j]; if (c === Infinity) continue;
      if (i < n && j < m) { const v = c + hd(rows[i].obs, slots[j]); if (v < dp[i + 1][j + 1]) { dp[i + 1][j + 1] = v; mv[i + 1][j + 1] = 'M'; } }
      if (j < m) { const v = c + SKIP; if (v < dp[i][j + 1]) { dp[i][j + 1] = v; mv[i][j + 1] = 'S'; } }
      if (i < n) { const v = c + (rows[i].num ? DROP_NUM : DROP); if (v < dp[i + 1][j]) { dp[i + 1][j] = v; mv[i + 1][j] = 'D'; } }
    }
    const out = new Array(m).fill(null);
    for (let i = n, j = m; i > 0 || j > 0;) {
      const t = mv[i][j];
      if (t === 'M') { out[j - 1] = rows[i - 1]; i--; j--; }
      else if (t === 'S') j--;
      else i--;
    }
    // 공실인 병실은 출력 용지에 아예 안 나온다 → 그 병실은 빈 병상으로 그대로 두고 확인도 받지 않는다.
    // 사진에 나온 병실인데 몇 칸만 못 찾은 경우는 노란 칸으로 확인받는다.
    const seen = new Set(slots.filter((room, j) => out[j] && (out[j].obs || out[j].num)));
    return slots.map((room, j) => {
      const r = out[j];
      if (!r) return { room, num: '', name: '', roomUnsure: seen.has(room), missing: true };
      let unsure;
      if (r.obs) unsure = hd(r.obs, room) >= 2;
      else {
        const up = out.slice(0, j).reverse().find(o => o && o.obs), dn = out.slice(j + 1).find(o => o && o.obs);
        unsure = !(up && dn && hd(up.obs, room) < 2 && hd(dn.obs, room) < 2 && up.obs === dn.obs);
      }
      return { ...r, room, roomUnsure: unsure };
    });
  }


  function labelled(rows) {
    const cnt = {};
    return rows.map(r => { cnt[r.room] = (cnt[r.room] || 0) + 1; return { ...r, idx: cnt[r.room] }; });
  }

  function renderReview() {
    const rows = labelled(sheet.rows);
    const bad = rows.some(r => !numOk(r.num) || !roomOk(r.room));
    const unsureN = rows.filter(r => r.unsure).length;
    host.innerHTML = `
      <div class="card step-card enr-card">
        <h2 class="step-h">읽은 결과 확인</h2>
        <p class="step-desc">번호 밑의 사진 조각과 숫자가 같은지 꼭 확인해 주세요. 틀린 칸은 눌러서 고칠 수 있어요. 번호가 없는 줄은 빈 병상으로 나가요.</p>
        ${unsureN ? `<p class="enr-warn">노란 칸 ${unsureN}개는 확인이 필요해요. 등록번호는 8·9처럼 헷갈리는 숫자가 있고, 병실은 사진에서 잘 안 보여 짐작한 거예요. 사진과 비교해서 맞으면 <b>맞아요</b>, 틀리면 고쳐 주세요.</p>` : ''}
        <label class="enr-date">날짜 <input type="text" id="enrDate" value="${esc(sheet.date)}" placeholder="2026-12-19" inputmode="numeric"></label>
        <div class="enr-rows">
          <div class="enr-row enr-row-h"><span>병실</span><span>등록번호</span><span>이름</span><span></span></div>
          ${rows.map((r, i) => `
            <div class="enr-row" data-i="${i}">
              <span class="enr-room"><input value="${esc(r.room)}" data-f="room" inputmode="numeric" class="${!roomOk(r.room) ? 'bad' : (r.roomUnsure && r.unsure ? 'warn' : '')}" aria-label="병실"><em>-${r.idx}</em></span>
              <input value="${esc(r.num)}" data-f="num" inputmode="numeric" placeholder="빈 병상" class="${!numOk(r.num) ? 'bad' : (r.num && r.unsure && !r.roomUnsure ? 'warn' : '')}" aria-label="등록번호">
              <input value="${esc(r.name)}" data-f="name" placeholder="-" aria-label="이름">
              <button class="enr-del" data-del="${i}" aria-label="줄 삭제">×</button>
              ${(r.num && r.crop) || r.unsure ? `<div class="enr-crop${r.unsure ? ' warn' : ''}">${r.num && r.crop ? `<img src="${r.crop}" alt="사진 속 등록번호">` : '<span>사진에 이 줄이 있는지 확인</span>'}${r.unsure ? `<button class="enr-ok" data-ok="${i}">맞아요</button>` : ''}</div>` : ''}
            </div>`).join('')}
        </div>
        <button class="btn btn-ghost btn-sm enr-add" id="enrAdd">+ 줄 추가</button>
      </div>
      <div class="step-action enr-actions">
        <button class="btn btn-ghost" id="enrRetake">사진 다시</button>
        <button class="btn btn-primary" id="enrMake" ${bad || unsureN || !rows.length ? 'disabled' : ''}>${bad ? '빨간 칸을 고쳐주세요' : unsureN ? `노란 칸을 확인해 주세요 (${unsureN})` : '바코드 만들기'}</button>
      </div>`;

    host.querySelector('#enrDate').addEventListener('input', e => { sheet.date = e.target.value.trim(); });
    host.querySelectorAll('.enr-row[data-i] input').forEach(inp => {
      inp.addEventListener('change', e => {
        const i = Number(e.target.closest('.enr-row').dataset.i), f = e.target.dataset.f;
        let v = e.target.value.trim();
        if (f === 'num' || f === 'room') v = v.replace(/\D/g, '');
        if (f === 'name') v = maskName(v) || v.slice(0, 8);
        if ((f === 'num' || f === 'room') && v !== sheet.rows[i][f]) sheet.rows[i].unsure = false;
        sheet.rows[i][f] = v;
        renderReview();
      });
    });
    host.querySelectorAll('[data-ok]').forEach(b => b.addEventListener('click', () => {
      sheet.rows[Number(b.dataset.ok)].unsure = false; renderReview();
    }));
    host.querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', () => {
      sheet.rows.splice(Number(b.dataset.del), 1); renderReview();
    }));
    host.querySelector('#enrAdd').addEventListener('click', () => {
      const last = sheet.rows[sheet.rows.length - 1];
      sheet.rows.push({ room: last ? last.room : '', num: '', name: '' }); renderReview();
    });
    host.querySelector('#enrRetake').addEventListener('click', () => { stage = 'pick'; render(); });
    host.querySelector('#enrMake').addEventListener('click', () => { try { sendDigitSamples(sheet.rows); } catch {} stage = 'sheet'; render(); });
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
    pdfBlob = null; imgFiles = null; imgFilesP = null;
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
      <p class="enr-note">A4 가로로 만들어져요. <b>이미지 공유</b>를 누르고 KNUH 메신저를 고르면 바로 보낼 수 있어요. (받은 이미지를 A4 가로로 출력)</p>
      <div class="step-action enr-actions enr-actions-3">
        <button class="btn btn-ghost" id="enrEdit">수정</button>
        <button class="btn btn-ghost" id="enrSave">PDF 저장</button>
        <button class="btn btn-primary" id="enrShare">이미지 공유</button>
      </div>`;
    host.querySelector('#enrEdit').addEventListener('click', () => { stage = 'review'; render(); });
    host.querySelector('#enrSave').addEventListener('click', savePdf);
    host.querySelector('#enrShare').addEventListener('click', shareImages);
    await buildPages();
    const box = document.getElementById('enrImgs');
    if (!box) return;
    box.innerHTML = pageCanvases.map(c => `<img src="${c.toDataURL('image/jpeg', 0.85)}" alt="바코드 시트 미리보기">`).join('');
    prepareImages();   // 공유 버튼을 누르는 순간 바로 공유창이 뜨도록 미리 만들어 둔다
  }

  // ---------- 이미지(PNG) 공유: 메신저가 PDF는 못 받고 사진은 받는 경우용 ----------
  // 원본 크기(300dpi A4 가로)로 보내야 바코드가 잘 찍힌다. 페이지마다 한 장.
  let imgFiles = null, imgFilesP = null;
  function prepareImages() {
    if (imgFilesP) return imgFilesP;
    const base = pdfName().replace(/\.pdf$/, '');
    imgFilesP = Promise.all(pageCanvases.map((c, i) => new Promise(res => c.toBlob(b => res(
      new File([b], pageCanvases.length > 1 ? `${base}_${i + 1}.png` : `${base}.png`, { type: 'image/png' })), 'image/png'))))
      .then(fs => (imgFiles = fs));
    return imgFilesP;
  }
  async function shareImages() {
    try {
      const files = imgFiles || await prepareImages();
      if (navigator.canShare && navigator.canShare({ files })) {
        await navigator.share({ files });   // 제목·글 없이 파일만
      } else {
        // 공유를 못 하는 브라우저: 이미지를 내려받는다
        files.forEach(f => {
          const a = document.createElement('a');
          a.href = URL.createObjectURL(f); a.download = f.name;
          document.body.appendChild(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(a.href), 30000);
        });
      }
    } catch (e) { if (e && e.name !== 'AbortError') alert(e.message || '공유하지 못했어요'); }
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
        // 제목/글을 같이 넘기면 일부 메신저가 파일 대신 파일 이름 글자만 보낸다 → 파일만 넘긴다
        await navigator.share({ files: [file] });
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
    // 종이 부분을 원본 해상도에서 다시 잘라 긴 변 2000px로 맞춘다
    // (작게 찍힌 숫자를 줄인 뒤 자르면 8·9·3 같은 숫자가 뭉개져서 서로 헷갈림)
    const ox = x0 / s, oy = y0 / s, ow = (x1 - x0) / s, oh = (y1 - y0) / s;
    const k = Math.min(2.5, 2000 / Math.max(ow, oh));
    const w = Math.round(ow * k), h = Math.round(oh * k);
    const crop = document.createElement('canvas'); crop.width = w; crop.height = h;
    const cg = crop.getContext('2d', { willReadFrequently: true });
    cg.imageSmoothingEnabled = true; cg.imageSmoothingQuality = 'high';
    cg.drawImage(im, ox, oy, ow, oh, 0, 0, w, h);
    URL.revokeObjectURL(im.src);
    const cpx = cg.getImageData(0, 0, w, h).data;
    const clum = new Float32Array(w * h);
    for (let i = 0, p = 0; i < w * h; i++, p += 4) clum[i] = (cpx[p] + cpx[p + 1] + cpx[p + 2]) / 3;
    // 적분영상으로 지역 평균 → 적응형 이진화
    const I = new Float64Array((w + 1) * (h + 1));
    for (let y = 0; y < h; y++) { let rs = 0; for (let x = 0; x < w; x++) { rs += clum[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + rs; } }
    const R = 20, ink = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const ya = Math.max(0, y - R), yb = Math.min(h, y + R + 1);
      for (let x = 0; x < w; x++) {
        const xa = Math.max(0, x - R), xb = Math.min(w, x + R + 1);
        const sum = I[yb * (w + 1) + xb] - I[ya * (w + 1) + xb] - I[yb * (w + 1) + xa] + I[ya * (w + 1) + xa];
        const mean = sum / ((yb - ya) * (xb - xa));
        ink[y * w + x] = clum[y * w + x] < mean - 18 ? 1 : 0;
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
    out.photo = crop;   // 같은 좌표의 원본(흑백 변환 전) — 숫자 재확인·미리보기용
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
    // 두 번 읽은 결과(sparse, block)를 합쳐서, 한쪽이 놓친 병실·번호도 줍는다
    const near = (arr, x, y) => arr.some(o => Math.abs(o.y - y) < 18 && Math.abs(o.x - x) < 60);
    [words, block.words || []].forEach(list => list.forEach(wd => {
      const t = wd.text.trim();
      const dm = t.match(dateRe);
      if (dm && !date) date = fmt(dm);
      const x = wd.bbox.x0, y = cy(wd.bbox);
      if (/^[^\d]{0,2}\d{4}[^\d]{0,2}$/.test(t) && !/^20\d{2}$/.test(digits(t))) { if (!near(rooms, x, y)) rooms.push({ v: digits(t), x, y }); }
      else if (/^\D{0,2}\d{6,9}\D{0,2}$/.test(t)) { if (!near(nums, x, y)) nums.push({ v: digits(t), x, x1: wd.bbox.x1, y, y0: wd.bbox.y0, y1: wd.bbox.y1 }); }
    }));
    if (!rooms.length) return { date, rows: [] };
    // 병실 열: 가장 왼쪽 무리의 4자리 숫자
    const xs = rooms.map(r => r.x).sort((a, b) => a - b);
    const xMed = xs[Math.floor(xs.length / 2)];
    let roomCol = rooms.filter(r => Math.abs(r.x - xMed) < 80).sort((a, b) => a.y - b.y);
    // 줄 높이: 너무 가까운 간격(같은 칸을 두 번 읽은 것)은 빼고 계산
    const gaps0 = []; for (let i = 1; i < roomCol.length; i++) gaps0.push(roomCol[i].y - roomCol[i - 1].y);
    const gmax = Math.max(1, ...gaps0);
    const gaps = gaps0.filter(g => g > 25 && g > gmax * 0.25).sort((a, b) => a - b);
    const rowH = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 100;
    roomCol = roomCol.filter((r, i) => i === 0 || r.y - roomCol[i - 1].y > rowH * 0.4);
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
      return { room: r.v, obs: r.v, num: best ? best.v : '', name, y: r.y, numX: best ? nums[best.i].x : 0, numX1: best ? nums[best.i].x1 : 0, numY0: best ? nums[best.i].y0 : 0, numY1: best ? nums[best.i].y1 : 0 };
    });
    // 병실 칸을 못 읽어 빠진 줄 살리기: 아무 줄에도 안 붙은 등록번호는 새 줄로 넣고,
    // 병실은 바로 윗줄 것으로 채운 뒤 노란 칸으로 확인받는다
    const usedX = rows.filter(r => r.num).map(r => r.numX).sort((a, b) => a - b);
    const numXMed = usedX.length ? usedX[Math.floor(usedX.length / 2)] : null;
    nums.forEach((n, i) => {
      if (used.has(i) || numXMed === null || Math.abs(n.x - numXMed) > 120) return;
      if (rows.some(r => r.num && Math.abs(r.y - n.y) < rowH * 0.45)) return;
      rows.push({ room: '', num: n.v, name: '', y: n.y, numX: n.x, numX1: n.x1, numY0: n.y0, numY1: n.y1, roomUnsure: true });
    });
    rows.sort((a, b) => a.y - b.y);
    // 줄 간격이 비어 있으면(빈 병상 줄을 못 읽음) 빈 줄을 채워 넣는다
    for (let i = 1; i < rows.length; i++) {
      const gap = Math.round((rows[i].y - rows[i - 1].y) / rowH) - 1;
      for (let k = 0; k < gap && k < 6; k++) rows.splice(i, 0, { room: '', num: '', name: '', y: rows[i - 1].y + rowH, roomUnsure: true });
    }
    for (let i = 0; i < rows.length; i++) if (!rows[i].room) rows[i].room = (rows[i - 1] || rows.find(r => r.room) || { room: '' }).room;
    // 병실 번호 맞추기: 병동 병실은 고정이고 팀별로 나뉜다.
    // 사진 속 병실들과 가장 잘 맞는 팀을 고르고, 위에서 아래로 팀 순서를 지키면서
    // 읽은 숫자와 가장 덜 다른 병실을 줄마다 배정한다 (8609 → 9609 같은 오인식 보정).
    return { date, rows, rowH, roomX: xMed, numXMed };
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
      await verifyNumbers(res.rows, canvas, res);
      res.team = pickTeam(res.rows);
      res.rows = alignTemplate(res.rows, res.team);
      res.rows = res.rows.map(({ room, num, name, unsure, roomUnsure, crop, read, dis, vecs }) => ({ room, num, name, unsure: !!(unsure || roomUnsure), roomUnsure: !!roomUnsure, crop, read, dis, vecs }));
      sheet = { date: res.date || new Date().toISOString().slice(0, 10), rows: res.rows };
      stage = 'review'; render();
    } catch (e) {
      console.error(e);
      alert(e.message || '명단을 읽지 못했어요');
      stage = 'preview'; render();
    }
  }
  let passNo = 1;

  // ---------- 등록번호 재확인 ----------
  // 8·9·3·6은 흐리게 찍히면 서로 헷갈린다. 번호 칸만 원본 사진에서 크게 잘라
  // 숫자 전용으로 두 번 더 읽고, 세 번의 결과를 자리별 다수결로 정한다.
  // 결과가 엇갈린 번호는 노란 칸으로 표시하고, 모든 번호 옆에 사진 조각을 보여준다.
  let digitWorker = null;
  function numCrop(photo, r, upH) {
    const bw = r.numX1 - r.numX, bh = Math.max(8, r.numY1 - r.numY0);
    const px = Math.round(bh * 0.6), py = Math.round(bh * 0.45);
    const x = Math.max(0, r.numX - px), y = Math.max(0, r.numY0 - py);
    const w = Math.min(photo.width - x, bw + px * 2), h = Math.min(photo.height - y, bh + py * 2);
    const sc = upH / h;
    const c = document.createElement('canvas'); c.width = Math.round(w * sc); c.height = Math.round(h * sc);
    const g = c.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
    g.drawImage(photo, x, y, w, h, 0, 0, c.width, c.height);
    return c;
  }
  function stretch(c, gamma) {          // 흑백 + 명암 늘리기
    const g = c.getContext('2d', { willReadFrequently: true });
    const d = g.getImageData(0, 0, c.width, c.height), a = d.data;
    let lo = 255, hi = 0;
    for (let p = 0; p < a.length; p += 4) { const v = (a[p] + a[p + 1] + a[p + 2]) / 3; if (v < lo) lo = v; if (v > hi) hi = v; }
    const rg = Math.max(1, hi - lo);
    for (let p = 0; p < a.length; p += 4) {
      const v = Math.pow(((a[p] + a[p + 1] + a[p + 2]) / 3 - lo) / rg, gamma) * 255;
      a[p] = a[p + 1] = a[p + 2] = v;
    }
    g.putImageData(d, 0, 0); return c;
  }
  function vote(orig, reads) {
    const same = reads.filter(v => v.length === orig.length);
    if (!same.length) return { v: orig, unsure: reads.length > 0, dis: [] };
    const all = [orig, ...same];
    let out = '', unsure = same.length < reads.length; const dis = [];
    for (let i = 0; i < orig.length; i++) {
      const cnt = {}; all.forEach(v => { if (v[i] !== '?') cnt[v[i]] = (cnt[v[i]] || 0) + 1; });
      const top = Object.entries(cnt).sort((p, q) => q[1] - p[1]);
      if (top.length > 1) { unsure = true; dis.push(i); }
      out += (top.length > 1 && top[0][1] === top[1][1]) ? orig[i] : top[0][0];
    }
    return { v: out, unsure, dis };
  }

  // ---------- 숫자 판별기 (서버가 하루 한 번 학습한 작은 가중치) ----------
  // 번호 칸을 숫자 한 글자씩 16x24 흑백으로 잘라 쓴다. 고친 숫자 한 글자만 서버로 보낸다.
  const DW = 16, DH = 24;
  let digitModel; // undefined: 아직 안 받음, null: 없음
  async function loadDigitModel() {
    if (digitModel !== undefined) return digitModel;
    try {
      const r = await fetch('/api/enr/digit-model');
      digitModel = r.status === 200 ? await r.json() : null;
    } catch { digitModel = null; }
    return digitModel;
  }
  function digitVecs(c, n) {                // 번호 이미지 → n개 숫자 벡터
    const g = c.getContext('2d', { willReadFrequently: true });
    const { width: w, height: h } = c; const a = g.getImageData(0, 0, w, h).data;
    const lum = new Float32Array(w * h); let sum = 0;
    for (let i = 0, p = 0; i < w * h; i++, p += 4) { lum[i] = (a[p] + a[p + 1] + a[p + 2]) / 3; sum += lum[i]; }
    const thr = sum / (w * h) * 0.72;
    let x0 = w, x1 = -1, y0 = h, y1 = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (lum[y * w + x] < thr) {
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    if (x1 - x0 < n * 3 || y1 - y0 < 6) return null;
    const cw = (x1 - x0 + 1) / n, out = [];
    // 숫자 사이 경계: 예상 위치 근처에서 잉크가 가장 적은 세로줄
    const col = new Float32Array(w);
    for (let x = x0; x <= x1; x++) { let s = 0; for (let y = y0; y <= y1; y++) s += Math.max(0, thr - lum[y * w + x]); col[x] = s; }
    const cuts = [x0];
    for (let k = 1; k < n; k++) {
      const e = Math.round(x0 + k * cw), r = Math.max(1, Math.round(cw * 0.3));
      let bx = e, bv = Infinity;
      for (let x = Math.max(cuts[k - 1] + 2, e - r); x <= Math.min(x1 - 1, e + r); x++) { const v = col[x] + Math.abs(x - e) * 0.01; if (v < bv) { bv = v; bx = x; } }
      cuts.push(bx);
    }
    cuts.push(x1 + 1);
    const t = document.createElement('canvas'); t.width = DW; t.height = DH;
    const tg = t.getContext('2d', { willReadFrequently: true });
    tg.imageSmoothingEnabled = true; tg.imageSmoothingQuality = 'high';
    for (let k = 0; k < n; k++) {
      // 칸 안에서 잉크가 있는 가로 범위로 좁히고, 비율을 지켜 가운데에 놓는다
      let a0 = cuts[k + 1], a1 = cuts[k] - 1;
      for (let x = cuts[k]; x < cuts[k + 1]; x++) if (col[x] > 0) { if (x < a0) a0 = x; if (x > a1) a1 = x; }
      if (a1 < a0) { a0 = cuts[k]; a1 = cuts[k + 1] - 1; }
      const sw = a1 - a0 + 1, sh = y1 - y0 + 1, sc = Math.min(DW / sw, DH / sh);
      const dw = sw * sc, dh = sh * sc;
      tg.fillStyle = '#fff'; tg.fillRect(0, 0, DW, DH);
      tg.drawImage(c, a0, y0, sw, sh, (DW - dw) / 2, (DH - dh) / 2, dw, dh);
      const d = tg.getImageData(0, 0, DW, DH).data, v = new Uint8Array(DW * DH);
      let lo = 255, hi = 0;
      for (let i = 0; i < DW * DH; i++) { const L = (d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 3; if (L < lo) lo = L; if (L > hi) hi = L; }
      const rg = Math.max(1, hi - lo);
      for (let i = 0; i < DW * DH; i++) v[i] = Math.round(255 - ((d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 3 - lo) / rg * 255); // 잉크=밝게
      out.push(v);
    }
    return out;
  }
  function classify(m, v) {
    const z = new Array(10).fill(0);
    for (let k = 0; k < 10; k++) { const w = m.w[k]; let s = w[DW * DH]; for (let i = 0; i < DW * DH; i++) s += w[i] * v[i] / 255; z[k] = s; }
    const mx = Math.max(...z); const e = z.map(x => Math.exp(x - mx)); const sm = e.reduce((p, q) => p + q, 0);
    const p = e.map(x => x / sm); const d = p.indexOf(Math.max(...p));
    return { d, p: p[d] };
  }
  const b64 = v => { let s = ''; for (let i = 0; i < v.length; i++) s += String.fromCharCode(v[i]); return btoa(s); };
  // 바코드 만들기를 누를 때: 앱이 읽은 것과 최종 숫자가 다른 자리, 앱이 헷갈렸던 자리만 보낸다
  function sendDigitSamples(rows) {
    const samples = [];
    for (const r of rows) {
      if (r.sent || !r.vecs || !r.read || !/^\d+$/.test(r.num) || r.num.length !== r.read.length || r.vecs.length !== r.num.length) continue;
      const pos = new Set(r.dis || []);
      for (let i = 0; i < r.num.length; i++) if (r.num[i] !== r.read[i]) pos.add(i);
      for (const i of pos) samples.push({ y: r.num[i], r: r.read[i], p: b64(r.vecs[i]) });
      r.sent = true;
    }
    if (!samples.length) return;
    let emp = '';
    try { emp = (JSON.parse(localStorage.getItem('knuh.user.v1') || '{}') || {}).employee_id || ''; } catch {}
    if (!emp) return;
    fetch('/api/enr/digits', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Employee-Id': emp },
      body: JSON.stringify({ samples: samples.slice(0, 40) }) }).catch(() => {});
  }
  async function verifyNumbers(rows, canvas, info) {
    const photo = canvas.photo; if (!photo) return;
    const todo = rows.filter(r => r.num);
    if (!todo.length && !rows.some(r => !r.obs)) return;
    setProgress('등록번호 한 번 더 확인 중…', 0.9);
    if (!digitWorker) digitWorker = await window.Tesseract.createWorker('eng', 1);
    await digitWorker.setParameters({ tessedit_pageseg_mode: '7', tessedit_char_whitelist: '0123456789' });
    const model = await loadDigitModel();
    for (const r of todo) {
      const reads = [];
      for (const [h, gm] of [[72, 1], [96, 1.6]]) {
        const t = (await digitWorker.recognize(stretch(numCrop(photo, r, h), gm))).data.text || '';
        const d = t.replace(/\D/g, ''); if (d) reads.push(d);
      }
      r.vecs = digitVecs(stretch(numCrop(photo, r, 48), 1), r.num.length);
      // 학습된 판별기가 있으면 네 번째 표 (충분히 배운 숫자이고 확신할 때만)
      if (model && r.vecs) {
        reads.push(r.vecs.map(v => { const c = classify(model, v); return c.p > 0.97 && (model.counts[c.d] || 0) >= 30 ? String(c.d) : '?'; }).join(''));
      }
      const res = vote(r.num, reads);
      r.num = res.v; r.unsure = res.unsure; r.read = res.v; r.dis = res.dis;
      r.crop = numCrop(photo, r, 44).toDataURL('image/jpeg', 0.8);
    }
    // 병실 칸을 못 읽은 줄은 병실 칸만 잘라 숫자로 다시 읽어 본다 (팀 칸 맞추기에 씀)
    const dw = (info.numXMed || 0) - info.roomX;
    if (dw > 20) {
      for (const r of rows) {
        if (r.obs) continue;
        const hh = info.rowH * 0.32;
        const cell = { numX: info.roomX - dw * 0.05, numX1: info.roomX + dw * 0.55, numY0: r.y - hh / 2, numY1: r.y + hh / 2 };
        const d = ((await digitWorker.recognize(stretch(numCrop(photo, cell, 72), 1))).data.text || '').replace(/\D/g, '');
        if (/^\d{4}$/.test(d)) r.obs = d;
      }
    }
  }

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
    _maskName: maskName, _digitVecs: (c, n) => digitVecs(c, n), _classify: (m, v) => classify(m, v),
    _parse: parse
  };
})();
