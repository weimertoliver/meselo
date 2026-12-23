"""Beszédfelismerős ellenőrzés: a felolvasott mondatokat Whisperrel visszaolvastatja, és szószintű hibaarányt számol.
Kell hozzá: pip install sherpa-onnx soundfile, és a sherpa-onnx-whisper-small modell (ASR_MODEL környezeti változó a mappára).
"""
import os, re, unicodedata
import numpy as np
import soundfile as sf
import sherpa_onnx

_rec = None

def recognizer():
    global _rec
    if _rec is None:
        d = os.environ.get('ASR_MODEL', '/home/claude/work/asr/sherpa-onnx-whisper-small')
        _rec = sherpa_onnx.OfflineRecognizer.from_whisper(
            encoder=f'{d}/small-encoder.int8.onnx', decoder=f'{d}/small-decoder.int8.onnx',
            tokens=f'{d}/small-tokens.txt', language='hu', task='transcribe', num_threads=2)
    return _rec

def norm(t):
    t = unicodedata.normalize('NFC', t.lower())
    return re.sub(r'\s+', ' ', re.sub(r'[^\w\s]', ' ', t)).strip().split()

def wer(ref, hyp):
    r, h = norm(ref), norm(hyp)
    d = list(range(len(h) + 1))
    for i in range(1, len(r) + 1):
        prev, d[0] = d[0], i
        for j in range(1, len(h) + 1):
            cur = min(d[j] + 1, d[j - 1] + 1, prev + (r[i - 1] != h[j - 1]))
            prev, d[j] = d[j], cur
    return d[len(h)] / max(1, len(r))

def transcribe(pcm, sr):
    if pcm.ndim > 1: pcm = pcm[:, 0]
    if sr != 16000:
        n = int(len(pcm) * 16000 / sr)
        pcm = np.interp(np.linspace(0, len(pcm) - 1, n), np.arange(len(pcm)), pcm).astype(np.float32)
    st = recognizer().create_stream()
    st.accept_waveform(16000, pcm.astype(np.float32))
    recognizer().decode_stream(st)
    return st.result.text.strip()

def run(out_dir, sents):
    for f in sorted(os.listdir(out_dir)):
        m = re.match(r'v0_s(\d+)\.wav$', f)
        if not m: continue
        pcm, sr = sf.read(os.path.join(out_dir, f), dtype='float32')
        ref = sents[int(m.group(1))]
        hyp = transcribe(pcm, sr)
        print(f'  WER {wer(ref, hyp):.2f}  {hyp}')
