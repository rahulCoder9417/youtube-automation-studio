"""Compare two videos frame by frame at chosen frames.

  python3 compare.py <a.mp4> <a first frame> <b.mp4> <b first frame> <frames, comma separated> [--sharp]

Frame k means frame (first + k) of each video. Prints JSON {k: psnr in dB}. By default frames are made small and
blurred first, so film grain does not count and only real picture differences do (a wrong shot, a wrong word,
a shifted cut). --sharp compares at full size (for two renders of the very same pixels).
Two pictures of the same shot score about 40 dB or more blurred; a different shot scores far lower (under 25).
"""
import json
import subprocess
import sys

import numpy as np


def ranges(ns):
    out = []
    for n in sorted(set(ns)):
        if out and n == out[-1][1] + 1:
            out[-1][1] = n
        else:
            out.append([n, n])
    return out


def reader(path, first, ks, sharp):
    """Yields (k, frame) for the wanted frames, one at a time (no big memory use)."""
    w, h = (1920, 1080) if sharp else (192, 108)
    want = sorted(set(first + k for k in ks))
    sel = '+'.join(f'between(n\\,{a}\\,{b})' for a, b in ranges(want))
    vf = f"select='{sel}',scale={w}:{h}" + ('' if sharp else ',gblur=sigma=1.5') + ',format=gray'
    p = subprocess.Popen(['ffmpeg', '-v', 'error', '-nostdin', '-i', path, '-vf', vf, '-fps_mode', 'passthrough', '-f', 'rawvideo', '-'],
                         stdout=subprocess.PIPE)
    size = w * h
    for n in want:
        buf = p.stdout.read(size)
        if len(buf) < size:
            raise SystemExit(f'{path}: ran out of frames at {n} (is the video shorter?)')
        yield n - first, np.frombuffer(buf, np.uint8).astype(np.float32)
    p.stdout.close()
    p.wait()


def psnr(x, y):
    m = float(((x - y) ** 2).mean())
    return 99.0 if m == 0 else round(10 * np.log10(255 ** 2 / m), 2)


if __name__ == '__main__':
    a, a0, b, b0, ks = sys.argv[1], int(sys.argv[2]), sys.argv[3], int(sys.argv[4]), [int(k) for k in sys.argv[5].split(',')]
    sharp = '--sharp' in sys.argv
    out = {}
    for (k, x), (_, y) in zip(reader(a, a0, ks, sharp), reader(b, b0, ks, sharp)):
        out[k] = psnr(x, y)
    print(json.dumps(out))
