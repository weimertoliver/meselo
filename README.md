# Mesélő

EPUB-könyveket olvas fel természetes magyar hangon, és MP3-as hangoskönyveket játszik le, telefonon és számítógépen is. Telepíthető webapp (PWA): egyszer kell megnyitni, utána saját ikonnal indul, és internet nélkül is működik.

**Megnyitás:** https://weimertoliver.github.io/meselo/

## Mit tud

- EPUB-könyvek felolvasása Imre hangján (Piper neurális hangmodell) vagy tíz újgenerációs hang egyikén (Supertonic 3: Női 1–5, Férfi 1–5). A hang a böngészőben készül, a könyvek nem kerülnek fel sehová.
- Hangoskönyv-lejátszó: MP3, M4A, M4B, OGG, Opus, FLAC, WAV fájlok importálása. Több fájl egy kijelöléssel egy hangoskönyv fejezetei lesznek (a címkék, az albumborító és a sorszám alapján rendezve). 15 mp vissza és 30 mp előre gomb, 0,75–2× sebesség, zárolt képernyős vezérlés, megjegyzi, hol tartasz.
- Keresés a könyvben (ékezetek nélkül is talál), könyvjelzők EPUB-ban és hangoskönyvben (`b` billentyű).
- Több EPUB egyszerre is importálható; a könyvtár 40 EPUB-ot és 12 hangoskönyvet tart meg.
- Magyar kiejtési szabályok: évszámok, dátumok, sorszámnevek, római számok, toldalékos számok, rövidítések, mértékegységek.
- Gondolatjeles párbeszéd és versek tagolt felolvasása.
- Mondatkiemelés, kattintásra onnan folytatja, tempóállítás, elalvási időzítő.
- Könyvtár és könyvjelző: minden könyvnél megjegyzi, hol tartasz.
- Saját kiejtési szótár (például `Chicago = Sikágó`).
- Telefonon zárolt képernyővel is olvas, és a zárolt képernyőről is vezérelhető.

## Telepítés

**Android:** nyisd meg a fenti címet Chrome-ban, majd a jobb felső menüben (⋮) válaszd a **Telepítés** (vagy **Hozzáadás a kezdőképernyőhöz**) pontot.

**Windows:** nyisd meg Edge-ben vagy Chrome-ban, és kattints a címsor jobb szélén megjelenő telepítés ikonra, vagy a Mesélő Könyvtár paneljén a **Mesélő telepítése** gombra. Telepítés után az EPUB-fájlokat a Windows Intézőből is megnyithatod vele (jobb klikk → Társítás → Mesélő).

Első felolvasáskor a Mesélő letölti Imre hangját (kb. 72 MB). Az új hangok (Beállítások → Hang → Új hangok) kb. 149 MB-ot töltenek le, szintén csak egyszer. Ez az eszközön marad, utána internet nélkül is megy. Az új hangoknál a Hangminőség beállítás (Automatikus, Gyors, Jó, Legszebb) a telefon sebességéhez igazítja a számítást. A hangoskönyvek nem hangsíntézissel szólnak: a fájlok a böngésző tárhelyére kerülnek, és onnan játszódnak le.

## Fejlesztés

| Mappa, fájl | Tartalom |
| --- | --- |
| `src/` | a felület (`page.html`, `style.css`), az app (`app.js`), az EPUB-olvasó (`epub.js`) és a magyar szövegelőkészítő (`hutext.js`); az `app.js`-be a build illeszti be az `engines.js`-t (hangmotorok), az `audiobook.js`-t (hangoskönyv: ID3/Vorbis/MP4-címkék, lejátszó) és a `navtools.js`-t (könyvjelzők, keresés) |
| `tts/worker.mjs` | Imre hangmotorja egy Web Workerben: fonémák espeak-ng-vel, hang ONNX Runtime Webbel; a kettős mássalhangzók (szekérrel, villamossal) nyújtása |
| `tts/worker-st.mjs` | az új hangok motorja (Supertonic 3): négy ONNX-modell, zajból hangot készítő (flow matching) ciklus, 44,1 kHz |
| `scripts/` | a hangmodellek letöltése (`fetch-model.sh`: Imre, `fetch-st-model.sh`: Supertonic 3) és Imre modelljének kiegészítése (`patch-model.py`) |
| `pwa/` | service worker, ikonok |
| `vendor/` | ONNX Runtime Web, a WebAssemblyre fordított espeak-ng, Imre hangjának beállításai és a Supertonic modellfájlok (`vendor/st/`) |
| `docs/` | a kész webapp, ezt szolgálja ki a GitHub Pages |
| `tests/` | egység- és böngészős tesztek |

```sh
sh scripts/fetch-model.sh      # egyszer: Imre hangmodellje a vendor/imre/ mappába, kiegészítve a
                               # hangonkénti hosszszorzóval a kettős mássalhangzókhoz (pip install onnx)
sh scripts/fetch-st-model.sh   # egyszer: a Supertonic 3 modellfájljai a vendor/st/ mappába
node build.mjs                 # docs/ (a webapp) és dist/test.html (tesztoldal)

node tests/hutext.test.cjs     # kiejtési szabályok
python3 tests/make_epub.py tests/out
python3 tests/e2e.py           # felület, EPUB-megnyitás, felolvasás böngészőhanggal
python3 tests/engine_test.py   # Imre hangja Chromiumban
python3 tests/reference.py     # a böngésző hangja egyezik a Python Piperrel (pip install piper-tts)
python3 tests/fallback_test.py # ha a hangmotor nem indul, a böngésző hangjával olvas
python3 tests/pwa_test.py      # telepíthetőség, offline működés (Imre és az új hang is)
python3 tests/st_engine_test.py   # az új hang motorja: sebesség, mind a tíz hang, hosszú szöveg (--asr: Whisper-ellenőrzés)
python3 tests/st_ui_test.py    # új hang kiválasztása, letöltése, hangminőség, újratöltés
python3 tests/make_audio.py    # tesztfájlok a hangoskönyvekhez (ffmpeg kell hozzá)
python3 tests/audio_test.py    # MP3-import, lejátszás, tekerés, folytatás, elalvási időzítő
python3 tests/nav_test.py      # könyvjelzők és keresés
```

A böngészős tesztekhez Python Playwright és Chromium kell.

## Licencek és köszönet

- **Mesélő**: GPL-3.0 (lásd `LICENSE`), mert az espeak-ng is GPL-3.0 licencű.
- **Imre hangja**: [Piper](https://github.com/OHF-Voice/piper1-gpl) hangmodell az Open Home Foundation CC0 licencű magyar hangfelvételei alapján ([voice-datasets](https://github.com/NabuCasa/voice-datasets)), a [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) kiadásából. A modellt egy hangonkénti hosszszorzó bemenettel egészítjük ki (`scripts/patch-model.py`), hogy a kettős mássalhangzók hosszabbak lehessenek; a hang maga változatlan.
- **Új hangok**: [Supertonic 3](https://huggingface.co/Supertone/supertonic-3) (Copyright © 2026 Supertone Inc.). A modell BigScience Open RAIL-M licencű: szabadon használható és terjeszthető, de a használati korlátozások (például mások hangjának hozzájárulás nélküli megszemélyesítése, gépi hang elhallgatása) továbbadáskor is érvényesek, ezért az app a hangot gépi hangnak jelöli. A teljes licenc és a korlátozások: [LICENSE](https://huggingface.co/Supertone/supertonic-3/blob/main/LICENSE), a modell mellett a `tts/st/NOTICE.txt` is. A mintakód MIT licencű. Az int8 ONNX-csomagot a [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) projekt készítette. A Supertone Inc. megszűnt, a modellnek vannak tükrei a Hugging Face-en.
- **Fonémák**: [espeak-ng](https://github.com/rhasspy/espeak-ng) (GPL-3.0) és [piper-phonemize](https://github.com/wide-video/piper-phonemize) (MIT), WebAssemblyre fordítva ([@diffusionstudio/piper-wasm](https://www.npmjs.com/package/@diffusionstudio/piper-wasm)). A `piper_phonemize.data` csak a magyar és az angol nyelvi adatokat tartalmazza.
- **Futtatás**: [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) 1.22.0 (MIT, Copyright © Microsoft Corporation).
- **Betűtípusok**: Literata és IBM Plex Sans (SIL Open Font License), a Google Fonts-ról.
