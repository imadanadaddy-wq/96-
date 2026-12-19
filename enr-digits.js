// 보이스ENR 숫자 판별기 — 사용자가 고친/확인한 숫자 "한 글자" 이미지(16x24 흑백)만 잠깐 모아
// 하루 한 번 학습하고, 학습이 끝나면 모은 이미지는 지운다. 남는 건 가중치 파일(model.json) 하나.
// 신청 DB와는 별개 폴더(DATABASE_PATH 옆 enr-digits/)에 저장한다.
const fs = require('fs');
const path = require('path');

const W = 16, H = 24, D = W * H;          // 입력 크기
const MAX_SAMPLES = 3000;                   // 볼륨 보호: 최대 약 3,000개(약 2MB)
const MAX_AGE_DAYS = 30;                    // 학습 못 하고 남은 것도 30일 지나면 삭제
const MIN_TRAIN = 40;                       // 이만큼 모이면 학습
const TRAIN_HOUR_KST = 4;                   // 새벽 4시

function create(dbPath) {
  const dir = path.join(path.dirname(dbPath), 'enr-digits');
  const SAMPLES = path.join(dir, 'samples.jsonl');
  const MODEL = path.join(dir, 'model.json');
  const META = path.join(dir, 'meta.json');
  fs.mkdirSync(dir, { recursive: true });

  const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
  const writeJson = (f, v) => { fs.writeFileSync(f + '.tmp', JSON.stringify(v)); fs.renameSync(f + '.tmp', f); };

  function loadSamples() {
    let lines = [];
    try { lines = fs.readFileSync(SAMPLES, 'utf8').split('\n').filter(Boolean); } catch { return []; }
    const cut = Date.now() - MAX_AGE_DAYS * 864e5;
    return lines.map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(s => s && s.t > cut);
  }
  function saveSamples(list) {
    if (!list.length) { try { fs.unlinkSync(SAMPLES); } catch {} return; }
    fs.writeFileSync(SAMPLES + '.tmp', list.map(s => JSON.stringify(s)).join('\n') + '\n');
    fs.renameSync(SAMPLES + '.tmp', SAMPLES);
  }

  // 받은 샘플 검사: 숫자 라벨 + 16x24 흑백(base64) 만 허용
  function addSamples(arr) {
    if (!Array.isArray(arr)) return 0;
    const ok = [];
    for (const s of arr.slice(0, 40)) {
      if (!s || !/^\d$/.test(String(s.y)) || typeof s.p !== 'string') continue;
      const buf = Buffer.from(s.p, 'base64');
      if (buf.length !== D) continue;
      ok.push({ y: Number(s.y), r: /^\d$/.test(String(s.r)) ? Number(s.r) : -1, p: s.p, t: Date.now() });
    }
    if (!ok.length) return 0;
    fs.appendFileSync(SAMPLES, ok.map(s => JSON.stringify(s)).join('\n') + '\n');
    let all = loadSamples();
    if (all.length > MAX_SAMPLES) saveSamples(all.slice(all.length - MAX_SAMPLES));
    return ok.length;
  }

  // ---------- 학습: 소프트맥스 회귀 (가중치 10 x 385) ----------
  const toX = p => { const b = Buffer.from(p, 'base64'); const x = new Float32Array(D + 1); for (let i = 0; i < D; i++) x[i] = b[i] / 255; x[D] = 1; return x; };
  function predict(Wt, x) {
    const z = new Float64Array(10);
    for (let k = 0; k < 10; k++) { let s = 0; const w = Wt[k]; for (let i = 0; i <= D; i++) s += w[i] * x[i]; z[k] = s; }
    const m = Math.max(...z); let sum = 0;
    for (let k = 0; k < 10; k++) { z[k] = Math.exp(z[k] - m); sum += z[k]; }
    for (let k = 0; k < 10; k++) z[k] /= sum;
    return z;
  }
  const argmax = a => a.indexOf(Math.max(...a));
  function acc(Wt, data) { return data.length ? data.filter(d => argmax(predict(Wt, d.x)) === d.y).length / data.length : 0; }

  function train() {
    const samples = loadSamples();
    const meta = readJson(META, {});
    if (samples.length < MIN_TRAIN) return { trained: false, reason: 'not-enough', n: samples.length };
    const old = readJson(MODEL, null);
    const data = samples.map(s => ({ x: toX(s.p), y: s.y }));
    // 섞어서 20%는 검증용
    for (let i = data.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [data[i], data[j]] = [data[j], data[i]]; }
    const nv = Math.max(8, Math.floor(data.length * 0.2));
    const val = data.slice(0, nv), tr = data.slice(nv);
    // 이전 가중치에서 이어서 학습 (지운 데이터로 배운 것도 남도록)
    const Wt = old ? old.w.map(r => Float64Array.from(r)) : Array.from({ length: 10 }, () => new Float64Array(D + 1));
    const counts = old ? old.counts.slice() : new Array(10).fill(0);
    const lr = 0.05, l2 = 1e-4;
    for (let ep = 0; ep < 40; ep++) {
      for (const d of tr) {
        const p = predict(Wt, d.x);
        for (let k = 0; k < 10; k++) {
          const g = p[k] - (k === d.y ? 1 : 0), w = Wt[k];
          for (let i = 0; i <= D; i++) w[i] -= lr * (g * d.x[i] + l2 * w[i]);
        }
      }
    }
    const newAcc = acc(Wt, val), oldAcc = old ? acc(old.w, val) : 0;
    const adopt = newAcc >= oldAcc;
    if (adopt) {
      data.forEach(d => counts[d.y]++);
      writeJson(MODEL, { v: (old ? old.v : 0) + 1, at: new Date().toISOString(), counts, acc: newAcc,
        w: Wt.map(r => Array.from(r, v => Math.round(v * 1e4) / 1e4)) });
    }
    saveSamples([]);   // 학습이 끝나면 모은 숫자 이미지는 지운다
    writeJson(META, { ...meta, lastRun: new Date().toISOString(), lastN: samples.length, adopted: adopt, newAcc, oldAcc });
    return { trained: true, adopted: adopt, n: samples.length, newAcc, oldAcc };
  }

  function tick() {
    const kst = new Date(Date.now() + 9 * 3600e3);
    const today = kst.toISOString().slice(0, 10);
    const meta = readJson(META, {});
    if (kst.getUTCHours() !== TRAIN_HOUR_KST || meta.lastDay === today) return;
    writeJson(META, { ...meta, lastDay: today });
    try { const r = train(); console.log('[enr-digits]', JSON.stringify(r)); }
    catch (e) { console.error('[enr-digits] train failed', e.message); }
  }

  function register(app, requireUser, requireAdmin) {
    app.post('/api/enr/digits', (req, res) => {
      const user = requireUser(req, res); if (!user) return;
      try { res.json({ ok: true, saved: addSamples(req.body && req.body.samples) }); }
      catch (e) { res.status(500).json({ error: '저장 실패' }); }
    });
    app.get('/api/enr/digit-model', (req, res) => {
      const m = readJson(MODEL, null);
      if (!m) return res.status(204).end();
      res.set('Cache-Control', 'public, max-age=3600').json(m);
    });
    app.get('/api/admin/enr-digits', (req, res) => {
      const user = requireAdmin(req, res); if (!user) return;
      const m = readJson(MODEL, null);
      res.json({ pending: loadSamples().length, meta: readJson(META, {}), model: m ? { v: m.v, at: m.at, acc: m.acc, counts: m.counts } : null });
    });
    setInterval(tick, 10 * 60 * 1000).unref();
  }

  return { register, addSamples, train, loadSamples, dir };
}

module.exports = { create, W, H };
