"""Tesztelő hangfájlok a hangoskönyv-importhoz: ffmpeg-gel generált szinuszhangok, ID3-címkékkel (UTF-8, UTF-16, borítókép)."""
import os, subprocess, sys

OUT = sys.argv[1] if len(sys.argv) > 1 else 'tests/out/audio'
os.makedirs(OUT, exist_ok=True)


def ff(*args):
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', *args], check=True)


def tone(path, freq, secs, meta=None, v=3, cover=None, codec='libmp3lame'):
    cmd = ['-f', 'lavfi', '-i', f'sine=frequency={freq}:duration={secs}:sample_rate=22050']
    if cover:
        cmd += ['-i', cover, '-map', '0:a', '-map', '1:v', '-c:v', 'copy', '-disposition:v', 'attached_pic']
    cmd += ['-c:a', codec, '-b:a', '48k', '-ac', '1']
    for k, val in (meta or {}).items():
        cmd += ['-metadata', f'{k}={val}']
    if path.endswith('.mp3'):
        cmd += ['-id3v2_version', str(v)]
    ff(*cmd, path)


# borítókép
cover = os.path.join(OUT, 'cover.jpg')
ff('-f', 'lavfi', '-i', 'color=c=0x8a5a2b:s=320x480', '-frames:v', '1', cover)

ALBUM = 'A Mesélő próbahangoskönyve'  # ő: nem Latin-1, ezért UTF-16/UTF-8 címke kell hozzá
ART = 'Teszt Elek'
# sorrend szándékosan eltér a fájlnevektől: a sorszám dönt
tone(os.path.join(OUT, 'c.mp3'), 440, 6, {'title': 'Első fejezet: ő és ű', 'artist': ART, 'album': ALBUM, 'track': '1/3'}, v=4, cover=cover)
tone(os.path.join(OUT, 'a.mp3'), 523, 8, {'title': 'Második fejezet', 'artist': ART, 'album': ALBUM, 'track': '2/3'}, v=3)
tone(os.path.join(OUT, 'b.mp3'), 660, 5, {'title': 'Harmadik fejezet', 'artist': ART, 'album': ALBUM, 'track': '3/3'}, v=3)

# címke nélküli, természetes sorrendű fájlnevek
os.makedirs(os.path.join(OUT, 'plain'), exist_ok=True)
for n, f, d in [(10, 330, 3), (2, 392, 3), (1, 349, 3)]:
    tone(os.path.join(OUT, 'plain', f'Hangoskönyv_{n:02d}.mp3' if False else f'Fejezet {n}.mp3'), f, d)

# más formátumok
tone(os.path.join(OUT, 'beszed.ogg'), 500, 4, {'title': 'Ogg próba', 'artist': 'Vorbis Elek', 'album': 'Ogg album', 'tracknumber': '1'}, codec='libvorbis')
tone(os.path.join(OUT, 'flac-proba.flac'), 450, 3, {'title': 'Flac próba ő', 'artist': 'Flac Elek', 'album': 'Flac album'}, codec='flac', cover=cover)
tone(os.path.join(OUT, 'mp4-proba.m4a'), 480, 3, {'title': 'M4A próba ű', 'artist': 'Mp4 Elek', 'album': 'Mp4 album', 'track': '1'}, codec='aac', cover=cover)
tone(os.path.join(OUT, 'beszed.wav'), 600, 3, None, codec='pcm_s16le')
open(os.path.join(OUT, 'nem-hang.txt'), 'w').write('ez nem hangfájl')
print('kész:', sorted(os.listdir(OUT)))
