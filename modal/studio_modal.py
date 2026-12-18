"""The studio's cloud side (Modal). Pieces are kept forever under their label; only missing ones are rendered.

Volumes (all created on first use):
  studio-pieces   /<label>.mp4 (one per shot slice), audio/<hash>.m4a, films/<name>.mp4
  studio-media    /<sha1>      every picture, clip and font a film uses, stored once by content
  studio-bundles  /<key>/      the film's code bundle (no media)

Called by the studio (src/remote.ts), never by hand:
  python studio_modal.py have     <req.json>   which labels are stored
  python studio_modal.py render   <req.json>   upload bundle + media, render the missing pieces in parallel
  python studio_modal.py assemble <req.json>   join pieces + sound into a film on Modal (stream copy, no re-encode)
  python studio_modal.py fetch    <req.json>   download stored files (pieces or a film) to the laptop
  python studio_modal.py drop     <req.json>   delete stored files (old films)
  python studio_modal.py sizes    <req.json>   sizes of stored pieces
  python studio_modal.py stop     <req.json>   stop any studio app still running in the cloud
Progress goes to stdout as lines starting with "@@" followed by JSON.
"""
import json
import os
import resource
import shutil
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import modal

if not os.environ.get("MODAL_TASK_ID"):  # laptop only
    import signal
    import socket
    _gai = socket.getaddrinfo   # IPv6 is broken here, force IPv4
    socket.getaddrinfo = lambda host, port, family=0, *a, **k: _gai(host, port, socket.AF_INET, *a, **k)

    def _stop(*_):
        raise KeyboardInterrupt   # leaves `with app.run()`, which stops the cloud machines at once
    signal.signal(signal.SIGTERM, _stop)
    signal.signal(signal.SIGHUP, _stop)

HERE = Path(__file__).resolve().parent
# Measured 2026-12-18: a Remotion render uses about 1-2 cores whatever it gets, so 2-core machines are 4x cheaper per frame than 8.
CORES = int(os.environ.get('STUDIO_CORES', 2))     # physical cores per render container
MEM = int(os.environ.get('STUDIO_MEM', 3072))
# Modal's list prices: per physical core-second and per GiB-second. Containers also idle for SCALEDOWN s after work.
CORE_S, GIB_S, SCALEDOWN = 0.0000131, 0.00000222, 5

CHROME_LIBS = [
    'ffmpeg', 'ca-certificates', 'curl', 'libnss3', 'libnspr4', 'libgbm1', 'libasound2', 'libatk1.0-0',
    'libatk-bridge2.0-0', 'libxkbcommon0', 'libxrandr2', 'libxdamage1', 'libxcomposite1', 'libxfixes3',
    'libxext6', 'libx11-6', 'libxcb1', 'libpango-1.0-0', 'libcairo2', 'libcups2', 'libdbus-1-3', 'libdrm2',
    'libexpat1', 'libglib2.0-0', 'libatspi2.0-0', 'fonts-liberation', 'fonts-noto-color-emoji',
]
# Same layers as the film's own render image, so Modal reuses the cached image.
image = (
    modal.Image.from_registry('node:22-bookworm-slim', add_python='3.11')
    .apt_install(*CHROME_LIBS)
    .run_commands('npm install -g pnpm@10.33.0')
    .workdir('/app')
    .add_local_file(str(HERE / 'image-package.json'), '/app/package.json', copy=True)
    .add_local_file(str(HERE / 'pnpm-lock.yaml'), '/app/pnpm-lock.yaml', copy=True)
    .run_commands('cd /app && pnpm install --frozen-lockfile && npx remotion browser ensure')
    .add_local_file(str(HERE / 'render-pieces.mjs'), '/app/render-pieces.mjs')
)

app = modal.App('studio-render', image=image)
pieces_vol = modal.Volume.from_name('studio-pieces', create_if_missing=True, version=2)
media_vol = modal.Volume.from_name('studio-media', create_if_missing=True, version=2)
bundle_vol = modal.Volume.from_name('studio-bundles', create_if_missing=True, version=2)


def frames_of(f):
    r = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v', '-count_packets', '-show_entries', 'stream=nb_read_packets',
                        '-of', 'csv=p=0', f], capture_output=True, text=True)
    return int(r.stdout.strip() or 0)


@app.function(cpu=float(CORES), memory=MEM, timeout=1500, max_containers=20, retries=1, scaledown_window=SCALEDOWN,
              volumes={'/pieces': pieces_vol, '/media': media_vol, '/bundles': bundle_vol})
def render_pieces(job: dict) -> dict:
    t0 = time.time()
    b = f'/tmp/b-{job["bundle"]}'
    if not os.path.exists(f'{b}/index.html'):
        bundle_vol.reload()
        shutil.copytree(f'/bundles/{job["bundle"]}', b, dirs_exist_ok=True)
    media_vol.reload()
    for p in job['pieces']:
        for rel, h in {**job['always'], **p['media']}.items():
            dst = f'{b}/public/{rel}'
            if not os.path.exists(dst):
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                shutil.copyfile(f'/media/{h}', dst)
    os.makedirs('/tmp/out', exist_ok=True)
    spec = {'serveUrl': b, 'cores': job['cores'], 'outDir': '/tmp/out', 'settings': job['settings'],
            'pieces': [{k: p[k] for k in ('label', 'shot', 'from', 'to', 'comp', 'props') if k in p} for p in job['pieces']]}
    Path('/tmp/job.json').write_text(json.dumps(spec))
    t1 = time.time()
    proc = subprocess.Popen(['node', '/app/render-pieces.mjs', '/tmp/job.json'], cwd='/app', stdout=subprocess.PIPE, text=True)
    done, info = [], {}
    for line in proc.stdout:
        try:
            o = json.loads(line)
        except ValueError:
            continue
        if o.get('done'):
            info = o
            continue
        f = f'/tmp/out/{o["label"]}.mp4'
        got = frames_of(f)
        if got != o['frames']:
            raise RuntimeError(f'piece {o["label"]}: {got} frames, expected {o["frames"]}')
        shutil.copyfile(f, f'/pieces/{o["label"]}.mp4')
        os.remove(f)
        done.append(o)
    if proc.wait() != 0:
        raise RuntimeError(f'render failed, exit {proc.returncode}')
    pieces_vol.commit()
    ru = resource.getrusage(resource.RUSAGE_CHILDREN)     # CPU really used by node, Chrome and ffmpeg (hardware threads)
    return {'job': job['idx'], 'pieces': done, 'setup_s': t1 - t0, 'browser_s': info.get('browser_s', 0), 'total_s': time.time() - t0,
            'cpu_s': ru.ru_utime + ru.ru_stime}


@app.function(cpu=2.0, memory=4096, timeout=1800, scaledown_window=SCALEDOWN, volumes={'/pieces': pieces_vol})
def assemble(req: dict) -> dict:
    """Join pieces in order and add the sound, all by stream copy (nothing is re-encoded)."""
    t0 = time.time()
    pieces_vol.reload()
    missing = [l for l in req['labels'] if not os.path.exists(f'/pieces/{l}.mp4')]
    if missing:
        raise RuntimeError(f'{len(missing)} pieces are not stored, first: {missing[:3]}')
    lst = Path('/tmp/list.txt')
    lst.write_text(''.join(f"file '/pieces/{l}.mp4'\n" for l in req['labels']))
    out = '/tmp/film.mp4'
    cmd = ['ffmpeg', '-nostdin', '-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', str(lst)]
    if req.get('audio'):
        cmd += ['-i', f'/pieces/{req["audio"]}', '-map', '0:v', '-map', '1:a']
    cmd += ['-c', 'copy', '-video_track_timescale', '15360', '-movflags', '+faststart', out]
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode:
        raise RuntimeError('ffmpeg failed: ' + r.stderr[-1500:])
    frames = frames_of(out)
    dst = f'/pieces/{req["out"]}'
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    shutil.copyfile(out, dst)
    pieces_vol.commit()
    return {'frames': frames, 'bytes': os.path.getsize(out), 'seconds': time.time() - t0}


# ----------------------------------------------------------------------------- laptop side

def emit(**o):
    print('@@' + json.dumps(o), flush=True)


def retry(fn, what, tries=6):
    for i in range(tries):
        try:
            return fn()
        except Exception as e:  # network drops at home are common
            if i == tries - 1:
                raise
            emit(event='retry', what=what, error=f'{type(e).__name__}: {str(e)[:160]}')
            time.sleep(2 + 3 * i)


def names(vol, folder='/'):
    try:
        return {Path(e.path).name for e in vol.listdir(folder)}
    except Exception:
        return set()


def cost(container_s, cores=CORES, mem_gib=MEM / 1024):
    return container_s * (cores * CORE_S + mem_gib * GIB_S)


def cmd_have(req):
    have = names(pieces_vol)
    emit(event='result', have=[l for l in req['labels'] if f'{l}.mp4' in have])


def upload_media(media: dict):
    """media: {sha1: absolute path}. Uploads the files the store does not have yet."""
    have = names(media_vol)
    todo = {h: p for h, p in media.items() if h not in have}
    if not todo:
        return 0, 0
    size = sum(os.path.getsize(p) for p in todo.values())
    emit(event='upload', what='media', files=len(todo), mb=round(size / 1e6, 1))

    def up():
        with media_vol.batch_upload(force=True) as b:
            for h, p in todo.items():
                b.put_file(p, f'/{h}')
    retry(up, 'upload media')
    return len(todo), size


def upload_bundle(key, folder):
    if 'index.html' in names(bundle_vol, f'/{key}'):
        return False
    emit(event='upload', what='bundle', key=key)

    def up():
        with bundle_vol.batch_upload(force=True) as b:
            b.put_directory(folder, f'/{key}')
    retry(up, 'upload bundle')
    return True


def cmd_render(req):
    t0 = time.time()
    upload_bundle(req['bundle'], req['bundleDir'])
    n_media, media_bytes = upload_media(req['media'])
    pieces = req['pieces']
    have = names(pieces_vol)
    pieces = [p for p in pieces if f'{p["label"]}.mp4' not in have]
    if not pieces:
        emit(event='result', rendered=0, container_s=0, cost=0, seconds=time.time() - t0)
        return
    # jobs of about `target` frames each, in film order (neighbouring shots share clips and pictures)
    target = req.get('jobFrames', 200)
    jobs, cur, n = [], [], 0
    for p in pieces:
        if cur and n + p['frames'] > target:
            jobs.append(cur)
            cur, n = [], 0
        cur.append(p)
        n += p['frames']
    if cur:
        jobs.append(cur)
    specs = [{'idx': i, 'cores': CORES, 'bundle': req['bundle'], 'always': req['always'], 'settings': req['settings'], 'pieces': j} for i, j in enumerate(jobs)]
    emit(event='start', pieces=len(pieces), jobs=len(jobs), frames=sum(p['frames'] for p in pieces), uploaded_media=n_media,
         uploaded_mb=round(media_bytes / 1e6, 1), setup_s=round(time.time() - t0, 1))
    container_s, billed_core_s, done, errors = 0.0, 0.0, 0, []
    with modal.enable_output() if req.get('verbose') else _null():
        with app.run():
            for st in render_pieces.map(specs, order_outputs=False, return_exceptions=True):
                if isinstance(st, Exception):
                    errors.append(f'{type(st).__name__}: {str(st)[:300]}')
                    emit(event='error', error=errors[-1])
                    continue
                container_s += st['total_s'] + SCALEDOWN
                # billed: the cores reserved, or the cores really used if more (1 physical core = 2 hardware threads)
                billed_core_s += max(CORES * (st['total_s'] + SCALEDOWN), st['cpu_s'] / 2)
                done += len(st['pieces'])
                emit(event='job', job=st['job'], pieces=st['pieces'], total_s=round(st['total_s'], 1), setup_s=round(st['setup_s'], 1),
                     browser_s=st['browser_s'], cpu_s=round(st['cpu_s']), done=done, of=len(pieces))
    price = billed_core_s * CORE_S + container_s * MEM / 1024 * GIB_S
    emit(event='result', rendered=done, failed=len(pieces) - done, errors=errors, container_s=round(container_s),
         core_s=round(billed_core_s), cost=round(price, 4), seconds=round(time.time() - t0, 1))


class _null:
    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def cmd_assemble(req):
    t0 = time.time()
    if req.get('audioFile'):
        if req['audio'].split('/')[-1] not in names(pieces_vol, '/audio'):
            emit(event='upload', what='sound', mb=round(os.path.getsize(req['audioFile']) / 1e6, 1))

            def up():
                with pieces_vol.batch_upload(force=True) as b:
                    b.put_file(req['audioFile'], f'/{req["audio"]}')
            retry(up, 'upload sound')
    with app.run():
        st = assemble.remote({'labels': req['labels'], 'audio': req.get('audio'), 'out': req['out']})
    emit(event='result', **st, cost=round(cost(st['seconds'] + SCALEDOWN, 2, 4), 4), total_s=round(time.time() - t0, 1))


def cmd_fetch(req):
    """req: {files: [[remote path, local path]], parallel: n}. Each file goes to <local>.part first, then is renamed."""
    t0 = time.time()
    got = {'bytes': 0, 'files': 0}
    last = [time.time()]

    def one(pair):
        remote, local = pair
        dest = Path(local)
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_name(dest.name + '.part')

        def go():
            n = 0
            with open(tmp, 'wb') as f:
                for chunk in pieces_vol.read_file(remote):
                    f.write(chunk)
                    n += len(chunk)
                    got['bytes'] += len(chunk)
                    if time.time() - last[0] > 3:
                        last[0] = time.time()
                        emit(event='progress', files=got['files'], of=len(req['files']), mb=round(got['bytes'] / 1e6, 1),
                             mbps=round(got['bytes'] / 1e6 / (time.time() - t0), 2))
            return n
        n = retry(go, f'download {remote}')
        tmp.replace(dest)
        got['files'] += 1
        return n
    with ThreadPoolExecutor(req.get('parallel', 6)) as ex:
        total = sum(ex.map(one, req['files']))
    dt = time.time() - t0
    emit(event='result', files=len(req['files']), mb=round(total / 1e6, 1), seconds=round(dt, 1), mbps=round(total / 1e6 / max(dt, 0.001), 2))


def cmd_sizes(req):
    """Sizes of stored pieces: req {labels}."""
    sizes = {}
    for e in pieces_vol.listdir('/'):
        name = Path(e.path).name
        if name.endswith('.mp4'):
            sizes[name[:-4]] = e.size
    emit(event='result', sizes={l: sizes[l] for l in req['labels'] if l in sizes})


def cmd_stop(req):
    """Stop every running studio app (e.g. after the laptop command was killed)."""
    cli = [sys.executable, '-m', 'modal', 'app']
    r = subprocess.run([*cli, 'list', '--json'], capture_output=True, text=True)
    apps = [a for a in json.loads(r.stdout or '[]') if a.get('description') == app.name and a.get('state') not in ('stopped', 'deployed')]
    for a in apps:
        subprocess.run([*cli, 'stop', '-y', a['app_id']], capture_output=True)
    emit(event='result', stopped=[a['app_id'] for a in apps])


def cmd_drop(req):
    for p in req['files']:
        try:
            pieces_vol.remove_file(p)
        except Exception:
            pass
    emit(event='result', dropped=len(req['files']))


if __name__ == '__main__':
    cmd, req_file = sys.argv[1], sys.argv[2]
    req = json.loads(Path(req_file).read_text())
    {'have': cmd_have, 'render': cmd_render, 'assemble': cmd_assemble, 'fetch': cmd_fetch, 'drop': cmd_drop, 'sizes': cmd_sizes,
     'stop': cmd_stop}[cmd](req)
