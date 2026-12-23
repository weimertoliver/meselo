"""MP3-/hangoskönyv-import és lejátszó valódi Chromiumban: címkék, sorrend, lejátszás, tekerés, folytatás, elalvási időzítő."""
import functools, http.server, os, subprocess, sys, threading
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
AUDIO = os.path.join(ROOT, 'tests', 'out', 'audio')
if not os.path.exists(os.path.join(AUDIO, 'a.mp3')):
    subprocess.run([sys.executable, os.path.join(ROOT, 'tests', 'make_audio.py'), AUDIO], check=True)
if not os.path.exists(os.path.join(ROOT, 'tests', 'out', 'probakonyv-epub3.epub')):
    subprocess.run([sys.executable, os.path.join(ROOT, 'tests', 'make_epub.py'), os.path.join(ROOT, 'tests', 'out')], check=True)


class Quiet(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.mjs': 'text/javascript',
                      '.wasm': 'application/wasm', '.bin': 'application/octet-stream'}
    def log_message(self, *a): pass


srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Quiet, directory=ROOT))
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f'http://127.0.0.1:{srv.server_address[1]}/dist/test.html'

fails = []
def check(cond, msg):
    print(('  ok   ' if cond else '  HIBA ') + msg)
    if not cond: fails.append(msg)

ALBUM = 'A Mesélő próbahangoskönyve'
f = lambda *p: os.path.join(AUDIO, *p)

with sync_playwright() as p:
    browser = p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
    ctx = browser.new_context(viewport={'width': 1100, 'height': 860}, locale='hu-HU')
    ctx.add_init_script('window.__meseloStats = [];')
    ctx.add_init_script("try { if (!localStorage.getItem('meselo:settings')) localStorage.setItem('meselo:settings', JSON.stringify({ v: 2, voice: '' })); } catch (e) {}")
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'fonts' not in m.text and 'Failed to load resource' not in m.text else None)

    pos = lambda: page.evaluate('window.__meseloAudio ? window.__meseloAudio.currentTime : -1')
    idx = lambda: page.evaluate("[...document.querySelectorAll('.ab-track')].findIndex(b => b.classList.contains('current'))")
    playing = lambda: page.evaluate("document.querySelector('#playBtn').getAttribute('aria-pressed') === 'true'")

    print('1. Három MP3 egyszerre: egy hangoskönyv, címkékből')
    page.goto(URL)
    page.wait_for_selector('#chapter .s')
    page.set_input_files('#fileInput', [f('c.mp3'), f('a.mp3'), f('b.mp3')])
    page.wait_for_function("document.body.classList.contains('audio-mode')", timeout=20000)
    page.wait_for_selector('.ab-track')
    check(page.inner_text('#nbTitle') == ALBUM, f'a cím az album-címkéből: {page.inner_text("#nbTitle")}')
    check(page.inner_text('#nbAuthor') == 'Teszt Elek', 'az előadó a szerző')
    titles = page.eval_on_selector_all('.ab-track .ab-tt', 'els => els.map(e => e.textContent)')
    check(titles == ['Első fejezet: ő és ű', 'Második fejezet', 'Harmadik fejezet'], f'a sorrend a sorszámból (nem a fájlnevekből), ékezetes címkékkel: {titles}')
    durs = page.eval_on_selector_all('.ab-track .ab-d', 'els => els.map(e => e.textContent)')
    check(durs == ['0:06', '0:08', '0:05'], f'a hosszok helyesek: {durs}')
    check(page.locator('#chapter img.cover').count() == 1, 'a borítókép megjelent az ID3-címkéből')
    check(page.inner_text('#tocBook') == ALBUM and len(page.locator('#tocList li').all()) == 3, 'a tartalomjegyzékben 3 fejezet van')
    check(page.evaluate("document.querySelector('#prevBtn').getAttribute('aria-label')") == '15 másodperc vissza', 'a gombok 15 mp vissza / 30 mp előre lettek')
    check(page.is_hidden('#followBtn') or page.evaluate("document.querySelector('#followBtn').hidden"), 'a szöveges követő gomb el van rejtve')
    check(page.evaluate("getComputedStyle(document.querySelector('#voiceChip')).visibility") == 'hidden', 'a hangválasztó jelzés el van rejtve (hangfájlnál nincs szintetizált hang)')

    print('2. Lejátszás, szünet, tekerés')
    page.click('#playBtn')
    page.wait_for_function("window.__meseloAudio && window.__meseloAudio.currentTime > 1.2", timeout=15000)
    check(playing(), 'a lejátszás elindult')
    page.click('#playBtn')
    t_pause = pos()
    page.wait_for_timeout(700)
    check(abs(pos() - t_pause) < 0.05 and not playing(), 'a szünet megállítja')
    # a tekerősáv közepére kattintunk: 19 mp teljes hossz, így kb. a 9,5. másodpercre ugrik (2. fejezet)
    box = page.locator('#seek').bounding_box()
    page.mouse.click(box['x'] + box['width'] * 0.5, box['y'] + box['height'] / 2)
    page.wait_for_timeout(500)
    check(idx() == 1, f'a tekerés a 2. fejezetre ugrott (most: {idx() + 1}.)')
    check(2.5 < pos() < 4.5, f'a fejezeten belüli hely jó ({pos():.1f} mp)')
    label = page.inner_text('#pctLabel')
    check(label in ('50%', '49%', '51%'), f'a százalék jó: {label}')

    print('3. Ugrás gombokkal és tempó')
    t0 = pos()
    page.click('#nextBtn')
    page.wait_for_timeout(400)
    check(idx() == 2 or pos() > t0 + 3, f'+30 mp előre ugrik (fejezet: {idx() + 1}, {pos():.1f} mp)')
    g_before = 14 + pos() if idx() == 2 else -1
    page.click('#prevBtn')
    page.wait_for_timeout(400)
    check(idx() == 0 and 2.7 < pos() < 4.7, f'-15 mp visszaugrik az 1. fejezet {pos():.1f}. másodpercére (a könyv végéről 15 mp-et vissza)')
    r0 = page.inner_text('#rateBtn')
    page.click('#rateBtn')
    r1 = page.inner_text('#rateBtn')
    check(r1 != r0, f'a tempógomb léptet: {r0} → {r1}')
    pr = page.evaluate('window.__meseloAudio.playbackRate')
    check(abs(pr - float(r1.replace('×', '').replace(',', '.'))) < 0.01, f'a lejátszó tempója {pr}')
    while page.inner_text('#rateBtn') != '1,0×':
        page.click('#rateBtn')

    print('4. Fejezet végén automatikusan a következőre lép')
    page.click('#tocBtn')
    page.click('#tocList li:nth-child(1) button')
    page.wait_for_timeout(500)
    check(idx() == 0, 'a tartalomjegyzékből az 1. fejezet nyílt meg')
    page.evaluate('window.__meseloAudio.currentTime = window.__meseloAudio.duration - 0.8')
    page.wait_for_function("[...document.querySelectorAll('.ab-track')].findIndex(b => b.classList.contains('current')) === 1", timeout=8000)
    check(playing(), 'a következő fejezet magától indul')

    print('5. Elalvási időzítő: a fejezet végén megáll')
    page.click('#sleepBtn')  # off → 15
    page.click('#sleepBtn')  # → 30
    page.click('#sleepBtn')  # → 60
    page.click('#sleepBtn')  # → fejezet
    check(page.inner_text('#sleepLabel') == 'fejezet', 'az időzítő „fejezet” állásban van')
    page.evaluate('window.__meseloAudio.currentTime = window.__meseloAudio.duration - 0.8')
    page.wait_for_function("[...document.querySelectorAll('.ab-track')].findIndex(b => b.classList.contains('current')) === 2", timeout=8000)
    page.wait_for_timeout(600)
    check(not playing() and page.evaluate('window.__meseloAudio.paused'), 'a fejezet végén megállt, nem lépett tovább lejátszva')
    check(page.inner_text('#sleepLabel') == '', 'az időzítő kikapcsolt')

    print('6. Újratöltés után ugyanott folytatja')
    page.click('#playBtn')
    page.wait_for_function("window.__meseloAudio.currentTime > 1.0", timeout=8000)
    page.click('#playBtn')
    saved = pos()
    page.wait_for_timeout(300)
    page.reload()
    page.wait_for_function("document.body.classList.contains('audio-mode')", timeout=15000)
    page.wait_for_selector('.ab-track')
    page.wait_for_function("window.__meseloAudio && window.__meseloAudio.readyState >= 1", timeout=8000)
    check(page.inner_text('#nbTitle') == ALBUM, 'a hangoskönyv újratöltés után automatikusan megnyílt')
    check(idx() == 2, f'ugyanannál a fejezetnél tart (most: {idx() + 1}.)')
    check(abs(pos() - saved) < 1.5, f'ugyanott tart: {pos():.1f} mp (előtte {saved:.1f} mp)')
    check(page.evaluate('window.__meseloAudio.paused'), 'újratöltés után nem indul el magától')

    print('7. Könyvtár')
    page.click('#libBtn')
    page.wait_for_selector('#bookList .book-row')
    rows = page.eval_on_selector_all('#bookList .book-row', 'els => els.map(e => e.innerText.replace(/\\s+/g, " "))')
    check(any(ALBUM in r and 'hangoskönyv' in r for r in rows), f'a könyvtár hangoskönyvként listázza: {rows[0]}')
    page.keyboard.press('Escape')

    print('8. Címke nélküli fájlok: természetes sorrend')
    page.set_input_files('#fileInput', [f('plain', 'Fejezet 10.mp3'), f('plain', 'Fejezet 2.mp3'), f('plain', 'Fejezet 1.mp3')])
    page.wait_for_function("document.querySelector('#nbTitle').textContent === 'Fejezet'", timeout=20000)
    page.wait_for_selector('.ab-track')
    titles = page.eval_on_selector_all('.ab-track .ab-tt', 'els => els.map(e => e.textContent)')
    check(titles == ['Fejezet 1', 'Fejezet 2', 'Fejezet 10'], f'természetes sorrend: {titles}')
    check(page.locator('#chapter .cover.gen').count() == 1, 'borító nélkül betűs helyettesítő jelenik meg')

    print('9. Más formátumok és hibás fájl')
    for name, album, artist, chap, cover in [
        ('beszed.ogg', 'Ogg album', 'Vorbis Elek', 'Ogg próba', False),
        ('flac-proba.flac', 'Flac album', 'Flac Elek', 'Flac próba ő', True),
        ('mp4-proba.m4a', 'Mp4 album', 'Mp4 Elek', 'M4A próba ű', True),
    ]:
        page.set_input_files('#fileInput', [f(name)])
        page.wait_for_function("document.querySelector('#nbTitle').textContent === %r" % album, timeout=15000)
        check(page.inner_text('#nbAuthor') == artist and page.inner_text('#chapLabel') == chap,
              f'{name}: a címke olvasható ({page.inner_text("#nbTitle")} · {page.inner_text("#nbAuthor")} · {page.inner_text("#chapLabel")})')
        if cover:
            check(page.locator('#chapter img.cover').count() == 1, f'{name}: a borító is megjelent')
    page.set_input_files('#fileInput', [f('beszed.wav')])
    page.wait_for_function("document.querySelector('#nbTitle').textContent === 'beszed'", timeout=15000)
    check(page.inner_text('#chapLabel').strip() != '', 'a WAV is megnyílt (cím a fájlnévből)')
    n_before = page.evaluate("document.querySelector('#nbTitle').textContent")
    page.set_input_files('#fileInput', [f('nem-hang.txt')])
    page.wait_for_function("!document.querySelector('#toast').hidden && document.querySelector('#toast').dataset.kind === 'error'", timeout=5000)
    check('nem tudom megnyitni' in page.inner_text('#toast'), 'nem hangfájlnál érthető hibaüzenet')
    check(page.inner_text('#nbTitle') == n_before, 'a hibás megnyitás nem zárja be az aktuális könyvet')

    print('10. EPUB és hang egy kijelölésben; váltás szöveges könyvre')
    page.set_input_files('#fileInput', [f('beszed.wav'), os.path.join(ROOT, 'tests/out/probakonyv-epub3.epub')])
    page.wait_for_function("document.querySelector('#nbTitle').textContent === 'A próbakönyv'", timeout=20000)
    check(not page.evaluate("document.body.classList.contains('audio-mode')"), 'az EPUB megnyílt, a hangoskönyv-mód kikapcsolt')
    check(page.evaluate('window.__meseloAudio.paused'), 'a hangoskönyv nem szól tovább')
    check(page.evaluate("document.querySelector('#prevBtn').getAttribute('aria-label')") == 'Előző mondat', 'a gombok visszaálltak mondatléptetésre')
    check(page.locator('#chapter .s').count() > 3, 'a szöveg látszik')
    check(page.inner_text('#rateBtn') in ('1×', '1,0×'), f'a felolvasás tempója saját: {page.inner_text("#rateBtn")}')
    page.click('#libBtn')
    page.wait_for_function("[...document.querySelectorAll('#bookList .book-row')].some(e => e.innerText.includes('Fejezet'))", timeout=5000)
    rows = page.eval_on_selector_all('#bookList .book-row', 'els => els.map(e => e.innerText.replace(/\\s+/g, " "))')
    check(any(ALBUM in r for r in rows) and any('Fejezet' in r for r in rows), 'a könyvtárban megvannak a hangoskönyvek is')
    # vissza a hangoskönyvhöz a könyvtárból
    page.locator('#bookList .book-row', has_text=ALBUM).locator('button').first.click()
    page.wait_for_function("document.body.classList.contains('audio-mode') && document.querySelector('#nbTitle').textContent === " + repr(ALBUM), timeout=10000)
    check(True, 'a könyvtárból visszanyitható a hangoskönyv')

    print('11. Nincs JS-hiba')
    check(errors == [], f'nincs JS-hiba ({errors[:3]})')
    page.screenshot(path=os.path.join(ROOT, 'tests', 'shots', 'audio-desktop.png'))
    page.set_viewport_size({'width': 390, 'height': 780})
    page.wait_for_timeout(300)
    page.screenshot(path=os.path.join(ROOT, 'tests', 'shots', 'audio-phone.png'))
    check(page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), 'telefonon nincs vízszintes görgetés')
    browser.close()

print('\nMINDEN RENDBEN' if not fails else f'\n{len(fails)} HIBA:\n  - ' + '\n  - '.join(fails))
sys.exit(1 if fails else 0)
