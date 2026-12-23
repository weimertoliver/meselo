"""Az új hang (Supertonic 3) próbája valódi Chromiumban: worker indul, letölt, felolvas; a hang mentve is lesz meghallgatásra.

Használat: python3 tests/st_engine_test.py [kimeneti mappa] [--asr]
  --asr   a felolvasott mondatokat egy beszédfelismerővel (sherpa-onnx Whisper) vissza is olvastatja
"""
import base64, functools, http.server, json, os, sys, threading, time, wave
import numpy as np
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
args = [a for a in sys.argv[1:] if not a.startswith('--')]
OUT = args[0] if args else os.path.join(ROOT, 'tests', 'shots', 'st')
ASR = '--asr' in sys.argv
os.makedirs(OUT, exist_ok=True)


class Quiet(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.bin': 'application/octet-stream',
                      '.data': 'application/octet-stream'}
    def log_message(self, *a): pass


srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Quiet, directory=ROOT))
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f'http://127.0.0.1:{srv.server_address[1]}/dist/test.html'

SENTS = [
    'Reggel szekérrel indultunk a vásárba, aztán villamossal jöttünk vissza a városba.',
    'Akkor még nem tudtuk, hogy Péterrel együtt egész délután a hosszú sorban kell majd állnunk.',
    'Mindenki hallgatott, csak a kocsis szólt vissza mosolyogva: ne aggódjanak, mindjárt odaérünk.',
    'A régi ház ablakából látszott az egész völgy, és a hegyek mögül lassan kúszott fel a nap.',
]

fails = []
def check(cond, msg):
    print(('  ok  ' if cond else '  HIBA') + ' ' + msg)
    if not cond: fails.append(msg)

def save(name, pcm, sr):
    with wave.open(os.path.join(OUT, name), 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr)
        w.writeframes((np.clip(pcm, -1, 1) * 32767).astype('<i2').tobytes())

JS = r"""
async () => {
  const m = window.MESELO_ST;
  const w = new Worker(new URL('tts/' + m.worker, document.baseURI), { type: 'module' });
  window.__st = { w, jobs: new Map(), id: 1, logs: [] };
  const ready = new Promise((resolve, reject) => {
    w.onmessage = (ev) => {
      const d = ev.data;
      if (d.type === 'ready') resolve(d);
      else if (d.type === 'fatal') reject(new Error(d.code + ': ' + d.message));
      else if (d.type === 'audio' || d.type === 'error') {
        const j = window.__st.jobs.get(d.id); window.__st.jobs.delete(d.id);
        if (d.type === 'error') j.reject(new Error(d.message)); else j.resolve(d);
      }
    };
    w.onerror = (e) => reject(new Error('worker error ' + e.message));
  });
  w.postMessage({ type: 'init', manifest: m });
  window.__stSynth = (text, voice, speed, steps) => new Promise((resolve, reject) => {
    const id = window.__st.id++;
    window.__st.jobs.set(id, { resolve: (d) => {
      const i16 = new Int16Array(d.pcm.length);
      for (let i = 0; i < d.pcm.length; i++) i16[i] = Math.max(-32768, Math.min(32767, Math.round(d.pcm[i] * 32767)));
      let s = ''; const u = new Uint8Array(i16.buffer);
      for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
      resolve({ b64: btoa(s), sr: d.sampleRate, ms: d.ms, n: d.pcm.length, pred: d.pred });
    }, reject });
    w.postMessage({ type: 'synth', id, text, voice, speed, steps });
  });
  return await ready;
}
"""

with sync_playwright() as p:
    browser = p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
    ctx = browser.new_context(viewport={'width': 1000, 'height': 700}, locale='hu-HU')
    page = ctx.new_page()
    logs = []
    page.on('console', lambda m: logs.append(f'{m.type}: {m.text}'))
    page.on('pageerror', lambda e: logs.append(f'pageerror: {e}'))
    page.goto(URL)
    page.wait_for_selector('#chapter .s')

    print('1. Indulás')
    t0 = time.time()
    info = page.evaluate(JS)
    check(info['sampleRate'] == 44100 and info['voices'] == 10, f"a hangmotor elindult ({time.time() - t0:.1f} s): {info}")

    def say(text, voice=0, speed=1.0, steps=3):
        r = page.evaluate('([t, v, s, k]) => window.__stSynth(t, v, s, k)', [text, voice, speed, steps])
        pcm = np.frombuffer(base64.b64decode(r['b64']), dtype='<i2').astype(np.float32) / 32767
        say.pred = r['pred']
        return pcm, r['sr'], r['ms'] / 1000

    print('2. Mondatok, sebesség')
    results = {}
    for steps in (2, 3, 5):
        rt = []
        for i, s in enumerate(SENTS):
            pcm, sr, sec = say(s, 0, 1.0, steps)
            dur = len(pcm) / sr
            rt.append(sec / dur)
            results[(steps, i)] = pcm
            if steps == 3: save(f'v0_s{i}.wav', pcm, sr)
            check(0.8 * len(s) / 15 < dur < 1.6 * len(s) / 9 and np.abs(pcm).max() > 0.2,
                  f'{steps} lépés, {i + 1}. mondat: {dur:.1f} s hang, {sec:.1f} s alatt (RTF {sec / dur:.2f})')
        print(f'      {steps} lépés átlagos RTF: {np.mean(rt):.2f}')

    print('3. Mind a 10 hang')
    for v in range(10):
        pcm, sr, sec = say(SENTS[0], v, 1.0, 3)
        save(f'voice{v}.wav', pcm, sr)
        x = pcm[:int(sr * 0.5)] if len(pcm) > sr else pcm
        check(np.abs(pcm).max() > 0.2, f'{v + 1}. hang: {len(pcm) / sr:.1f} s')

    print('4. Kettős mássalhangzók: hosszabb-e a kettős betűs alak?')
    pairs = [('villamossal', 'vilamossal'), ('szekérrel', 'szekérel'), ('akkor', 'akor'), ('hallgatott', 'halgatott'), ('kapja', 'kapja')]
    for a, b in pairs:
        def dur(w):
            out = []
            for v in (0, 3, 5, 8):
                say(f'Ez a szó: {w}.', v, 1.0, 2)
                out.append(say.pred)
            return np.mean(out)
        da, db = dur(a), dur(b)
        print(f'      {a}: {da:.3f} s · {b}: {db:.3f} s · különbség {1000 * (da - db):+.0f} ms')

    print('5. Hosszú mondat (darabolás)')
    long = ' '.join(SENTS) + ' ' + SENTS[1] + ' ' + SENTS[2]
    pcm, sr, sec = say(long, 2, 1.0, 3)
    check(len(pcm) / sr > 20, f'hosszú szöveg: {len(pcm) / sr:.1f} s hang, {sec:.1f} s alatt')

    err = [l for l in logs if l.startswith(('error', 'pageerror'))]
    check(not err, f'nincs konzolhiba {err[:3]}')
    browser.close()

if ASR:
    sys.path.insert(0, os.path.join(ROOT, 'tests'))
    import asr_check
    asr_check.run(OUT, SENTS)

print('\nHibák: ' + (str(len(fails)) if fails else 'nincs'))
sys.exit(1 if fails else 0)
