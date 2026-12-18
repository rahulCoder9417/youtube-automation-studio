# Studio

A local film editor and render engine for the long YouTube films made in this project.

**The rule: never redo work that hasn't changed.** Every shot of a film is rendered once and stored under a label that says exactly what it shows. A change renders only the shots it touches. Sound is mixed on the laptop with no picture render. The film is joined without re-encoding.

This is a work in progress. The build plan is in [PLAN.md](PLAN.md).

## Commands

```bash
bin/studio film <film> [--part N]      # render what changed (cloud), mix the sound, join on the laptop
bin/studio render <film> [--part N]    # only render what changed
bin/studio sound <film>                # only mix the sound (no render, $0)
bin/studio where <film> 3:20           # which part and shot is at that film time
bin/studio prove <film> --part N       # check that joined pieces match a direct render, frame by frame
bin/studio spent                       # what the cloud has cost so far (estimate)
bin/studio stop                        # stop any studio machines still running in the cloud
```

A film is a small file in `films/` that points at the film's own folder (shot lists, design code, voice, media).

## How it works

- **One piece per shot.** Each shot is rendered on its own, starting at its own frame 0, so a shot that only moved in time looks the same. A shot longer than 8 s is split.
- **A label per piece:** a hash of the shot's data and length, the bytes of its pictures and clips, the code of its design (only the files that design imports), the film's look and fonts, and the render settings. Where the shot sits in the film is not part of it.
- **Pieces are kept** on Modal (volume `studio-pieces`) and never deleted in normal runs. Only missing labels are rendered, on 2-core machines (a Remotion render uses 1–2 cores whatever it gets, so bigger machines only cost more).
- **The laptop keeps a copy** of the pieces it needs (`.tmp/pieces/`), downloads only the missing ones, and joins the film itself by stream copy (no re-encode).
- **Sound is separate.** The film's own mixer runs on the laptop, then the studio levels each part to -14 LUFS. A sound change never renders a picture.

## Measured on the test film (part 1 of Jestermaxxing, 58 s, 32 shots)

| Change | Pieces rendered | Time to a new part file | Cloud cost |
|---|---|---|---|
| First render of the part | 32 | about 1.5 min + download | about $0.02 |
| One on-screen word | 1 | 50 s | about $0.001 |
| Move one cut by 3 frames | 2 | 43 s | about $0.001 |
| Music 4 dB quieter | 0 | 11 s | $0 |
| Undo any of these | 0 | 8 s (the file is byte-identical to before) | $0 |

Joins are frame-exact: a direct render of 300 frames across 6 cuts matches the joined pieces at every frame (full-size PSNR 41.5 dB or more, which is encoder noise only).

## Set-up (once)

```bash
scripts/setup.sh
```

This turns on the commit guard (below) and installs the packages.

## What never goes in git

The repo may be public. So:

- No videos, photos, sound or fonts. Media stays on disk (and on the server), and films point to it by path.
- No `.env` files, keys or passwords.
- No server addresses, logins, account names or email addresses.

`scripts/check_commit.sh` runs before every commit and refuses files that break these rules. Run `scripts/check_commit.sh --all` to check everything git tracks. Private words to block (server address, emails, account names) go in `.git/info/forbidden`, which is never committed.
