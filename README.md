# Studio

A local film editor and render engine for the long YouTube films made in this project.

**The rule: never redo work that hasn't changed.** Every shot of a film is rendered once and stored under a label that says exactly what it shows. A change renders only the shots it touches. Sound is mixed on the laptop with no picture render. The film is joined without re-encoding.

The build plan it was made from is in [PLAN.md](PLAN.md).

## Commands

```bash
bin/studio edit <film>                 # open the editor at http://localhost:4321
bin/studio film <film> [--part N]      # render what changed (cloud), mix the sound, join on the laptop
bin/studio render <film> [--part N]    # only render what changed
bin/studio sound <film>                # only mix the sound (no render, $0)
bin/studio where <film> 3:20           # which part and shot is at that film time
bin/studio prove <film> --part N       # check that joined pieces match a direct render, frame by frame
bin/studio check <film> <file.mp4>     # pace and colour, loudness, decode errors (also run after "film")
bin/studio description <film>          # the YouTube description, after a whole-film join
bin/studio spent                       # what the cloud has cost so far (estimate)
bin/studio stop                        # stop any studio machines still running in the cloud
```

A film is a small file in `films/` that points at the film's own folder (shot lists, design code, voice, media).

## The editor

`bin/studio edit jestermaxxing`, then open http://localhost:4321.

- **Preview:** the film's own shot designs drawn live at half size, with each part's mixed sound. "film look" turns grain and grade on or off (off is lighter on a weak laptop).
- **Timeline:** the whole film: parts, shots (with a picture once the piece is on the laptop), the voice and its words, music and sound effects. Wheel to zoom, shift + wheel to scroll, click to jump, or type a time like `3:20` in the box.
- **A shot:** click it to change its design, words on screen, cut point, picture or clip, sound effects, the music level under it and the scene's pause; split, merge or delete it. Drag a shot's left edge to move its cut: it snaps 0.1 s before a word (hold Alt to place it freely).
- **Every change is written into the film's shot list** (`parts/partN.ts`), touching only the changed value, so Claude and the editor edit the same files. A change made in the file outside the editor shows up in the page within seconds.
- **Undo/redo** (Ctrl+Z, Ctrl+Shift+Z) put the file back exactly.
- **Render changes** renders only the shots marked as changed (for this part or the whole film), shows the cost, then "Watch the real render" plays the real file.
- **Checks** run by themselves after every render and open in the Checks tab: pace and colour (the film's `film_check.py`: about 3–4 s per picture, at most ~20% black-and-white), loudness (-14 LUFS, peak -1 dBFS or lower), decode errors, and the middle and last frame of every shot that was rendered.
- **Footage tab:** every clip and picture with its licence (read from the film's `ASSETS*.md` files) and how often it is used; files with no licence line are listed in red. "use as a" puts one into the selected shot.
- **Add a clip from a link** (archive.org item page, Wikimedia Commons file page, or a direct .mp4/.webm link): the film's own VPS helper cuts just that piece (the full film is never downloaded to the laptop), the laptop gives it the film's look (`clip_lib.sh`), and the licence line is written into the film's ASSETS file at once. YouTube links are not supported yet.
- The page is served to this laptop only: it refuses other web addresses, writes from other pages, and any file in the film folder that is not media.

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
| Undo any of these | 0 | 6–8 s (the file is byte-identical to before) | $0 |
| One word, changed and rendered from the editor | 1 | 53 s | about $0.001 |

Joins are frame-exact: a direct render of 300 frames across 6 cuts matches the joined pieces at every frame (full-size PSNR 41.5 dB or more, which is encoder noise only).

## Fixing a film when someone asks in chat

1. Find the shot: `bin/studio where jestermaxxing 3:20` says the part, the shot and the file to edit (`tools/video/parts/partN.ts` in the film's folder).
2. Change only that value in the shot list (or do it in the editor). Leave the voice, the script and the meaning of shots alone.
3. `bin/studio film jestermaxxing --part N` renders only the changed shots, remixes the sound if it changed, joins `out/jestermaxxing-studio-part-N.mp4` and runs the checks. Look at the checks and at the changed shot.
4. For the whole film: `bin/studio film jestermaxxing` (writes `out/jestermaxxing-studio.mp4` and its chapters), then `bin/studio description jestermaxxing`.

Never re-render a whole film to fix one thing, and never delete the owner's films in `out/` (only the studio's own `jestermaxxing-studio*` files are replaced).

## Starting a new film

A film needs, in its own folder:
- shot designs: one file exporting a map of React components by name (Jestermaxxing: `SHOTS` in `src/shots.tsx`), a look wrapper (`Look`) and a font loader;
- shot lists `parts/partN.ts`, each exporting `part = { scenes: [{ id, shots: [{ shot, at, text, cues, clip, img, sfx }] }], music: [...] }`;
- a timeline builder that turns a shot list into frames (`render/part-N.json`), and a sound mixer (`render/part-N.wav`).

Copy `films/jestermaxxing.json` to `films/<name>.json`, change the paths, run `bin/studio plan <name>` to see the pieces, then `bin/studio edit <name>`.

## What things cost

| Work | Cloud cost | Time |
|---|---|---|
| A word, a picture or a cut in one shot | about $0.001 | under 1 min |
| Sound only (music level, sound effect) | $0 | about 10 s |
| Undo | $0 | under 10 s |
| A whole part from scratch (1 min of film) | about $0.02 | about 2 min |
| The whole film from scratch (10.5 min) | about $0.25 (estimate from part 1) | about 15 min + downloading about 2 GB once |
| Checks after a render | $0 (laptop) | about 30 s a part |
| Adding a clip from a link | $0 (VPS) | about 30 s |

`bin/studio spent` shows what the studio has spent. The Modal limit is shared with ClipCrew and is never raised.

## The VPS

- **Used for:** "Add a clip from a link". The film's own helper (`tools/video/scripts/vps_up.sh`, one container called `jester-help`, its own folder) cuts just the piece of footage needed, so a whole old film is never downloaded to the laptop. It starts when needed and removes itself after 5 hours; `vps_up.sh down` removes it sooner. ClipCrew's containers and files are never touched.
- **Not built:** a lasting footage library on the VPS (the sources stay on archive.org and Commons; only pieces are cut) and an overnight full render on the VPS (Modal does a whole film for about $0.25, so it isn't worth it now).

## Later ideas

- Upload to YouTube from the VPS (it needs the owner's YouTube account connected first).
- YouTube links in "Add a clip from a link" (the VPS helper has no YouTube downloader).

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
