"""Könyvjelzők és keresés a könyvben: EPUB-nál és hangoskönyvnél, újratöltés után is."""
import functools, http.server, os, subprocess, sys, threading
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
AUDIO = os.path.join(ROOT, 'tests', 'out', 'audio')
EPUB = os.path.join(ROOT, 'tests', 'out', 'probakonyv-epub3.epub')
if not os.path.exists(os.path.join(AUDIO, 'a.mp3')):
    subprocess.run([sys.executable, os.path.join(ROOT, 'tests', 'make_audio.py'), AUDIO], check=True)
if not os.path.exists(EPUB):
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

f = lambda *p: os.path.join(AUDIO, *p)
cur_text = lambda page: page.evaluate("(document.querySelector('.s.cur') || {}).textContent || ''")

with sync_playwright() as p:
    browser = p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
    ctx = browser.new_context(viewport={'width': 1100, 'height': 860}, locale='hu-HU')
    ctx.add_init_script('window.__meseloStats = [];')
    ctx.add_init_script("try { if (!localStorage.getItem('meselo:settings')) localStorage.setItem('meselo:settings', JSON.stringify({ v: 2, voice: '' })); } catch (e) {}")
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'fonts' not in m.text and 'Failed to load resource' not in m.text else None)

    print('1. A Tartalom ablak három lapja')
    page.goto(URL)
    page.wait_for_selector('#chapter .s')
    page.set_input_files('#fileInput', EPUB)
    page.wait_for_function("document.querySelector('#nbTitle').textContent === 'A próbakönyv'", timeout=10000)
    page.click('#tocBtn')
    tabs = page.eval_on_selector_all('#tocTabs button', 'els => els.filter(e => !e.hidden).map(e => e.textContent.replace(/\\s+/g, " ").trim())')
    check(tabs == ['Fejezetek', 'Könyvjelzők', 'Keresés'], f'lapok: {tabs}')
    check(page.is_visible('#tocList') and len(page.locator('#tocList li').all()) == 4, 'a fejezetlista látszik')

    print('2. Keresés')
    page.click('#tocTabs [data-tab="search"]')
    page.fill('#searchInput', '2000-es')
    page.wait_for_selector('#searchList li')
    n = page.locator('#searchList li').count()
    check(n >= 1, f'{n} találat a „2000-es” szóra: {page.inner_text("#searchInfo")}')
    check('2000-es' in page.inner_text('#searchList li:first-child mark'), 'a találat ki van emelve')
    page.click('#searchList li:first-child button')
    page.wait_for_function("!document.querySelector('#tocDlg').open", timeout=3000)
    check('2000-es' in cur_text(page), f'a találat mondatára ugrott: „{cur_text(page)[:60]}”')
    # ékezetek nélkül is megtalálja; a pipa szigorít
    page.click('#tocBtn')
    page.click('#tocTabs [data-tab="search"]')
    page.fill('#searchInput', 'kitero')
    page.wait_for_selector('#searchList li')
    check(page.locator('#searchList li').count() >= 1, 'ékezetek nélkül („kitero”) is megtalálja a „kitérő” szót')
    page.check('#searchAcc')
    page.wait_for_function("document.querySelector('#searchList').children.length === 0", timeout=3000)
    check('Nincs találat' in page.inner_text('#searchInfo'), 'az „ékezetek számítanak” pipával a „kitero” már nem talál')
    page.fill('#searchInput', 'x')
    page.wait_for_timeout(400)
    check('két betűt' in page.inner_text('#searchInfo'), 'túl rövid keresésnél érthető üzenet')
    page.uncheck('#searchAcc')
    page.keyboard.press('Escape')

    print('3. Könyvjelzők')
    page.evaluate("window.scrollTo(0, 0)")
    page.click('.s[data-k="2"]')
    first = cur_text(page)
    page.keyboard.press('b')
    page.wait_for_function("!document.querySelector('#toast').hidden && document.querySelector('#toast').textContent.includes('Könyvjelző')", timeout=3000)
    check(True, 'a „b” billentyű könyvjelzőt tesz')
    page.keyboard.press('b')
    page.wait_for_timeout(300)
    check('már van' in page.inner_text('#toast'), 'ugyanarra a helyre nem tesz másodikat')
    # másik fejezet, másik mondat
    page.click('#tocBtn')
    page.click('#tocList li:nth-child(4) button')
    page.wait_for_timeout(300)
    page.click('.s[data-k="1"]')
    second = cur_text(page)
    page.click('#tocBtn')
    page.click('#tocTabs [data-tab="marks"]')
    page.click('#addMark')
    marks = page.eval_on_selector_all('#markList .mark-text', 'els => els.map(e => e.textContent)')
    check(len(marks) == 2 and marks[0].startswith(first[:20]) and marks[1].startswith(second[:20]), f'két könyvjelző, könyvbeli sorrendben: {[m[:28] for m in marks]}')
    check('(2)' in page.inner_text('#marksCount'), 'a lap neve mutatja a darabszámot')
    page.keyboard.press('Escape')
    # vissza az elsőre
    page.click('#tocBtn')
    page.click('#tocTabs [data-tab="marks"]')
    page.click('#markList li:nth-child(1) .mark-go')
    page.wait_for_function("!document.querySelector('#tocDlg').open", timeout=3000)
    check(cur_text(page) == first, f'az első könyvjelzőre ugrott: „{cur_text(page)[:40]}”')

    print('4. Újratöltés után megmaradnak; törlés')
    page.reload()
    page.wait_for_function("document.querySelector('#nbTitle').textContent === 'A próbakönyv'", timeout=15000)
    page.click('#tocBtn')
    page.click('#tocTabs [data-tab="marks"]')
    check(page.locator('#markList li').count() == 2, 'újratöltés után is megvan mindkét könyvjelző')
    page.click('#markList li:nth-child(2) .book-del')
    check(page.locator('#markList li').count() == 1, 'a törlés működik')
    page.keyboard.press('Escape')

    print('5. Hangoskönyv: időbélyeges könyvjelző, keresés nélkül')
    page.set_input_files('#fileInput', [f('c.mp3'), f('a.mp3'), f('b.mp3')])
    page.wait_for_function("document.body.classList.contains('audio-mode')", timeout=20000)
    page.wait_for_selector('.ab-track')
    page.click('.ab-track:nth-child(1)', force=True) if False else None
    page.click('#tocBtn')
    tabs = page.eval_on_selector_all('#tocTabs button', 'els => els.filter(e => !e.hidden).map(e => e.textContent.replace(/\\s+/g, " ").trim())')
    check(tabs == ['Fejezetek', 'Könyvjelzők'], f'hangoskönyvnél nincs Keresés lap: {tabs}')
    page.keyboard.press('Escape')
    # a 2. fejezet 3. másodpercére tekerünk
    page.click('#tocBtn')
    page.click('#tocList li:nth-child(2) button')
    page.wait_for_function("[...document.querySelectorAll('.ab-track')].findIndex(b => b.classList.contains('current')) === 1 && window.__meseloAudio.readyState >= 1 && window.__meseloAudio.duration > 7", timeout=8000)
    page.evaluate('window.__meseloAudio.pause(); window.__meseloAudio.currentTime = 3')
    page.wait_for_function('Math.abs(window.__meseloAudio.currentTime - 3) < 0.2 && !window.__meseloAudio.seeking', timeout=3000)
    page.evaluate("document.querySelector('#toast').hidden = true")
    page.keyboard.press('b')
    page.wait_for_function("!document.querySelector('#toast').hidden && document.querySelector('#toast').textContent.includes('Könyvjelző')", timeout=3000)
    # máshova ugrunk
    page.click('#tocBtn')
    page.click('#tocList li:nth-child(1) button')
    page.wait_for_timeout(400)
    page.click('#tocBtn')
    page.click('#tocTabs [data-tab="marks"]')
    rows = page.eval_on_selector_all('#markList .mark-row', 'els => els.map(e => e.innerText.replace(/\\s+/g, " "))')
    check(len(rows) == 1 and 'Második fejezet' in rows[0] and '0:03' in rows[0], f'a hangoskönyv könyvjelzője: {rows}')
    page.click('#markList .mark-go')
    page.wait_for_timeout(600)
    idx = page.evaluate("[...document.querySelectorAll('.ab-track')].findIndex(b => b.classList.contains('current'))")
    t = page.evaluate('window.__meseloAudio.currentTime')
    check(idx == 1 and abs(t - 3) < 1.5, f'a könyvjelző a 2. fejezet {t:.1f}. másodpercére ugrik')

    print('6. Könyvtárból törölve a könyvjelzők is eltűnnek')
    page.click('#libBtn')
    page.wait_for_function("[...document.querySelectorAll('#bookList .book-row')].some(e => e.innerText.includes('hangoskönyv'))", timeout=5000)
    page.locator('#bookList .book-row', has_text='hangoskönyv').locator('.book-del').first.click()
    page.wait_for_timeout(500)
    left = page.evaluate("Object.keys(JSON.parse(localStorage.getItem('meselo:marks') || '{}'))")
    check(not any(k.startswith('a') and len(k) > 4 for k in left), f'a törölt hangoskönyv könyvjelzői is törlődtek ({left})')

    print('7. Nincs JS-hiba')
    check(errors == [], f'nincs JS-hiba ({errors[:3]})')
    page.screenshot(path=os.path.join(ROOT, 'tests', 'shots', 'nav-desktop.png'))
    browser.close()

print('\nMINDEN RENDBEN' if not fails else f'\n{len(fails)} HIBA:\n  - ' + '\n  - '.join(fails))
sys.exit(1 if fails else 0)
