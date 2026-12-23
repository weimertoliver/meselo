  // ── Beépített neurális hangok: Imre (Piper) és a Supertonic 3 hangjai; egy-egy Web Workerben futnak ──
  const ST_RE = /^neural:st(\d)$/;
  const isNeuralId = (v) => v === NEURAL_ID || ST_RE.test(v || '');
  // a Supertonic 3 tíz hangja: az első öt női, a második öt férfi (a hangmagasság alapján, lásd tests/st_engine_test.py)
  const ST_VOICES = ['Női 1', 'Női 2', 'Női 3', 'Női 4', 'Női 5', 'Férfi 1', 'Férfi 2', 'Férfi 3', 'Férfi 4', 'Férfi 5'];
  const stName = (v) => { const m = ST_RE.exec(v || ''); return m ? ST_VOICES[Number(m[1])] : ''; };

  // A kimondott mondatok egyetlen médiaelemen szólnak: így zárolt képernyővel is megy, és nem torzul.
  const Out = {
    audio: null,
    url: '',
    cur: 0,
    seq: 0,
    unlocked: false,
    el() {
      if (!this.audio) {
        this.audio = new Audio();
        this.audio.preload = 'auto';
        this.audio.setAttribute('playsinline', '');
      }
      return this.audio;
    },
    // a kattintáson belül egy rövid csenddel engedélyezzük a lejátszást (a későbbi mondatokhoz már nem kell kattintás)
    unlock() {
      if (this.unlocked || this.cur) return;
      const a = this.el();
      try {
        this.silent = this.silent || URL.createObjectURL(wavBlob(new Float32Array(2205), 22050, 0));
        a.src = this.silent;
        const p = a.play();
        if (p && p.then) p.then(() => { this.unlocked = true; }, () => {});
      } catch (e) { /* */ }
    },
    // egy mondat a mögé tett szünettel együtt egy WAV-fájlként szól
    play(item, trailMs, onend, onfail) {
      this.stopSource();
      const a = this.el();
      const id = ++this.seq;
      this.cur = id;
      this.url = URL.createObjectURL(wavBlob(item.pcm, item.sampleRate, trailMs));
      const done = (ok, err) => {
        if (this.cur !== id) return;
        this.cur = 0;
        this.release();
        if (ok) onend(); else if (onfail) onfail(err);
      };
      a.onended = () => done(true);
      a.onerror = () => done(false, a.error);
      a.src = this.url;
      try {
        const p = a.play();
        if (p && p.catch) p.catch((e) => { if (!(e && e.name === 'AbortError')) done(false, e); });
      } catch (e) { done(false, e); }
    },
    stopSource() {
      this.cur = 0;
      const a = this.audio;
      if (a) { a.onended = null; a.onerror = null; try { a.pause(); } catch (e) { /* */ } }
      this.release();
    },
    release() { if (this.url) { URL.revokeObjectURL(this.url); this.url = ''; } },
    pauseNow() { if (this.audio) { try { this.audio.pause(); } catch (e) { /* */ } } },
    resumeNow() {
      if (!this.audio) return;
      try { const p = this.audio.play(); if (p && p.catch) p.catch(() => {}); } catch (e) { /* */ }
    },
  };

  class Engine {
    constructor(id, label, manifest) {
      this.id = id; // 'imre' vagy 'st'
      this.label = label;
      this.manifest = manifest || null;
      this.worker = null;
      this.state = 'idle'; // idle | loading | ready | failed
      this.stage = 'download';
      this.loaded = 0;
      this.total = 0;
      this.error = null;
      this.readyPromise = null;
      this.nextId = 1;
      this.jobs = new Map();
      this.cache = new Map();
      // Supertonic: a zajtalanítás lépéseinek száma; az „automatikus” minőség a telefon sebességéhez igazítja
      this.steps = 3;
      this.rtf = 0;
      this.rtfN = 0;
    }
    get available() {
      return !!(this.manifest && typeof Worker === 'function' && typeof WebAssembly === 'object' && typeof Audio === 'function');
    }
    get totalMB() {
      return this.manifest ? Math.round(this.manifest.files.reduce((n, f) => n + f.size, 0) / 1048576) : 0;
    }
    voice() { const m = ST_RE.exec(S.set.voice || ''); return m ? Number(m[1]) : 0; }
    useSteps() {
      const q = S.set.stQuality;
      return q === 2 || q === 3 || q === 5 ? q : this.steps;
    }
    start() {
      if (this.state === 'ready') return Promise.resolve();
      if (this.state === 'failed') return Promise.reject(this.error);
      if (this.readyPromise) return this.readyPromise;
      this.state = 'loading';
      this.stage = 'download';
      renderEngine();
      this.readyPromise = new Promise((resolve, reject) => {
        const fail = (code, msg) => {
          if (this.state === 'failed') return;
          this.state = 'failed';
          this.error = { code, message: msg };
          this.readyPromise = null;
          try { if (this.worker) this.worker.terminate(); } catch (e) { /* */ }
          this.worker = null;
          for (const j of this.jobs.values()) j.reject({ code });
          this.jobs.clear();
          this.cache.clear();
          renderEngine();
          reject(this.error);
        };
        let w;
        try { w = new Worker(new URL('tts/' + (this.manifest.worker || 'worker.mjs'), document.baseURI), { type: 'module' }); }
        catch (e) { fail('engine', String(e && e.message)); return; }
        this.worker = w;
        w.onerror = (ev) => { try { ev.preventDefault(); } catch (e) { /* */ } fail('engine', ev && ev.message); };
        w.onmessageerror = () => fail('engine', 'messageerror');
        w.onmessage = (ev) => {
          const m = ev.data || {};
          if (this.worker !== w) return;
          if (m.type === 'progress') { this.loaded = m.loaded; this.total = m.total; renderEngine(); }
          else if (m.type === 'stage') { this.stage = m.stage; renderEngine(); }
          else if (m.type === 'ready') { this.state = 'ready'; renderEngine(); resolve(); }
          else if (m.type === 'fatal') fail(m.code || 'engine', m.message);
          else if (m.type === 'audio' || m.type === 'error') {
            const j = this.jobs.get(m.id);
            if (!j) return;
            this.jobs.delete(m.id);
            if (m.type === 'error') { j.reject({ code: 'synth', message: m.message }); return; }
            const sec = m.pcm.length / m.sampleRate;
            if (window.__meseloStats) window.__meseloStats.push({ ms: m.ms, sec, steps: m.steps });
            this.adapt(m, sec);
            j.resolve({ pcm: m.pcm, sampleRate: m.sampleRate, sec, ms: m.ms });
          }
        };
        w.postMessage({ type: 'init', manifest: this.manifest });
      });
      return this.readyPromise;
    }
    // automatikus minőség: ha a hang lassabban készül, mint ahogy szól, kevesebb lépést használunk
    adapt(m, sec) {
      if (this.id !== 'st' || sec < 0.8 || m.steps !== this.steps) return;
      const rtf = m.ms / 1000 / sec;
      this.rtf = this.rtfN ? this.rtf * 0.6 + rtf * 0.4 : rtf;
      this.rtfN++;
      if (S.set.stQuality !== 'auto' && S.set.stQuality) return;
      if (this.rtfN >= 2 && this.rtf > 0.85 && this.steps > 2) { this.steps--; this.rtfN = 0; }
      else if (this.rtfN >= 3 && this.rtf < 0.42 && this.steps < 5) { this.steps++; this.rtfN = 0; }
    }
    // a másik hangmotor kiválasztásakor felszabadítjuk a memóriát (a letöltött modell a tárolóban marad)
    dispose() {
      try { if (this.worker) this.worker.terminate(); } catch (e) { /* */ }
      this.worker = null;
      for (const j of this.jobs.values()) j.reject({ code: 'canceled' });
      this.jobs.clear();
      this.cache.clear();
      this.state = 'idle';
      this.readyPromise = null;
      this.error = null;
      this.loaded = 0;
      this.total = 0;
    }
    key(text) {
      return this.id === 'st'
        ? `st${this.voice()}|${S.set.rate}|${text}`
        : `${S.set.rate}|${S.set.room ? 1 : 0}|${text}`;
    }
    get(text) {
      const key = this.key(text);
      let p = this.cache.get(key);
      if (p) { this.cache.delete(key); this.cache.set(key, p); return p; }
      const rate = clamp(S.set.rate, 0.5, 2);
      p = new Promise((resolve, reject) => {
        const id = this.nextId++;
        this.jobs.set(id, { resolve, reject, key });
        const extra = this.id === 'st'
          ? { voice: this.voice(), speed: rate, steps: this.useSteps() }
          : { lengthScale: 1 / rate };
        this.worker.postMessage(Object.assign({ type: 'synth', id, text }, extra));
      }).then((item) => (this.id === 'imre' && S.set.room ? withRoom(item) : item));
      p.catch(() => { if (this.cache.get(key) === p) this.cache.delete(key); });
      this.cache.set(key, p);
      while (this.cache.size > 16) this.cache.delete(this.cache.keys().next().value);
      return p;
    }
    flush(keepTexts) {
      if (!this.worker) return;
      const keepKeys = new Set((keepTexts || []).map((t) => this.key(t)));
      const keepIds = [];
      for (const [id, j] of this.jobs) {
        if (keepKeys.has(j.key)) { keepIds.push(id); continue; }
        this.jobs.delete(id);
        if (this.cache.get(j.key)) this.cache.delete(j.key);
        j.reject({ code: 'canceled' });
      }
      this.worker.postMessage({ type: 'flush', keep: keepIds });
    }
    clearCache() { this.flush([]); this.cache.clear(); }
    async isCached() {
      if (!this.manifest || typeof caches === 'undefined') return false;
      try {
        const c = await caches.open(this.manifest.cache);
        const last = this.manifest.files[this.manifest.files.length - 1];
        return !!(await c.match(new URL('tts/' + last.path, document.baseURI).href));
      } catch (e) { return false; }
    }
  }

  const ENGINES = {
    imre: new Engine('imre', 'Imre', window.MESELO_TTS || null),
    st: new Engine('st', 'Supertonic', window.MESELO_ST || null),
  };
  const engineFor = (v) => (ST_RE.test(v || '') ? ENGINES.st : ENGINES.imre);
  let Neural = engineFor(S.set.voice); // az éppen kiválasztott hangmotor
  function selectEngine() {
    const e = engineFor(S.set.voice);
    if (e === Neural) return;
    Neural.dispose();
    Neural = e;
  }
  const useNeural = () => isNeuralId(S.set.voice) && Neural.available && Neural.state !== 'failed';
  const canPlay = () => useNeural() || canSpeak;
