#!/usr/bin/env bash
# Guard: refuses a commit that would put media, big files, keys or private details in git.
# The GitHub repo may be public, so this runs before every commit (hooks/pre-commit).
#   scripts/check_commit.sh          check the files staged for the next commit
#   scripts/check_commit.sh --all    check every file git tracks now
# Private words (server address, emails, account names) live in .git/info/forbidden, one per line.
# That file is never committed; scripts/setup.sh explains how to fill it.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
exec python3 - "$@" <<'PY'
import collections, math, re, subprocess, sys
from pathlib import Path

ALL = '--all' in sys.argv
MAX = 5 * 1024 * 1024
MEDIA = re.compile(r'\.(mp4|mov|webm|mkv|avi|m4v|wav|mp3|flac|aac|m4a|ogg|opus|jpe?g|png|webp|gif|bmp|tiff?|heic|psd|ttf|otf|woff2?)$', re.I)
SECRET_NAME = re.compile(r'(^|/)(\.env(\..*)?|.*\.pem|.*\.key|id_rsa.*|id_ed25519.*|credentials.*\.json|\.modal\.toml)$', re.I)
LOCK = re.compile(r'(^|/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|uv\.lock)$')
RULES = [
    ('an API key (sk-...)', re.compile(r'\bsk-[A-Za-z0-9_-]{16,}')),
    ('a key or password with a value', re.compile(r'(api[_-]?key|secret|passwd|password|token)["\']?\s*[:=]\s*["\']?[A-Za-z0-9_\-/+]{16,}', re.I)),
    ('a private key block', re.compile(r'-----BEGIN [A-Z ]*PRIVATE KEY-----')),
    ('a long hex token', re.compile(r'\b[0-9a-f]{40,}\b', re.I)),
    ('an email address', re.compile(r'[A-Za-z0-9._%+-]+@(?!anthropic\.com\b|example\.(com|org)\b)[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[a-z]{2,}\b')),
    ('an IP address', re.compile(r'\b(?!127\.0\.0\.1\b|0\.0\.0\.0\b)(\d{1,3}\.){3}\d{1,3}\b')),
    ('an ssh login (user@host)', re.compile(r'\bssh\s+(-\S+\s+)*[a-z_][a-z0-9_-]*@[A-Za-z0-9.-]+')),
]
TOKEN = re.compile(r'[A-Za-z0-9+/_=-]{32,}')


def random_token(line):
    """A long run of letters and digits that looks random (a key), not a word, path or name."""
    for m in TOKEN.finditer(line):
        t = m.group()
        if not (re.search(r'[A-Z]', t) and re.search(r'[a-z]', t) and re.search(r'[0-9]', t)):
            continue
        c = collections.Counter(t)
        if -sum(v / len(t) * math.log2(v / len(t)) for v in c.values()) >= 4.5:
            return True
    return False


forbidden_file = Path('.git/info/forbidden')
words = [w.strip() for w in forbidden_file.read_text().splitlines() if w.strip()] if forbidden_file.exists() else []

git = lambda *a: subprocess.run(['git', *a], capture_output=True, check=True).stdout
if ALL:
    files = git('ls-files', '-z').decode().split('\0')
    read = lambda f: Path(f).read_bytes()
else:
    files = git('diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z').decode().split('\0')
    read = lambda f: git('show', f':{f}')
files = [f for f in files if f]

bad = []
for f in files:
    data = read(f)
    if len(data) > MAX:
        bad.append(f'{f}: {len(data) / 1e6:.1f} MB, over the 5 MB limit')
        continue
    if MEDIA.search(f):
        bad.append(f'{f}: media file (videos, pictures, sound and fonts stay out of git)')
        continue
    if SECRET_NAME.search(f):
        bad.append(f'{f}: looks like a secrets file')
        continue
    if b'\0' in data[:8000]:
        bad.append(f'{f}: binary file')
        continue
    text = data.decode('utf-8', 'replace')
    low = text.lower()
    for w in words:
        if w.lower() in low:
            line = low[:low.index(w.lower())].count('\n') + 1
            bad.append(f'{f}:{line}: contains a private word from .git/info/forbidden')
    if LOCK.search(f):
        continue
    for i, line in enumerate(text.splitlines(), 1):
        if 'guard: allow' in line:
            continue
        for what, rx in RULES:
            if rx.search(line):
                bad.append(f'{f}:{i}: looks like {what}')
        if random_token(line):
            bad.append(f'{f}:{i}: looks like a key (a long random token)')

if bad:
    print('COMMIT REFUSED by scripts/check_commit.sh:', *sorted(set(bad)), sep='\n  ')
    print('Fix these, or for a false alarm put the words "guard: allow" in a comment on that line.')
    sys.exit(1)
print(f'guard: {len(files)} file(s) checked, nothing private found' + ('' if words else ' (warning: .git/info/forbidden is missing)'))
PY
