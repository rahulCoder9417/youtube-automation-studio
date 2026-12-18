"""Sound steps of the studio. Runs on the laptop in seconds; it never touches the picture.

  python3 sound.py normalize <in.wav> <out.wav>                    loudness -14 LUFS, peaks limited (as the film's mux.py did)
  python3 sound.py film <out.m4a> <fps> <wav> <frames> [<wav> <frames> ...]
                                                                   cut each part's sound to its exact picture length,
                                                                   join, and encode once (AAC 256k)
  python3 sound.py measure <file>                                  prints {"lufs": .., "peak": ..} (true peak, dBFS)
"""
import json
import re
import subprocess
import sys
from pathlib import Path

SR = 48000


def ff(args):
    r = subprocess.run(['ffmpeg', '-hide_banner', '-nostdin', '-y', *args], capture_output=True, text=True)
    if r.returncode:
        raise SystemExit('ffmpeg failed: ' + r.stderr[-1200:])
    return r.stderr


def measure(path):
    s = ff(['-i', str(path), '-vn', '-af', 'ebur128=peak=true', '-f', 'null', '-'])
    s = s[s.rfind('Summary:'):]
    return float(re.search(r'I:\s+(-?[\d.]+) LUFS', s)[1]), float(re.search(r'Peak:\s+(-?[\d.]+) dBFS', s)[1])


def normalize(src, out):
    """Gain to -14 LUFS, then a limiter for the few peaks above the ceiling (loudnorm would pump the music bed)."""
    i, _ = measure(src)
    gain = -14 - i
    tmp = str(out) + '.part.wav'
    for _ in range(3):
        af = f'volume={gain:.2f}dB,aresample=192000,alimiter=limit={10 ** (-2.0 / 20):.4f}:level=false:attack=2:release=60,aresample={SR}'
        ff(['-i', str(src), '-af', af, '-c:a', 'pcm_s16le', tmp])
        i, _ = measure(tmp)
        if abs(i + 14) < 0.15:
            break
        gain += -14 - i
    Path(tmp).replace(out)
    return i


def film(out, fps, pairs):
    """pairs: [(wav, frames)]. Each part's sound is padded or cut to frames/fps seconds exactly, so the joins stay in sync."""
    per = SR / fps
    tmp = Path(str(out) + '.parts')
    tmp.mkdir(exist_ok=True)
    lst = []
    for k, (wav, frames) in enumerate(pairs):
        n = round(frames * per)
        w = tmp / f'{k}.wav'
        ff(['-i', wav, '-ac', '2', '-ar', str(SR), '-af', f'apad=whole_len={n},atrim=end_sample={n}', '-c:a', 'pcm_s16le', str(w)])
        lst.append("file '%s'" % str(w).replace("'", "'\\''"))
    (tmp / 'list.txt').write_text('\n'.join(lst) + '\n')
    part = str(out) + '.part.m4a'
    ff(['-f', 'concat', '-safe', '0', '-i', str(tmp / 'list.txt'), '-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart', part])
    Path(part).replace(out)
    for f in tmp.iterdir():
        f.unlink()
    tmp.rmdir()


if __name__ == '__main__':
    cmd = sys.argv[1]
    if cmd == 'normalize':
        print(json.dumps({'lufs': normalize(sys.argv[2], sys.argv[3])}))
    elif cmd == 'film':
        a = sys.argv[4:]
        film(sys.argv[2], float(sys.argv[3]), [(a[i], int(a[i + 1])) for i in range(0, len(a), 2)])
        i, p = measure(sys.argv[2])
        print(json.dumps({'lufs': i, 'peak': p}))
    elif cmd == 'measure':
        i, p = measure(sys.argv[2])
        print(json.dumps({'lufs': i, 'peak': p}))
    else:
        raise SystemExit(__doc__)
