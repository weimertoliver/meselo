  // ── Könyvjelzők és keresés a könyvben (a Tartalom ablak lapjai) ──────────
  const MARKS_KEY = 'meselo:marks';
  const Marks = {
    all() { return LS.get(MARKS_KEY, {}); },
    list(id) { return this.all()[id] || []; },
    set(id, arr) {
      const all = this.all();
      if (arr.length) all[id] = arr; else delete all[id];
      LS.set(MARKS_KEY, all);
    },
    del(id) { this.set(id, []); },
  };
  const bookId = () => (S.mode === 'audio' ? (AB.rec && AB.rec.id) : (S.book && S.book.id)) || '';
  const oneLine = (t, n) => {
    const s = String(t || '').replace(/\s+/g, ' ').trim();
    return s.length > n ? s.slice(0, n - 1).replace(/\s+\S*$/, '') + '…' : s;
  };

  // egy mondat helye a fejezeten belül: a blokk sorszáma és a betűeltolás (a mondatbontás változásaitól független)
  function segPoint(k) {
    const sg = S.segs[k];
    if (!sg || sg.kind === 'sep') return null;
    return { ch: S.ch, b: sg.b, o: sg.cum - S.book.chapters[S.ch].blockCum[sg.b] };
  }
  function segIndexAt(p) {
    const chap = S.book.chapters[S.ch];
    let k = S.segs.findIndex((s) => s.b === p.b && s.kind !== 'sep' && s.cum - chap.blockCum[s.b] + s.text.length > p.o);
    if (k < 0) k = S.segs.findIndex((s) => s.b >= p.b && s.kind !== 'sep');
    return k < 0 ? 0 : k;
  }
  function goToPoint(p) {
    const was = S.playing;
    stop();
    if (p.ch !== S.ch) openChapter(p.ch, 0, { top: true });
    jumpTo(segIndexAt(p), was);
  }

  const TABS = ['toc', 'marks', 'search'];
  function showTab(name) {
    const audio = S.mode === 'audio';
    if (audio && name === 'search') name = 'toc';
    TABS.forEach((t) => {
      const on = t === name;
      $(`#tab-${t}`).hidden = !on;
      const b = $(`#tocTabs [data-tab="${t}"]`);
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    });
    $('#tocTabs [data-tab="search"]').hidden = audio;
    $('#tocTabs').classList.toggle('two', audio);
    $('#tocHead').textContent = name === 'toc' ? (audio ? 'Fejezetek' : 'Tartalom') : name === 'marks' ? 'Könyvjelzők' : 'Keresés';
    renderMarks();
    if (name === 'search') setTimeout(() => { try { $('#searchInput').focus(); } catch (e) { /* */ } }, 60);
  }
  function openToc(tab) {
    openDlg('#tocDlg');
    showTab(tab || 'toc');
    if ((tab || 'toc') === 'toc') {
      const cur = S.mode === 'audio' ? AB.tracks[AB.idx] : S.book.toc.find((t) => t.el && t.el.classList.contains('current'));
      if (cur && cur.el) cur.el.scrollIntoView({ block: 'center' });
    }
  }

  // ── Könyvjelzők ───────────────────────────────────────────────────────
  function addMark() {
    const id = bookId();
    if (!id) return;
    const list = Marks.list(id);
    let m;
    if (S.mode === 'audio') {
      const tr = AB.tracks[AB.idx];
      const time = AB.a && Number.isFinite(AB.a.currentTime) ? AB.a.currentTime : 0;
      if (list.some((x) => x.track === AB.idx && Math.abs(x.time - time) < 5)) { toast('Ezen a helyen már van könyvjelző.'); return; }
      m = { id: Date.now().toString(36), t: Date.now(), track: AB.idx, time: Math.floor(time), label: tr.title, pct: AB.pos() / AB.total };
    } else {
      const p = segPoint(S.seg);
      if (!p) { toast('Ide nem tudok könyvjelzőt tenni, lépj egy mondatra.'); return; }
      if (list.some((x) => x.ch === p.ch && x.b === p.b && Math.abs(x.o - p.o) < 2)) { toast('Ezen a helyen már van könyvjelző.'); return; }
      m = { id: Date.now().toString(36), t: Date.now(), ...p, label: oneLine(S.segs[S.seg].text, 90), pct: curPos() / S.book.total };
    }
    list.push(m);
    list.sort((a, b) => a.pct - b.pct);
    Marks.set(id, list);
    renderMarks();
    toast('Könyvjelző elmentve.');
  }
  function goToMark(m) {
    if (S.mode === 'audio') { AB.load(m.track, m.time, S.playing); return; }
    goToPoint(m);
  }
  function renderMarks() {
    const id = bookId();
    const list = id ? Marks.list(id) : [];
    const ul = $('#markList');
    ul.textContent = '';
    $('#marksEmpty').hidden = list.length > 0;
    $('#marksCount').textContent = list.length ? `(${list.length})` : '';
    list.forEach((m) => {
      const li = document.createElement('li');
      li.className = 'mark-row';
      const go = document.createElement('button');
      go.type = 'button';
      go.className = 'mark-go';
      const t = document.createElement('span');
      t.className = 'mark-text';
      const where = document.createElement('span');
      where.className = 'mark-where';
      if (S.mode === 'audio') {
        const tr = AB.tracks[m.track];
        t.textContent = tr ? tr.title : m.label;
        where.textContent = `${fmtClock(m.time)} · ${Math.round(m.pct * 100)}%`;
      } else {
        const chap = S.book.chapters[m.ch];
        t.textContent = m.label || '(üres hely)';
        where.textContent = `${chap ? chap.title : ''} · ${Math.round(m.pct * 100)}%`;
      }
      go.append(t, where);
      go.addEventListener('click', () => { goToMark(m); closeDlg($('#tocDlg')); });
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'book-del';
      del.setAttribute('aria-label', 'Könyvjelző törlése');
      del.innerHTML = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
      del.addEventListener('click', () => { Marks.set(id, Marks.list(id).filter((x) => x.id !== m.id)); renderMarks(); });
      li.append(go, del);
      ul.appendChild(li);
    });
  }

  // ── Keresés ───────────────────────────────────────────────────────────
  // betűnként 1:1 leképezés (ékezet nélkül, kisbetűvel), hogy a találat helye megegyezzen az eredeti szövegével
  function foldText(s) {
    let o = '';
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      const base = c.normalize('NFD')[0] || c;
      o += base.toLowerCase()[0] || base;
    }
    return o;
  }
  const lowerText = (s) => { let o = ''; for (let i = 0; i < s.length; i++) o += s[i].toLowerCase()[0] || s[i]; return o; };
  const SEARCH_MAX = 300;
  function searchBook(q, accents) {
    const res = [];
    const needle = accents ? lowerText(q) : foldText(q);
    if (needle.length < 2) return { res, more: false };
    const key = accents ? '_l' : '_f';
    for (let ci = 0; ci < S.book.chapters.length; ci++) {
      const chap = S.book.chapters[ci];
      for (let bi = 0; bi < chap.blocks.length; bi++) {
        const b = chap.blocks[bi];
        if (b.type === 'sep' || !b.text) continue;
        if (b[key] === undefined) b[key] = accents ? lowerText(b.text) : foldText(b.text);
        let at = b[key].indexOf(needle);
        while (at >= 0) {
          if (res.length >= SEARCH_MAX) return { res, more: true };
          res.push({ ch: ci, b: bi, o: at, len: needle.length });
          at = b[key].indexOf(needle, at + needle.length);
        }
      }
    }
    return { res, more: false };
  }
  let searchT = 0;
  function runSearch() {
    const q = $('#searchInput').value.trim();
    const ul = $('#searchList');
    const info = $('#searchInfo');
    ul.textContent = '';
    if (q.length < 2) { info.textContent = q ? 'Legalább két betűt írj be.' : 'Írd be, mit keresel. Az ékezeteket alapból nem számítja, így „ora” is megtalálja az „óra” szót.'; return; }
    const { res, more } = searchBook(q, $('#searchAcc').checked);
    info.textContent = !res.length ? 'Nincs találat.' : more ? `Az első ${SEARCH_MAX} találat látszik. Pontosítsd a keresést.` : `${res.length} találat.`;
    const frag = document.createDocumentFragment();
    res.forEach((r) => {
      const chap = S.book.chapters[r.ch];
      const text = chap.blocks[r.b].text;
      const from = Math.max(0, r.o - 38), to = Math.min(text.length, r.o + r.len + 48);
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'res-go';
      const snip = document.createElement('span');
      snip.className = 'res-text';
      const mark = document.createElement('mark');
      mark.textContent = text.slice(r.o, r.o + r.len);
      snip.append((from > 0 ? '… ' : '') + text.slice(from, r.o).replace(/\s+/g, ' '), mark, text.slice(r.o + r.len, to).replace(/\s+/g, ' ') + (to < text.length ? ' …' : ''));
      const where = document.createElement('span');
      where.className = 'res-where';
      where.textContent = chap.title;
      btn.append(snip, where);
      btn.addEventListener('click', () => { goToPoint({ ch: r.ch, b: r.b, o: r.o }); closeDlg($('#tocDlg')); });
      li.appendChild(btn);
      frag.appendChild(li);
    });
    ul.appendChild(frag);
  }
  function bindNavTools() {
    $('#tocTabs').addEventListener('click', (e) => {
      const b = e.target.closest('[data-tab]');
      if (b) showTab(b.dataset.tab);
    });
    $('#addMark').addEventListener('click', addMark);
    $('#searchInput').addEventListener('input', () => { clearTimeout(searchT); searchT = setTimeout(runSearch, 220); });
    $('#searchInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(searchT); runSearch(); } });
    $('#searchAcc').addEventListener('change', runSearch);
    $('#tocDlg').addEventListener('close', () => { $('#searchList').textContent = ''; });
    document.addEventListener('keydown', (e) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      if ($$('dialog').some((d) => d.open)) return;
      const t = e.target;
      if (t && t.closest && t.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (e.key === 'b' || e.key === 'B') { e.preventDefault(); addMark(); }
      else if (e.key === '/' && S.mode === 'text') { e.preventDefault(); openToc('search'); }
    });
  }
