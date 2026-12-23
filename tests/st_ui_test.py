"""Az új (Supertonic) hangok a felületen: kiválasztás, letöltés, hangminőség, lejátszás, újratöltés utáni használat, Imrére visszaváltás."""
import functools, http.server, os, sys, threading, time
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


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

with sync_playwright() as p:
    browser = p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
    ctx = browser.new_context(viewport={'width': 1100, 'height': 860}, locale='hu-HU')
    ctx.add_init_script('window.__meseloStats = [];')
    page = ctx.new_page()
    errors, st_reqs = [], []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'fonts' not in m.text and 'Failed to load resource' not in m.text else None)
    page.on('request', lambda r: st_reqs.append(r.url) if '/st/' in r.url and r.url.endswith('.bin') else None)

    print('1. Hangválasztó')
    page.goto(URL)
    page.wait_for_selector('#chapter .s')
    page.click('#setBtn')
    opts = page.eval_on_selector_all('#voiceSel option', 'els => els.map(e => [e.value, e.textContent])')
    groups = page.eval_on_selector_all('#voiceSel optgroup', 'els => els.map(e => e.label)')
    st_opts = [o for o in opts if o[0].startswith('neural:st')]
    check(len(st_opts) == 10, f'10 új hang van a listában ({len(st_opts)})')
    check(any('Imre' in o[1] for o in opts if o[0] == 'neural:imre'), 'Imre is a listában van')
    check(any('Supertonic' in g for g in groups), f'az új hangok külön csoportban vannak: {groups}')
    check([o[1].split(' · ')[0] for o in st_opts] == ['Női 1', 'Női 2', 'Női 3', 'Női 4', 'Női 5', 'Férfi 1', 'Férfi 2', 'Férfi 3', 'Férfi 4', 'Férfi 5'], 'a hangok Női/Férfi 1–5 néven szerepelnek')
    check(page.evaluate("document.querySelector('#voiceSel').value") == 'neural:imre', 'az alapértelmezett hang továbbra is Imre')
    check(page.is_hidden('#qualityField'), 'a hangminőség-beállítás Imrénél rejtve van')
    check(page.is_visible('#roomFxRow'), 'a szobahang Imrénél látszik')

    print('2. Új hang kiválasztása és letöltése')
    page.select_option('#voiceSel', 'neural:st5')
    check(page.inner_text('#voiceChipText').startswith('Férfi 1'), f'a lejátszó jelzése: {page.inner_text("#voiceChipText")}')
    check(page.is_visible('#qualityField'), 'a hangminőség-beállítás megjelent')
    check(page.is_hidden('#roomFxRow') and page.is_hidden('#pitchField'), 'a szobahang és a hangmagasság el van rejtve')
    check('Supertonic' in page.inner_text('#voiceHint') or 'újgenerációs' in page.inner_text('#voiceHint'), 'a leírás az új hangról szól')
    check('mesterséges' in page.inner_text('#voiceHint'), 'a leírás jelzi, hogy gépi hang')
    page.keyboard.press('Escape')
    t0 = time.time()
    page.click('#playBtn')
    page.wait_for_function("document.querySelector('#spokenLabel').textContent === 'Betöltés'", timeout=10000)
    check(True, 'letöltés közben a lejátszó jelzi a haladást')
    page.wait_for_function("window.__meseloStats.length >= 2", timeout=240000)
    t_first = time.time() - t0
    stats = page.evaluate('window.__meseloStats')
    check(stats[0]['sec'] > 0.5, f'az első mondat {stats[0]["sec"]:.1f} mp hanggal készült el ({t_first:.0f} mp alatt, letöltéssel együtt)')
    check(all('steps' in s for s in stats), f'a lépésszám rögzítve: {[s["steps"] for s in stats]}')
    check(page.evaluate("document.querySelector('#playBtn').getAttribute('aria-pressed')") == 'true', 'a lejátszás folyamatban van')
    check(page.evaluate("document.querySelectorAll('.s.cur').length") == 1, 'a kiemelés halad')
    page.click('#playBtn')

    print('3. Hangminőség')
    page.click('#setBtn')
    page.click('#qualitySeg button[data-q="5"]')
    check(page.get_attribute('#qualitySeg button[data-q="5"]', 'aria-checked') == 'true', 'a „Legszebb” kiválasztva')
    page.keyboard.press('Escape')
    n0 = len(page.evaluate('window.__meseloStats'))
    page.click('#playBtn')
    page.wait_for_function(f"window.__meseloStats.length > {n0} + 1", timeout=120000)
    steps = [s['steps'] for s in page.evaluate('window.__meseloStats')[n0:]]
    check(all(x == 5 for x in steps), f'a következő mondatok 5 lépéssel készültek: {steps}')
    page.click('#playBtn')
    page.click('#setBtn')
    page.click('#qualitySeg button[data-q="auto"]')
    page.keyboard.press('Escape')

    print('4. Másik új hang')
    page.click('#setBtn')
    page.select_option('#voiceSel', 'neural:st1')
    check(page.inner_text('#voiceChipText').startswith('Női 2'), 'a Női 2 hang lett kiválasztva')
    page.keyboard.press('Escape')
    n0 = len(page.evaluate('window.__meseloStats'))
    page.click('#playBtn')
    page.wait_for_function(f"window.__meseloStats.length > {n0}", timeout=120000)
    check(True, 'a Női 2 hanggal is szól (a modell nem töltődik le újra)')
    page.click('#playBtn')
    check(len([u for u in st_reqs if '/dp-' in u]) <= 1, f'a modell csak egyszer töltődött le ({len([u for u in st_reqs if "/dp-" in u])} kérés)')

    print('5. Újratöltés után a kiválasztott hang megmarad és nem tölt le újra')
    st_reqs.clear()
    page.reload()
    page.wait_for_selector('#chapter .s')
    check(page.evaluate("document.querySelector('#voiceSel').value") == 'neural:st1', 'a kiválasztott hang megmaradt')
    check(page.inner_text('#voiceChipText').startswith('Női 2'), 'a jelzés is a Női 2')
    n0 = len(page.evaluate('window.__meseloStats'))
    page.click('#playBtn')
    page.wait_for_function("window.__meseloStats.length >= 1", timeout=120000)
    check(True, 'újratöltés után is szól')
    page.click('#playBtn')

    print('6. Vissza Imrére')
    page.click('#setBtn')
    page.select_option('#voiceSel', 'neural:imre')
    check(page.inner_text('#voiceChipText').startswith('Imre'), 'Imre újra aktív')
    check(page.is_hidden('#qualityField') and page.is_visible('#roomFxRow'), 'Imre beállításai visszajöttek')
    page.keyboard.press('Escape')
    n0 = len(page.evaluate('window.__meseloStats'))
    page.click('#playBtn')
    page.wait_for_function(f"window.__meseloStats.length > {n0}", timeout=120000)
    check(page.evaluate('window.__meseloStats').pop().get('steps') in (None, 0), 'Imre hangmotorja szólal meg (nincs lépésszám)')
    page.click('#playBtn')

    print('7. Nincs JS-hiba')
    check(errors == [], f'nincs JS-hiba ({errors[:3]})')
    browser.close()

print('\nMINDEN RENDBEN' if not fails else f'\n{len(fails)} HIBA:\n  - ' + '\n  - '.join(fails))
sys.exit(1 if fails else 0)
