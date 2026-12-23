/*! Mesélő · új beépített hang (Supertonic 3) a böngészőben
 *  Négy ONNX-modell (időtartam, szövegkódoló, zajtalanító, hangkódoló) · ONNX Runtime Web (WASM, egy szál)
 *  A hang a Supertone Inc. munkája (OpenRAIL-M licenc), a feldolgozás a hivatalos mintakód alapján készült.
 */
import * as ort from './ort.wasm.min.mjs';

const BASE = new URL('./', import.meta.url).href;
const TARGET_RMS = 0.12; // kb. −18 dBFS, ugyanaz, mint Imrénél
const LANG = 'hu';
const MAX_CHUNK = 260; // ennél hosszabb mondatot részekre bontunk

let cfg = null;
let indexer = null; // Int32Array: Unicode-kódpont → azonosító (−1: ismeretlen)
let voices = null; // { n, ttl: Float32Array, dp: Float32Array }
const sess = {};
let initPromise = null;
let ready = false;
const queue = [];
let running = false;

const post = (msg, transfer) => self.postMessage(msg, transfer || []);

// ── Letöltés (Cache API-val, ha elérhető) ───────────────────────────────
async function openCache(name) {
  try { return await caches.open(name); } catch (e) { return null; }
}

async function fetchBytes(url, cache, onBytes) {
  if (cache) {
    try {
      const hit = await cache.match(url);
      if (hit) {
        const buf = await hit.arrayBuffer();
        onBytes(buf.byteLength);
        return buf;
      }
    } catch (e) { /* nincs gyorsítótár: letöltjük */ }
  }
  let res;
  try { res = await fetch(url, { credentials: 'same-origin' }); }
  catch (e) { throw Object.assign(new Error('network'), { code: 'net' }); }
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}: ${url}`), { code: 'net' });
  let buf;
  if (res.body && res.body.getReader) {
    const reader = res.body.getReader();
    const chunks = [];
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      got += value.byteLength;
      onBytes(value.byteLength);
    }
    const all = new Uint8Array(got);
    let o = 0;
    for (const c of chunks) { all.set(c, o); o += c.byteLength; }
    buf = all.buffer;
  } else {
    buf = await res.arrayBuffer();
    onBytes(buf.byteLength);
  }
  if (cache) {
    try { await cache.put(url, new Response(buf.slice(0))); } catch (e) { /* tele a tárhely: nem gond */ }
  }
  return buf;
}

// ── Indítás ─────────────────────────────────────────────────────────────
async function init(manifest) {
  const cache = await openCache(manifest.cache);
  const total = manifest.files.reduce((n, f) => n + f.size, 0);
  let loaded = 0;
  let lastPost = 0;
  const onBytes = (n) => {
    loaded += n;
    const t = Date.now();
    if (t - lastPost > 120 || loaded >= total) {
      lastPost = t;
      post({ type: 'progress', loaded: Math.min(loaded, total), total });
    }
  };
  post({ type: 'progress', loaded: 0, total });

  const url = (p) => new URL(p, BASE).href;
  cfg = await (await fetch(url(manifest.config))).json();

  const single = {};
  for (const f of manifest.files.filter((x) => typeof x.part !== 'number')) single[f.name] = await fetchBytes(url(f.path), cache, onBytes);

  // az ONNX-modellek darabokban vannak: névenként összefűzzük, és azonnal létrehozzuk a munkamenetet,
  // hogy egyszerre ne kelljen az összes modellt a memóriában tartani
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.wasm.wasmPaths = BASE;
  ort.env.wasm.wasmBinary = single.ortWasm;
  const names = ['dp', 'enc', 'vec', 'voc'];
  const raw = {};
  for (const name of names) {
    const parts = manifest.files.filter((x) => x.name === name && typeof x.part === 'number').sort((a, b) => a.part - b.part);
    const bytes = new Uint8Array(parts.reduce((n, f) => n + f.size, 0));
    let off = 0;
    for (const f of parts) {
      const b = new Uint8Array(await fetchBytes(url(f.path), cache, onBytes));
      bytes.set(b, off);
      off += b.byteLength;
    }
    if (off !== bytes.byteLength) throw Object.assign(new Error('model size mismatch'), { code: 'net' });
    raw[name] = bytes;
  }

  // a hangstílusok: fejléc (6 db int64), majd a szövegstílus [n, 50, 256] és az időtartamstílus [n, 8, 16]
  const vb = new DataView(single.voices);
  const dims = [];
  for (let i = 0; i < 6; i++) dims.push(Number(vb.getBigInt64(i * 8, true)));
  const [n, a1, a2, , b1, b2] = dims;
  voices = {
    n, ttlShape: [a1, a2], dpShape: [b1, b2],
    ttl: new Float32Array(single.voices.slice(48, 48 + n * a1 * a2 * 4)),
    dp: new Float32Array(single.voices.slice(48 + n * a1 * a2 * 4, 48 + n * a1 * a2 * 4 + n * b1 * b2 * 4)),
  };
  indexer = new Int32Array(single.indexer);

  post({ type: 'stage', stage: 'compile' });
  for (const name of names) {
    sess[name] = await ort.InferenceSession.create(raw[name], { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    raw[name] = null;
  }
  // bemelegítés: az első valódi mondat így már gyorsan szól
  await synth('Szia, ez egy próba.', 0, 1, 2);
  ready = true;
  post({ type: 'ready', sampleRate: cfg.sampleRate, voices: voices.n });
  pump();
  prune(manifest, cache);
}

// a sikeres indulás után a régi darabok és tárolók törlése (helyet szabadít fel a telefonon)
async function prune(manifest, cache) {
  try {
    const keep = new Set(manifest.files.map((f) => new URL(f.path, BASE).href));
    if (cache) for (const req of await cache.keys()) if (!keep.has(req.url)) await cache.delete(req);
    for (const name of await caches.keys()) if (name.startsWith('meselo-st-') && name !== manifest.cache) await caches.delete(name);
  } catch (e) { /* nem baj, legfeljebb foglalja a helyet */ }
}

// ── Szöveg → azonosítók ─────────────────────────────────────────────────
const QUOTES = { '„': '"', '”': '"', '“': '"', '‟': '"', '«': '"', '»': '"', '‚': "'", '’': "'", '‘': "'", '‛': "'", '´': "'", '`': "'" };

function clean(text) {
  let t = text.replace(/[„”“‟«»‚’‘‛´`]/g, (c) => QUOTES[c]);
  t = t.normalize('NFKD');
  t = t.replace(/[\u2010-\u2015\u2212]/g, '-').replace(/[_[\]|/#\\]/g, ' ').replace(/[→←♥☆♡©]/g, '');
  t = t.replace(/ ([,.!?;:])/g, '$1').replace(/\s+/g, ' ').trim();
  while (t.includes('""')) t = t.replace('""', '"');
  if (t && !/[.!?;:,'")\]}…]$/.test(t)) t += '.';
  return t;
}

function toIds(text) {
  const wrapped = `<${LANG}>${text}</${LANG}>`;
  const ids = [];
  for (const ch of wrapped) {
    const cp = ch.codePointAt(0);
    const id = cp < indexer.length ? indexer[cp] : -1;
    if (id >= 0) ids.push(id);
  }
  return ids;
}

// hosszú mondat: írásjelnél, végső esetben szóhatáron bontjuk
function chunks(text) {
  if (text.length <= MAX_CHUNK) return [text];
  const out = [];
  let cur = '';
  const push = () => { if (cur.trim()) out.push(cur.trim()); cur = ''; };
  const parts = text.split(/(?<=[.!?;:])\s+|(?<=,)\s+/);
  for (const p of parts) {
    if (cur && cur.length + p.length + 1 > MAX_CHUNK) push();
    if (p.length > MAX_CHUNK) {
      push();
      let line = '';
      for (const w of p.split(' ')) {
        if (line && line.length + w.length + 1 > MAX_CHUNK) { out.push(line); line = w; } else line = line ? `${line} ${w}` : w;
      }
      cur = line;
    } else cur = cur ? `${cur} ${p}` : p;
  }
  push();
  return out;
}

// ── Felolvasás ──────────────────────────────────────────────────────────
function gauss(n) {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 2) {
    const u1 = Math.max(1e-4, Math.random());
    const u2 = Math.random();
    const r = Math.sqrt(-2 * Math.log(u1));
    out[i] = r * Math.cos(2 * Math.PI * u2);
    if (i + 1 < n) out[i + 1] = r * Math.sin(2 * Math.PI * u2);
  }
  return out;
}

async function infer(ids, voice, speed, steps) {
  const L = ids.length;
  const textIds = new ort.Tensor('int64', BigInt64Array.from(ids, (x) => BigInt(x)), [1, L]);
  const textMask = new ort.Tensor('float32', new Float32Array(L).fill(1), [1, 1, L]);
  const [a1, a2] = voices.ttlShape;
  const [b1, b2] = voices.dpShape;
  const styleTtl = new ort.Tensor('float32', voices.ttl.slice(voice * a1 * a2, (voice + 1) * a1 * a2), [1, a1, a2]);
  const styleDp = new ort.Tensor('float32', voices.dp.slice(voice * b1 * b2, (voice + 1) * b1 * b2), [1, b1, b2]);

  const dp = await sess.dp.run({ text_ids: textIds, style_dp: styleDp, text_mask: textMask });
  const dur = Number(dp.duration.data[0]) / speed;
  const enc = await sess.enc.run({ text_ids: textIds, style_ttl: styleTtl, text_mask: textMask });

  const chunk = cfg.baseChunkSize * cfg.chunkCompress;
  const dim = cfg.latentDim * cfg.chunkCompress;
  const latLen = Math.max(1, Math.floor((Math.floor(dur * cfg.sampleRate) + chunk - 1) / chunk));
  let xt = gauss(dim * latLen);
  const latMask = new ort.Tensor('float32', new Float32Array(latLen).fill(1), [1, 1, latLen]);
  const total = new ort.Tensor('float32', Float32Array.of(steps), [1]);
  for (let s = 0; s < steps; s++) {
    const out = await sess.vec.run({
      noisy_latent: new ort.Tensor('float32', xt, [1, dim, latLen]),
      text_emb: enc.text_emb,
      style_ttl: styleTtl,
      latent_mask: latMask,
      text_mask: textMask,
      current_step: new ort.Tensor('float32', Float32Array.of(s), [1]),
      total_step: total,
    });
    xt = out.denoised_latent.data;
  }
  const voc = await sess.voc.run({ latent: new ort.Tensor('float32', xt, [1, dim, latLen]) });
  const wav = Float32Array.from(voc.wav_tts.data);
  // a modell az időtartamnál valamivel hosszabb hangot is ad: a végét az előrejelzett hosszra vágjuk
  const want = Math.min(wav.length, Math.max(1, Math.round(dur * cfg.sampleRate)));
  return { wav: wav.subarray(0, want), dur };
}

// a mondat eleji és végi csendet levágjuk (a szüneteket az app tartja), és egyforma hangerőre igazítunk
function finish(a, sr) {
  let s = 0, e = a.length;
  const thr = 0.006;
  while (s < e && Math.abs(a[s]) < thr) s++;
  while (e > s && Math.abs(a[e - 1]) < thr) e--;
  const pad = Math.round(sr * 0.04);
  s = Math.max(0, s - pad);
  e = Math.min(a.length, e + pad);
  const o = Float32Array.from(a.subarray(s, e));
  let peak = 0, sum = 0, cnt = 0;
  for (let i = 0; i < o.length; i++) {
    const v = Math.abs(o[i]);
    if (v > peak) peak = v;
    if (v > 0.02) { sum += o[i] * o[i]; cnt++; }
  }
  const rms = cnt ? Math.sqrt(sum / cnt) : 0;
  let g = rms > 1e-4 ? TARGET_RMS / rms : 0;
  if (peak * g > 0.95) g = 0.95 / peak;
  for (let i = 0; i < o.length; i++) o[i] *= g;
  const fade = Math.min(Math.round(sr * 0.008), o.length >> 1);
  for (let i = 0; i < fade; i++) { const f = i / fade; o[i] *= f; o[o.length - 1 - i] *= f; }
  return o;
}

async function synth(text, voice, speed, steps) {
  const sr = cfg.sampleRate;
  const v = Math.max(0, Math.min(voices.n - 1, voice | 0));
  const parts = [];
  let pred = 0; // az időtartam-előrejelzés összege (másodperc): a hang hosszának zajmentes mértéke
  for (const piece of chunks(clean(text))) {
    if (!/[\p{L}\p{N}]/u.test(piece)) continue; // nincs benne kimondható betű vagy szám
    const r = await infer(toIds(piece), v, speed, steps);
    pred += r.dur;
    parts.push(finish(r.wav, sr));
  }
  const gap = Math.round(sr * 0.22 / speed);
  const len = parts.reduce((n, p) => n + p.length, 0) + gap * Math.max(0, parts.length - 1);
  const pcm = new Float32Array(Math.max(1, len));
  let o = 0;
  parts.forEach((p, i) => { if (i) o += gap; pcm.set(p, o); o += p.length; });
  return { pcm, sampleRate: sr, pred };
}

async function pump() {
  if (running) return;
  running = true;
  while (queue.length) {
    const job = queue.shift();
    try {
      const t0 = performance.now();
      const r = await synth(job.text, job.voice, job.speed, job.steps);
      post({ type: 'audio', id: job.id, pcm: r.pcm, sampleRate: r.sampleRate, ms: performance.now() - t0, steps: job.steps, pred: r.pred }, [r.pcm.buffer]);
    } catch (e) {
      post({ type: 'error', id: job.id, message: String((e && e.message) || e) });
    }
  }
  running = false;
}

self.onmessage = (ev) => {
  const m = ev.data || {};
  if (m.type === 'init') {
    if (!initPromise) {
      initPromise = init(m.manifest).catch((e) => {
        initPromise = null;
        post({ type: 'fatal', code: (e && e.code) || 'engine', message: String((e && e.message) || e) });
      });
    }
  } else if (m.type === 'synth') {
    queue.push(m);
    if (ready) pump();
  } else if (m.type === 'flush') {
    const keep = new Set(m.keep || []);
    for (let i = queue.length - 1; i >= 0; i--) if (!keep.has(queue[i].id)) queue.splice(i, 1);
  }
};
