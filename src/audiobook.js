  // ── Hangoskönyv: MP3 (és más hangfájl) importálása és lejátszása ──────────
  // Egy kijelöléssel több fájl is jöhet: ezek a hangoskönyv fejezetei. A fájlok a böngésző tárhelyén maradnak,
  // sehová nem töltődnek fel. A lejátszó megjegyzi, hol tartasz, és zárolt képernyőről is vezérelhető.
  const AUDIO_RE = /\.(mp3|m4a|m4b|aac|ogg|oga|opus|wav|flac|weba)$/i;
  const MIME = { mp3: 'audio/mpeg', m4a: 'audio/mp4', m4b: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg',
    opus: 'audio/ogg', wav: 'audio/wav', flac: 'audio/flac', weba: 'audio/webm' };
  const isAudioFile = (f) => AUDIO_RE.test(f.name || '') || /^audio\//.test(f.type || '');
  const isEpubFile = (f) => /\.epub$/i.test(f.name || '') || f.type === 'application/epub+zip';
  const mimeOf = (f) => (f.type && /^audio\//.test(f.type) ? f.type : MIME[((f.name || '').split('.').pop() || '').toLowerCase()] || 'audio/mpeg');
  const ARATES = [0.75, 1, 1.25, 1.5, 1.75, 2];
  const SKIP_BACK = 15;
  const SKIP_FWD = 30;

  const fnv = (str) => {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(36);
  };
  function fmtClock(sec) {
    const t = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
  }
  const trackName = (n) => n.replace(/\.[^.]+$/, '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();

  // ── ID3-címkék: cím, előadó, album, sorszám és borítókép ──────────────
  function decodeId3(enc, b) {
    try {
      if (enc === 1) {
        const be = b[0] === 0xfe && b[1] === 0xff, le = b[0] === 0xff && b[1] === 0xfe;
        return new TextDecoder(be ? 'utf-16be' : 'utf-16le').decode(be || le ? b.subarray(2) : b);
      }
      if (enc === 2) return new TextDecoder('utf-16be').decode(b);
      if (enc === 3) return new TextDecoder('utf-8').decode(b);
      try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch (e) { /* nem UTF-8 */ }
      // „ISO-8859-1”-nek jelölt, de magyar ékezetes címkék gyakran Windows-1250-ben vannak (ő, ű)
      return new TextDecoder('windows-1250').decode(b);
    } catch (e) { return ''; }
  }
  const cleanTag = (s) => String(s || '').replace(/\u0000.*$/s, '').replace(/\s+/g, ' ').trim();
  const syncsafe = (b, o) => ((b[o] & 0x7f) << 21) | ((b[o + 1] & 0x7f) << 14) | ((b[o + 2] & 0x7f) << 7) | (b[o + 3] & 0x7f);
  const be32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  function unsync(b) {
    const out = new Uint8Array(b.length);
    let n = 0;
    for (let i = 0; i < b.length; i++) { out[n++] = b[i]; if (b[i] === 0xff && b[i + 1] === 0) i++; }
    return out.subarray(0, n);
  }
  // az első lezárt karakterlánc vége: egybájtos kódolásnál 0, kétbájtosnál 0 0 (párosan)
  function termEnd(b, from, enc) {
    if (enc === 1 || enc === 2) { for (let i = from; i + 1 < b.length; i += 2) if (b[i] === 0 && b[i + 1] === 0) return i; return b.length; }
    for (let i = from; i < b.length; i++) if (b[i] === 0) return i;
    return b.length;
  }

  // Vorbis-megjegyzések (OGG, Opus, FLAC): „KULCS=érték” sorok, kis-endian hosszakkal
  function vorbisComments(b, o, out) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const u8 = new TextDecoder('utf-8');
    try {
      let p = o;
      p += 4 + dv.getUint32(p, true); // gyártó
      const n = dv.getUint32(p, true);
      p += 4;
      for (let i = 0; i < n && p + 4 <= b.length; i++) {
        const len = dv.getUint32(p, true);
        p += 4;
        if (len > b.length - p) break;
        const kv = u8.decode(b.subarray(p, p + len));
        p += len;
        const e = kv.indexOf('=');
        if (e < 1) continue;
        const k = kv.slice(0, e).toUpperCase(), v = cleanTag(kv.slice(e + 1));
        if (k === 'TITLE' && !out.title) out.title = v;
        else if ((k === 'ARTIST' || k === 'ALBUMARTIST') && !out.artist) out.artist = v;
        else if (k === 'ALBUM' && !out.album) out.album = v;
        else if (k === 'TRACKNUMBER' && !out.track) out.track = parseInt(v, 10) || 0;
        else if (k === 'DISCNUMBER' && !out.disc) out.disc = parseInt(v, 10) || 0;
        else if (k === 'METADATA_BLOCK_PICTURE' && !out.cover) {
          try {
            const raw = Uint8Array.from(atob(kv.slice(e + 1)), (c) => c.charCodeAt(0));
            out.cover = flacPicture(raw);
          } catch (err) { /* hibás kép */ }
        }
      }
    } catch (e) { /* csonka blokk */ }
  }
  function flacPicture(b) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let p = 4;
    const ml = dv.getUint32(p); p += 4;
    const mime = new TextDecoder().decode(b.subarray(p, p + ml)); p += ml;
    const dl = dv.getUint32(p); p += 4 + dl + 16;
    const n = dv.getUint32(p); p += 4;
    const img = b.subarray(p, p + n);
    return img.length > 200 ? new Blob([img], { type: /^image\//.test(mime) ? mime : 'image/jpeg' }) : null;
  }
  // OGG: az első két csomag az azonosító és a megjegyzés fejléc (a második több oldalra is eloszolhat)
  function oggPackets(b, want) {
    const packets = [];
    let cur = [];
    let p = 0;
    while (p + 27 <= b.length && packets.length < want) {
      if (b[p] !== 0x4f || b[p + 1] !== 0x67 || b[p + 2] !== 0x67 || b[p + 3] !== 0x53) break;
      const ns = b[p + 26];
      let q = p + 27 + ns;
      for (let i = 0; i < ns; i++) {
        const len = b[p + 27 + i];
        cur.push(b.subarray(q, Math.min(q + len, b.length)));
        q += len;
        if (len < 255) {
          const tot = cur.reduce((n, c) => n + c.length, 0);
          const pk = new Uint8Array(tot);
          let o = 0;
          for (const c of cur) { pk.set(c, o); o += c.length; }
          packets.push(pk);
          cur = [];
          if (packets.length >= want) break;
        }
      }
      p = q;
    }
    if (cur.length && packets.length < want) {
      const tot = cur.reduce((n, c) => n + c.length, 0);
      const pk = new Uint8Array(tot);
      let o = 0;
      for (const c of cur) { pk.set(c, o); o += c.length; }
      packets.push(pk);
    }
    return packets;
  }
  // MP4/M4A/M4B: moov → udta → meta → ilst
  async function mp4Tags(file, out) {
    let pos = 0;
    for (let guard = 0; guard < 64 && pos + 8 <= file.size; guard++) {
      const h = new DataView(await file.slice(pos, pos + 16).arrayBuffer());
      let size = h.getUint32(0);
      const type = String.fromCharCode(h.getUint8(4), h.getUint8(5), h.getUint8(6), h.getUint8(7));
      let hdr = 8;
      if (size === 1) { size = Number(h.getBigUint64(8)); hdr = 16; } else if (size === 0) size = file.size - pos;
      if (size < hdr) return;
      if (type === 'moov') {
        if (size > 48 * 1048576) return;
        const buf = new Uint8Array(await file.slice(pos + hdr, pos + size).arrayBuffer());
        const find = (b, from, to, path) => {
          let p = from;
          while (p + 8 <= to) {
            const dv = new DataView(b.buffer, b.byteOffset + p, 8);
            const sz = dv.getUint32(0);
            const t = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]);
            if (sz < 8) return null;
            if (t === path[0]) {
              const inner = t === 'meta' ? p + 12 : p + 8; // a „meta” teljes doboz: +4 bájt verzió/jelzők
              return path.length === 1 ? { b, from: inner, to: p + sz } : find(b, inner, p + sz, path.slice(1));
            }
            p += sz;
          }
          return null;
        };
        const il = find(buf, 0, buf.length, ['udta', 'meta', 'ilst']) || find(buf, 0, buf.length, ['meta', 'ilst']);
        if (!il) return;
        const txt = new TextDecoder('utf-8');
        let p = il.from;
        while (p + 8 <= il.to) {
          const sz = new DataView(buf.buffer, buf.byteOffset + p, 4).getUint32(0);
          if (sz < 16) break;
          const key = String.fromCharCode(buf[p + 4], buf[p + 5], buf[p + 6], buf[p + 7]);
          // a „data” atom: 8 bájt fejléc + 1 verzió + 3 jelző + 4 nyelv + adat
          const d0 = p + 8;
          if (String.fromCharCode(buf[d0 + 4], buf[d0 + 5], buf[d0 + 6], buf[d0 + 7]) === 'data') {
            const dsz = new DataView(buf.buffer, buf.byteOffset + d0, 4).getUint32(0);
            const flag = buf[d0 + 11];
            const data = buf.subarray(d0 + 16, d0 + dsz);
            const t = () => cleanTag(txt.decode(data));
            if (key === '\u00a9nam' && !out.title) out.title = t();
            else if ((key === '\u00a9ART' || key === 'aART') && !out.artist) out.artist = t();
            else if (key === '\u00a9alb' && !out.album) out.album = t();
            else if (key === 'trkn' && data.length >= 4 && !out.track) out.track = (data[2] << 8) | data[3];
            else if (key === 'disk' && data.length >= 4 && !out.disc) out.disc = (data[2] << 8) | data[3];
            else if (key === 'covr' && !out.cover && data.length > 200) out.cover = new Blob([data], { type: flag === 14 ? 'image/png' : 'image/jpeg' });
          }
          p += sz;
        }
        return;
      }
      pos += size;
    }
  }

  async function readTags(file) {
    const out = { title: '', artist: '', album: '', track: 0, disc: 0, cover: null };
    try {
      const head = new Uint8Array(await file.slice(0, 10).arrayBuffer());
      const ascii = (a, n) => String.fromCharCode(...head.subarray(a, a + n));
      if (ascii(0, 4) === 'OggS') {
        const b = new Uint8Array(await file.slice(0, 1048576).arrayBuffer());
        const pk = oggPackets(b, 2);
        const c = pk[1];
        if (c && c[0] === 3 && String.fromCharCode(...c.subarray(1, 7)) === 'vorbis') vorbisComments(c, 7, out);
        else if (c && String.fromCharCode(...c.subarray(0, 8)) === 'OpusTags') vorbisComments(c, 8, out);
      } else if (ascii(0, 4) === 'fLaC') {
        const b = new Uint8Array(await file.slice(0, 4194304).arrayBuffer());
        let p = 4;
        while (p + 4 <= b.length) {
          const last = b[p] & 0x80, type = b[p] & 0x7f;
          const len = (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3];
          const body = b.subarray(p + 4, p + 4 + len);
          if (type === 4) vorbisComments(body, 0, out);
          else if (type === 6 && !out.cover && body.length > 40) { try { out.cover = flacPicture(body); } catch (e) { /* */ } }
          p += 4 + len;
          if (last) break;
        }
      } else if (ascii(4, 4) === 'ftyp') {
        await mp4Tags(file, out);
      } else if (head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33 && head[3] >= 3) { // „ID3”, 2.3 vagy 2.4
        const ver = head[3], flags = head[5];
        const size = Math.min(syncsafe(head, 6), 16 * 1048576);
        let buf = new Uint8Array(await file.slice(10, 10 + size).arrayBuffer());
        if (flags & 0x80) buf = unsync(buf);
        let o = 0;
        if (flags & 0x40) o = ver === 4 ? syncsafe(buf, 0) : be32(buf, 0) + 4; // bővített fejléc
        while (o + 10 <= buf.length) {
          const id = String.fromCharCode(buf[o], buf[o + 1], buf[o + 2], buf[o + 3]);
          if (!/^[A-Z0-9]{4}$/.test(id)) break;
          const fs = ver === 4 ? syncsafe(buf, o + 4) : be32(buf, o + 4);
          const body = buf.subarray(o + 10, o + 10 + fs);
          o += 10 + fs;
          if (fs <= 0 || body.length < fs) break;
          if (id[0] === 'T' && id !== 'TXXX') {
            const txt = cleanTag(decodeId3(body[0], body.subarray(1)));
            if (id === 'TIT2') out.title = txt;
            else if (id === 'TPE1' || (id === 'TPE2' && !out.artist)) out.artist = txt;
            else if (id === 'TALB') out.album = txt;
            else if (id === 'TRCK') out.track = parseInt(txt, 10) || 0;
            else if (id === 'TPOS') out.disc = parseInt(txt, 10) || 0;
          } else if (id === 'APIC' && !out.cover) {
            const enc = body[0];
            let e = 1;
            while (e < body.length && body[e] !== 0) e++;
            const mime = String.fromCharCode(...body.subarray(1, e)) || 'image/jpeg';
            const dEnd = termEnd(body, e + 2, enc);
            const img = body.subarray(dEnd + (enc === 1 || enc === 2 ? 2 : 1));
            if (img.length > 200) out.cover = new Blob([img], { type: /^image\//.test(mime) ? mime : 'image/jpeg' });
          }
        }
      }
      if (!out.title && file.size > 128) { // ID3v1 a fájl végén
        const t = new Uint8Array(await file.slice(file.size - 128).arrayBuffer());
        if (t[0] === 0x54 && t[1] === 0x41 && t[2] === 0x47) {
          const f = (a, b) => cleanTag(decodeId3(0, t.subarray(a, b)));
          out.title = f(3, 33); out.artist = out.artist || f(33, 63); out.album = out.album || f(63, 93);
        }
      }
    } catch (e) { /* címke nélkül is megy */ }
    return out;
  }

  // a fájl hossza másodpercben (0, ha a böngésző nem tudja megmondani)
  function probeDuration(file) {
    return new Promise((resolve) => {
      const a = new Audio();
      const u = URL.createObjectURL(new Blob([file], { type: mimeOf(file) }));
      let done = false;
      let t = 0;
      const end = (d) => {
        if (done) return;
        done = true;
        clearTimeout(t);
        a.onloadedmetadata = a.onerror = null;
        a.removeAttribute('src');
        try { a.load(); } catch (e) { /* */ }
        URL.revokeObjectURL(u);
        resolve(Number.isFinite(d) && d > 0 ? d : 0);
      };
      t = setTimeout(() => end(0), 15000);
      a.preload = 'metadata';
      a.onloadedmetadata = () => end(a.duration);
      a.onerror = () => end(0);
      a.src = u;
    });
  }

  const natural = (a, b) => a.localeCompare(b, 'hu', { numeric: true, sensitivity: 'base' });
  function commonTitle(names) {
    const clean = names.map(trackName);
    let p = clean[0] || '';
    for (const n of clean) { let i = 0; while (i < p.length && i < n.length && p[i].toLowerCase() === n[i].toLowerCase()) i++; p = p.slice(0, i); }
    p = p.replace(/[\s\-–_.,:;0-9]+$/, '').trim();
    return p.length >= 4 ? p : '';
  }

  // egy kijelölésből egy vagy több hangoskönyv: az albumcímke szerint, ennek híján egyetlen könyv
  function groupTracks(items) {
    const albums = [...new Set(items.map((x) => x.tags.album).filter(Boolean))];
    const groups = albums.length > 1
      ? albums.map((al) => items.filter((x) => x.tags.album === al)).concat([items.filter((x) => !x.tags.album)].filter((g) => g.length))
      : [items];
    return groups.map((g) => {
      const numbered = g.every((x) => x.tags.track > 0) && new Set(g.map((x) => `${x.tags.disc}|${x.tags.track}`)).size === g.length;
      g.sort(numbered
        ? (a, b) => (a.tags.disc - b.tags.disc) || (a.tags.track - b.tags.track)
        : (a, b) => natural(a.file.name, b.file.name));
      return g;
    });
  }

  async function coverThumb(items) {
    const c = items.find((x) => x.tags.cover);
    return c ? makeThumb(c.tags.cover) : null;
  }

  function describeGroup(g) {
    const first = g[0];
    const album = first.tags.album;
    const title = album
      || (g.length === 1 ? (first.tags.title || trackName(first.file.name)) : commonTitle(g.map((x) => x.file.name)))
      || `Hangoskönyv (${g.length} fájl)`;
    const author = g.map((x) => x.tags.artist).find(Boolean) || '';
    return { title, author };
  }

  // ── Lejátszó ──────────────────────────────────────────────────────────
  const AB = {
    rec: null,
    mem: null, // ha nem fért el a tárhelyen: a fájlok csak a memóriában vannak
    starts: [],
    total: 0,
    idx: 0,
    a: null,
    url: '',
    token: 0,
    switching: false,
    lastSave: 0,
    ready: false,

    el() {
      if (this.a) return this.a;
      const a = new Audio();
      a.preload = 'auto';
      a.setAttribute('playsinline', '');
      try { a.preservesPitch = true; a.mozPreservesPitch = true; a.webkitPreservesPitch = true; } catch (e) { /* */ }
      a.addEventListener('timeupdate', () => this.tick());
      a.addEventListener('play', () => { if (S.mode !== 'audio') return; S.playing = true; setPlayUi(); });
      a.addEventListener('pause', () => {
        if (S.mode !== 'audio' || this.switching) return;
        S.playing = false;
        this.savePos();
        setPlayUi();
      });
      a.addEventListener('ended', () => this.ended());
      a.addEventListener('durationchange', () => this.fixDuration());
      a.addEventListener('error', () => {
        if (S.mode !== 'audio' || this.switching || !a.src) return;
        S.playing = false;
        setPlayUi();
        toast('Ezt a hangfájlt nem tudom lejátszani. Lehet, hogy a böngésző nem ismeri a formátumát.', 'error', 8000);
      });
      this.a = a;
      if (window.__meseloStats) window.__meseloAudio = a; // csak a tesztekhez
      return a;
    },

    get tracks() { return this.rec ? this.rec.tracks : []; },
    pos() { return (this.starts[this.idx] || 0) + (this.a && Number.isFinite(this.a.currentTime) ? this.a.currentTime : 0); },
    trackEnd(i) { return (this.starts[i] || 0) + (this.tracks[i] ? this.tracks[i].dur : 0); },

    layout() {
      let t = 0;
      this.starts = this.tracks.map((tr) => { const s = t; t += tr.dur || 0; return s; });
      this.total = Math.max(1, t);
    },

    async open(rec, mem, opt) {
      const o = opt || {};
      stop(); // a szöveges felolvasás leáll
      this.close(true);
      S.mode = 'audio';
      this.rec = rec;
      this.mem = mem || null;
      this.layout();
      this.ready = true;
      document.body.classList.add('audio-mode');
      LS.set('meselo:last', rec.id);
      const p = LS.get('meselo:pos', {})[rec.id];
      let idx = p && Number.isInteger(p.track) && p.track < rec.tracks.length ? p.track : 0;
      let time = p && p.time > 0 ? p.time : 0;
      if (p && p.pct >= 0.995) { idx = 0; time = 0; } // végig hallgatott könyv: elölről
      this.renderChrome();
      await this.load(idx, time, false);
      if (o.autoplay) this.play();
    },

    close(silent) {
      if (!this.ready) return;
      this.token++;
      if (this.a) { try { this.a.pause(); } catch (e) { /* */ } }
      this.savePos();
      this.dropNext();
      this.ready = false;
      if (this.url) { URL.revokeObjectURL(this.url); this.url = ''; }
      if (this.a) { this.a.removeAttribute('src'); try { this.a.load(); } catch (e) { /* */ } this.a.volume = 1; }
      S.mode = 'text';
      S.playing = false;
      document.body.classList.remove('audio-mode');
      this.setIcons(false);
      renderRate();
      if (!silent) setPlayUi();
    },

    async blobFor(i) {
      if (this.mem && this.mem.get(i)) return this.mem.get(i);
      const rec = await DB.getTrack(`${this.rec.id}#${i}`);
      return rec || null;
    },
    typed(blob, i) {
      return blob.type && /^audio\//.test(blob.type) ? blob : new Blob([blob], { type: mimeOf({ name: this.tracks[i].name, type: '' }) });
    },
    // a következő fejezetet előre beolvassuk: így a váltás szünet nélkül, a hang ütemében (iPhone-on zárolt képernyőnél is) megtörténik
    async prefetchNext() {
      const i = this.idx + 1;
      if (!this.ready || i >= this.tracks.length || (this.nextUrl && this.nextUrl.i === i)) return;
      const my = this.token;
      const blob = await this.blobFor(i);
      if (!blob || my !== this.token || !this.ready || i !== this.idx + 1) return;
      if (this.nextUrl) URL.revokeObjectURL(this.nextUrl.url);
      this.nextUrl = { i, url: URL.createObjectURL(this.typed(blob, i)) };
    },
    dropNext() { if (this.nextUrl) { URL.revokeObjectURL(this.nextUrl.url); this.nextUrl = null; } },

    async load(idx, time, autoplay) {
      const my = ++this.token;
      this.idx = clamp(idx, 0, this.tracks.length - 1);
      this.switching = true;
      let url = '';
      if (this.nextUrl && this.nextUrl.i === this.idx) { url = this.nextUrl.url; this.nextUrl = null; } // előre beolvasott: itt még nincs várakozás
      else {
        const blob = await this.blobFor(this.idx);
        if (my !== this.token) return;
        if (!blob) {
          this.switching = false;
          toast('Ezt a fejezetet már nem találom a böngésző tárhelyén. Töltsd be újra a fájlt.', 'error', 8000);
          return;
        }
        url = URL.createObjectURL(this.typed(blob, this.idx));
      }
      const a = this.el();
      if (this.url) URL.revokeObjectURL(this.url);
      this.url = url;
      a.src = this.url;
      a.playbackRate = clamp(S.set.arate, 0.5, 3);
      a.volume = 1;
      if (time > 0) { try { a.currentTime = time; } catch (e) { /* metaadat után */ } }
      const want = time;
      if (want > 0) {
        a.addEventListener('loadedmetadata', () => { if (my === this.token && Math.abs(a.currentTime - want) > 1 && Number.isFinite(a.duration)) a.currentTime = Math.min(want, Math.max(0, a.duration - 0.3)); }, { once: true });
      }
      this.switching = false;
      this.updateUi(true);
      if (autoplay) this.play();
      this.prefetchNext();
    },

    play() {
      if (!this.ready) return;
      const a = this.el();
      if (!a.src) { this.load(this.idx, 0, true); return; }
      a.playbackRate = clamp(S.set.arate, 0.5, 3);
      if (S.sleep.mode === 'time' && S.sleep.until && Date.now() >= S.sleep.until) setSleep('off', 0, true);
      a.volume = 1;
      const pr = a.play();
      if (pr && pr.catch) pr.catch((e) => { if (!(e && e.name === 'AbortError')) { S.playing = false; setPlayUi(); } });
    },
    pause() { if (this.a) { try { this.a.pause(); } catch (e) { /* */ } } },
    toggle() { if (S.playing) this.pause(); else this.play(); },

    seekGlobal(t, resume) {
      const was = resume === undefined ? S.playing : resume;
      const g = clamp(t, 0, Math.max(0, this.total - 0.3));
      let k = this.starts.findIndex((s, i) => g < s + (this.tracks[i].dur || 0));
      if (k < 0) k = this.tracks.length - 1;
      const local = g - this.starts[k];
      if (k === this.idx && this.a && this.a.src) { this.a.currentTime = local; this.updateUi(); }
      else this.load(k, local, was);
    },
    seekFrac(f) { this.seekGlobal(clamp(f, 0, 1) * this.total); },
    skip(sec) { this.seekGlobal(this.pos() + sec); },
    go(i) { if (i >= 0 && i < this.tracks.length) this.load(i, 0, S.playing || true); },
    next() { if (this.idx + 1 < this.tracks.length) this.load(this.idx + 1, 0, S.playing); else this.seekGlobal(this.total, S.playing); },
    prev() {
      if (this.a && this.a.currentTime > 4) { this.a.currentTime = 0; this.updateUi(); return; }
      if (this.idx > 0) this.load(this.idx - 1, 0, S.playing); else if (this.a) this.a.currentTime = 0;
    },

    ended() {
      if (S.mode !== 'audio' || !this.ready) return;
      this.fixDuration(true);
      this.savePos();
      if (this.idx + 1 >= this.tracks.length) {
        S.playing = false;
        const all = LS.get('meselo:pos', {});
        all[this.rec.id] = { track: this.idx, time: this.tracks[this.idx].dur, pct: 1, t: Date.now() };
        LS.set('meselo:pos', all);
        setPlayUi();
        toast('A hangoskönyv végére értél.');
        return;
      }
      if (S.sleep.mode === 'chapter') {
        setSleep('off', 0, true);
        S.playing = false;
        this.load(this.idx + 1, 0, false);
        toast('A fejezet végén megálltam, ahogy kérted.');
        return;
      }
      this.load(this.idx + 1, 0, true);
    },

    // a böngésző pontosabb hosszt ismer, mint a becslés: javítjuk
    fixDuration(exact) {
      const a = this.a;
      if (!this.ready || !a || !Number.isFinite(a.duration) || a.duration <= 0) return;
      const tr = this.tracks[this.idx];
      if (!tr || Math.abs((tr.dur || 0) - a.duration) <= (exact ? 0.4 : 1.5)) return;
      // a címke nélküli VBR-fájloknál a hossz lejátszás közben többször is módosulhat: ritkán frissítünk
      if (!exact && Date.now() - (this.durAt || 0) < 3000) return;
      this.durAt = Date.now();
      tr.dur = a.duration;
      this.rec.dur = this.tracks.reduce((n, t) => n + (t.dur || 0), 0);
      this.layout();
      DB.put(this.rec);
      this.renderPanel();
    },

    tick() {
      if (S.mode !== 'audio' || !this.ready) return;
      // elalvási időzítő: az utolsó másodpercekben halkítunk
      if (S.sleep.mode === 'time' && S.playing) {
        const left = S.sleep.until - Date.now();
        if (left <= 0) {
          this.pause();
          if (this.a) this.a.volume = 1;
          setSleep('off', 0, true);
          toast('Az elalvási időzítő leállította a lejátszást.');
        } else if (this.a) this.a.volume = clamp(left / 8000, 0.05, 1);
      }
      this.updateUi();
      const t = Date.now();
      if (t - this.lastSave > 5000) this.savePos();
    },

    savePos() {
      if (!this.ready || !this.rec || !this.a || !this.a.src) return;
      this.lastSave = Date.now();
      const all = LS.get('meselo:pos', {});
      all[this.rec.id] = { track: this.idx, time: Number.isFinite(this.a.currentTime) ? this.a.currentTime : 0, pct: clamp(this.pos() / this.total, 0, 1), t: Date.now() };
      LS.set('meselo:pos', all);
    },

    // ── Felület ─────────────────────────────────────────────────────────
    setIcons(on) {
      const rew = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4.2V1.8L8.2 5.2 12 8.6V6.2a6.2 6.2 0 1 1-6.2 6.2"/><text x="12" y="17" text-anchor="middle" font-size="8.6" font-weight="700" fill="currentColor" stroke="none">15</text></svg>';
      const fwd = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4.2V1.8l3.8 3.4L12 8.6V6.2a6.2 6.2 0 1 0 6.2 6.2"/><text x="12" y="17" text-anchor="middle" font-size="8.6" font-weight="700" fill="currentColor" stroke="none">30</text></svg>';
      const prev = $('#prevBtn'), next = $('#nextBtn');
      if (on) {
        prev.innerHTML = rew; next.innerHTML = fwd;
        prev.setAttribute('aria-label', `${SKIP_BACK} másodperc vissza`); prev.title = `${SKIP_BACK} mp vissza (←)`;
        next.setAttribute('aria-label', `${SKIP_FWD} másodperc előre`); next.title = `${SKIP_FWD} mp előre (→)`;
      } else {
        prev.innerHTML = this.origPrev || prev.innerHTML; next.innerHTML = this.origNext || next.innerHTML;
        prev.setAttribute('aria-label', 'Előző mondat'); prev.title = 'Előző mondat (←)';
        next.setAttribute('aria-label', 'Következő mondat'); next.title = 'Következő mondat (→)';
      }
    },

    // a fejléc, a lejátszó és a felület átállítása hangoskönyv-módra
    renderChrome() {
      const prev = $('#prevBtn'), next = $('#nextBtn');
      if (!this.origPrev) { this.origPrev = prev.innerHTML; this.origNext = next.innerHTML; }
      this.setIcons(true);
      const r = this.rec;
      $('#nbTitle').textContent = r.title;
      $('#nbAuthor').textContent = r.author || 'Hangoskönyv';
      $('#sampleBadge').hidden = true;
      document.title = `${r.title} · Mesélő`;
      $('#runHead').textContent = '';
      const rb = document.createElement('b');
      rb.textContent = r.title;
      const rc = document.createElement('span');
      rc.textContent = r.tracks.length > 1 ? `${r.tracks.length} fejezet` : 'hangoskönyv';
      $('#runHead').append(rb, rc);
      $('#chapNav').hidden = true;
      $('#followBtn').hidden = true;
      $('#voiceChipText').textContent = 'MP3';
      renderRate();
      this.renderPanel();
      this.renderToc();
      renderSleep();
      setPlayUi();
    },

    renderPanel() {
      if (!this.ready) return;
      const r = this.rec;
      const art = $('#chapter');
      art.textContent = '';
      const card = document.createElement('div');
      card.className = 'ab-card';
      card.appendChild(coverEl(r.thumb, r.title));
      const info = document.createElement('div');
      info.className = 'ab-info';
      const t = document.createElement('h2');
      t.className = 'ab-title';
      t.textContent = r.title;
      const au = document.createElement('p');
      au.className = 'ab-author';
      au.textContent = [r.author, `teljes hossz: ${fmtDur(this.total, false)}`].filter(Boolean).join(' · ');
      const now = document.createElement('p');
      now.className = 'ab-now';
      now.id = 'abNow';
      info.append(t, au, now);
      card.appendChild(info);
      art.appendChild(card);
      if (r.tracks.length > 1) {
        const ol = document.createElement('ol');
        ol.className = 'ab-tracks';
        r.tracks.forEach((tr, i) => {
          const li = document.createElement('li');
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'ab-track';
          b.dataset.i = String(i);
          const n = document.createElement('span');
          n.className = 'ab-n';
          n.textContent = String(i + 1);
          const tt = document.createElement('span');
          tt.className = 'ab-tt';
          tt.textContent = tr.title;
          const d = document.createElement('span');
          d.className = 'ab-d';
          d.textContent = fmtClock(tr.dur);
          b.append(n, tt, d);
          b.addEventListener('click', () => { this.load(i, 0, true); });
          li.appendChild(b);
          ol.appendChild(li);
        });
        art.appendChild(ol);
      }
      this.updateUi(true);
    },

    renderToc() {
      const r = this.rec;
      const ol = $('#tocList');
      ol.textContent = '';
      $('#tocBook').textContent = r.title;
      $('#tocSub').textContent = [r.author, 'teljes hossz: ' + fmtDur(this.total, true)].filter(Boolean).join(' · ');
      r.tracks.forEach((tr, i) => {
        const li = document.createElement('li');
        li.className = 'lvl0';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'toc-item';
        const t = document.createElement('span');
        t.className = 'toc-title';
        t.textContent = tr.title;
        const d = document.createElement('span');
        d.className = 'toc-dur';
        d.textContent = fmtClock(tr.dur);
        btn.append(t, d);
        btn.addEventListener('click', () => { this.load(i, 0, true); closeDlg($('#tocDlg')); });
        li.appendChild(btn);
        ol.appendChild(li);
        tr.el = btn;
      });
      this.updateUi(true);
    },

    updateUi(force) {
      if (S.mode !== 'audio' || !this.ready) return;
      const now = Date.now();
      if (!force && now - (this.uiAt || 0) < 200) return;
      this.uiAt = now;
      const tr = this.tracks[this.idx];
      if (!tr) return;
      const pos = this.pos();
      const pct = clamp(pos / this.total, 0, 1);
      const pctTxt = `${Math.round(pct * 100)}%`;
      $('#seekFill').style.transform = `scaleX(${pct})`;
      const seek = $('#seek');
      seek.setAttribute('aria-valuenow', String(Math.round(pct * 100)));
      seek.setAttribute('aria-valuetext', `${pctTxt}, ${fmtClock(pos)}`);
      $('#pctLabel').textContent = pctTxt;
      $('#remainLabel').textContent = 'még ' + fmtDur((this.total - pos) / clamp(S.set.arate, 0.5, 3), true);
      $('#chapLabel').textContent = this.tracks.length > 1 ? `${this.idx + 1}. ${tr.title}` : tr.title;
      const nowEl = $('#abNow');
      if (nowEl) nowEl.textContent = `${fmtClock(this.a ? this.a.currentTime : 0)} / ${fmtClock(tr.dur)}`;
      if (this.curIdx !== this.idx || force) {
        this.curIdx = this.idx;
        $$('.ab-track').forEach((b) => b.classList.toggle('current', Number(b.dataset.i) === this.idx));
        this.tracks.forEach((t, i) => { if (t.el) { t.el.classList.toggle('current', i === this.idx); t.el.classList.toggle('read', i < this.idx); } });
        const cur = $('.ab-track.current');
        if (cur && force !== true) cur.scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
      }
      this.mediaSession();
    },

    mediaSession() {
      if (!('mediaSession' in navigator) || typeof MediaMetadata !== 'function' || !this.rec) return;
      const tr = this.tracks[this.idx];
      const key = `${this.rec.id}|${this.idx}`;
      try {
        if (key !== this.msKey) {
          this.msKey = key;
          const art = this.rec.thumb
            ? [{ src: this.rec.thumb, sizes: '160x160', type: 'image/jpeg' }]
            : [{ src: new URL('icons/icon-512.png', document.baseURI).href, sizes: '512x512', type: 'image/png' }];
          navigator.mediaSession.metadata = new MediaMetadata({ title: tr.title, artist: this.rec.author || 'Mesélő', album: this.rec.title, artwork: art });
        }
        navigator.mediaSession.playbackState = S.playing ? 'playing' : 'paused';
        const a = this.a;
        if (a && Number.isFinite(a.duration) && a.duration > 0 && navigator.mediaSession.setPositionState) {
          navigator.mediaSession.setPositionState({ duration: a.duration, playbackRate: a.playbackRate || 1, position: clamp(a.currentTime, 0, a.duration) });
        }
      } catch (e) { /* nem támogatott */ }
    },

    setRate(r) {
      S.set.arate = Math.round(clamp(r, 0.5, 3) * 100) / 100;
      saveSettings();
      if (this.a) this.a.playbackRate = S.set.arate;
      renderRate();
      this.updateUi(true);
    },
  };

  // ── Importálás ────────────────────────────────────────────────────────
  async function importAudio(files, opt) {
    const o = opt || {};
    toast(`Hangoskönyv előkészítése (${files.length} fájl)…`, 'busy', 120000);
    const items = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      toast(`Hangoskönyv előkészítése: ${i + 1} / ${files.length}`, 'busy', 120000);
      const [tags, dur] = await Promise.all([readTags(file), probeDuration(file)]);
      items.push({ file, tags, dur: dur || Math.max(1, file.size / 8000) }); // ha a böngésző nem mondja meg a hosszt: 64 kbit/s-os becslés, lejátszáskor kijavul
    }
    const groups = groupTracks(items);
    let opened = null;
    for (const g of groups) {
      const { title, author } = describeGroup(g);
      const id = 'a' + fnv(g.map((x) => `${x.file.name}|${x.file.size}|${x.file.lastModified || 0}`).join('\n'));
      const existing = await DB.get(id);
      if (existing && existing.kind === 'audio') { opened = opened || { rec: existing, mem: null }; continue; }
      // a fejezetcím a címkéből jön, ha az mind megvan és mind más; különben a (megtisztított) fájlnévből
      const tt = g.map((x) => x.tags.title);
      const useTags = g.length === 1 ? true : tt.every(Boolean) && new Set(tt).size === g.length;
      const rec = {
        id, kind: 'audio', title, author, name: g[0].file.name, size: g.reduce((n, x) => n + x.file.size, 0),
        dur: g.reduce((n, x) => n + x.dur, 0), thumb: await coverThumb(g), added: Date.now(), opened: Date.now(),
        tracks: g.map((x) => ({
          name: x.file.name, size: x.file.size, dur: x.dur,
          title: useTags ? (x.tags.title || trackName(x.file.name)) : trackName(x.file.name),
        })),
      };
      // a fájlok a böngésző tárhelyére kerülnek; ha nem férnek el, csak a memóriából szólnak
      let saved = true;
      for (let i = 0; i < g.length && saved; i++) {
        toast(`Mentés a könyvtárba: ${i + 1} / ${g.length}`, 'busy', 120000);
        saved = await DB.putTrack(`${id}#${i}`, new Blob([g[i].file], { type: mimeOf(g[i].file) }));
      }
      if (saved) saved = await DB.put(rec);
      if (!saved) {
        await DB.delTracks(id);
        toast('A hangoskönyv nem fér el a böngésző tárhelyén, ezért csak most hallgathatod meg; a könyvtárba nem kerül be.', 'error', 9000);
        opened = opened || { rec, mem: new Map(g.map((x, i) => [i, new Blob([x.file], { type: mimeOf(x.file) })])) };
        continue;
      }
      opened = opened || { rec, mem: null };
    }
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) { /* */ }
    trimLibrary(opened ? opened.rec.id : '');
    if (opened && o.open !== false) {
      await AB.open(opened.rec, opened.mem);
      closeDlg($('#libDlg'));
      toast(`Megnyitottam: ${opened.rec.title}`);
    }
    return opened;
  }
