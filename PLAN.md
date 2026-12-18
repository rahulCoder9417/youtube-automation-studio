# Studio: a local film editor where every change is fast and cheap

Plan written 2026-12-18 for the Claude session that builds it. The owner approved the idea in chat. They read **English, in short plain sentences, answer first, no jargon**.

## The goal in one line

The owner (or Claude, from chat) can change anything in a film, small or big, and get the new film back **in minutes, using as little compute as possible**. **The rule: never redo work that hasn't changed.**

| Change | Today | Goal |
|---|---|---|
| See a change (word, clip, cut) | 20–30 min, after a render | **seconds, live preview, $0** |
| Sound fix ("music too loud at 3:20") | 20–30 min | **1–2 min, $0** (no picture render) |
| One shot fixed in the real film | 20–30 min, ~$0.10–0.20 | **2–3 min, ~$0.01** |
| Whole part re-edited (pace, colour) | ~30 min+ | **~5 min, ~$0.10** |
| Whole film rebuilt | hours | **5–10 min, ~$0.70** |

## Where things are (paths have spaces: always quote them)

- Root: the folder that holds this repo, `studio/`'s parent (call it R). **Read `R/CLAUDE.md` first**: machines, money, rules.
- **This repo:** `R/studio/`, remote `git@github-personal:rahulCoder9417/youtube-automation-studio.git`, branch `main` (already linked; one "first commit" with a README).
- **The test film:** the Jestermaxxing film, ThoughtPod style. Code and data: `R/productions/jester-maxxing/thoughtpod-style/` (call it T). Finished files: `R/productions/jester-maxxing/out/`. The newest is `jestermaxxing-thoughtpod-v2.mp4` (10:30.8, 1080p, 30 fps, 18,924 frames). Its parts are `thoughtpod-part-1-v2`, `thoughtpod-part-2…5-v1`, `thoughtpod-part-6-v2` and `thoughtpod-part-7…8-v1`.
- How the film is built today (all in `T/tools/video/`, Remotion 4.0.250):
  - `parts/partN.ts`: the shot list of part N (shot type, the spoken word each cut lands on, clip or photo, on-screen words, sound effects, music cues).
  - `src/shots.tsx`, `src/lib.tsx`, `src/theme.ts`: the shared shot designs. `src/parts/partN.tsx`: designs used by one part only. `src/Root.tsx` and `src/Part.tsx` register them.
  - `scripts/build.ts` makes the timeline `T/render/part-N.json`. `scripts/mix_audio.py` mixes voice, music and effects into `T/render/part-N.wav` on the laptop.
  - `modal/render_modal.py` renders a part on Modal CPU in fixed 190-frame pieces (`CHUNK = 190`). **It deletes the pieces afterwards (line ~193, `out_vol.remove_file`)**, so nothing can be reused today.
  - `scripts/mux.py` joins pieces with the sound. `scripts/render_part.sh` renders a part with retries. `scripts/join.py` joins the parts into the film (exact frames; it fixes the 1024-sample AAC start offset). `scripts/description.py` writes the YouTube description. `scripts/film_check.py` checks pace and black-and-white share.
  - Footage is downloaded on the VPS with `scripts/vps_up.sh` and `scripts/fetch_film.sh`, then cut with `scripts/prep_clips*.sh` and `clip_lib.sh`.
- Voice: `T/voice/` (Sarvam TTS, one wav per scene, `words.json` word times), tools in `T/tools/voice/`.
- Media: `T/assets/` (clips ~1 GB, images, music, sfx, fonts). Licences: `T/ASSETS.md`, `T/ASSETS.part-N.md`.
- Style rules: `R/productions/STYLE-THOUGHTPOD.md`, `T/BRIEF-PARTS.md`.
- **Read before designing:** `R/productions/EDITOR-IN-CLIPCREW.md`. It explains why ClipCrew's editor doesn't fit and what to reuse. Reuse means copying code from `R/../3_ai_clipper/frontend/src/components/timeline/` (zoomable timeline) and `draft-history.ts` (undo). **Never change anything in `3_ai_clipper`.**

## Decisions already made

1. **A local app on the laptop**, in this repo. Not inside ClipCrew.
2. **Which machine does what:**
   - **Laptop:** the editor page, live preview, sound mixing, joining the film. Nothing heavy.
   - **Modal:** rendering only the changed pieces, many at once.
   - **VPS:** downloading and cutting footage, the footage library, and optional free overnight renders.
3. **Films are data; the studio is the engine.** The studio must work for future films too, not only this one.
4. **What goes in git:** code and each film's edit files (shot lists, script, design code, licence notes).
5. **What never goes in git:**
   - Videos, photos, audio, fonts.
   - `.env` files and any key.
   - `node_modules`, `.tmp`, `out`.

   Media stays on disk or the VPS, and the films point to it by path.

## Build steps (commit and push after each step that passes its check)

### Step 0: repo set-up (~20 min)
- `.gitignore` for every item in decision 5, plus `*.mp4 *.mov *.webm *.wav *.mp3 *.flac *.jpg *.jpeg *.png *.webp *.ttf *.otf`.
- Add a guard script that every commit runs (a git pre-commit hook and `scripts/check_commit.sh`). It refuses files over 5 MB, media files, `.env*`, and text that looks like a key (`sk-`, `api_key=`, long base64/hex tokens).
- **The GitHub repo is currently PUBLIC.** The owner has been told and may make it private. Until they do, be extra careful: no secrets, no media, and nothing from `R/CLAUDE.md` about servers. Never put the VPS address, SSH details, Modal workspace names or the owner's email into the repo; refer to `R/CLAUDE.md` and the memory files instead.
- `README.md`: what the studio is, plus how to start it. `CLAUDE.md`: how a Claude session uses it.

### Step 1: fast render engine (~1.5–2 h). This is the biggest win.
- **One piece per shot**, not fixed 190-frame blocks. Split a shot longer than ~8 s into several pieces. A cut never falls inside a piece, and every piece starts on a keyframe.
- **Every piece gets a label that says exactly what it shows.** The label is a hash of:
  - the shot's data and its length in frames;
  - the hashes of the files it uses;
  - the shot-design code it uses;
  - the render settings and an engine version.
- **A shot that only moved earlier or later must keep its label.** So anything that depends on the absolute frame number must depend on the frame within the shot instead: film grain, flicker, random seeds. Anything drawn across a cut must belong to one piece group.
- **Keep the pieces.** Store them on a Modal volume under their label and never delete them in normal runs. The laptop keeps only what it needs. **The laptop has only ~4.3 GB of free disk.** Don't copy the media; read it in place.
- **Render only the missing labels**, in parallel on Modal (profile `clipcrew`; read `render_modal.py` for the current set-up, image and cost per container).
- **Sound is separate.** Mixing on the laptop (`mix_audio.py`) never triggers a picture render. Join the picture and sound with stream copy, without re-encoding the picture.
- **Every piece is encoded with the same settings**, so the film is joined by stream copy (about 1 minute for 10 minutes of film). Prove the joins are frame-exact: compare frames on both sides of each join against a direct render.
- **Commands** (names may differ): `studio render <film> [--part N]` and `studio film <film>`. Both print pieces reused / rendered, the time taken and the Modal cost.
- **Check:**
  1. Render the Jestermaxxing film once through the studio. This fills the store, at about $0.70. The output must look the same as `jestermaxxing-thoughtpod-v2.mp4`: compare frames at the middle of every shot.
  2. Change one on-screen word: only one piece renders, and the film is ready in under 5 min for under $0.05.
  3. Move one cut by a few frames: only the 2 shots touching it render.
  4. Change the music volume: $0, under 2 min.
  5. Undo each change.

  Do not hand over a test film with a changed word.

### Step 2: the editor page (~2–3 h)
- `studio edit <film>` opens a page at `http://localhost:<port>`.
- **Preview:** a Remotion Player using the same shot designs, at half size (the laptop is weak), with the part's sound playing in sync. Remotion's picture has no sound, so play `part-N.wav` alongside it.
- **Timeline:**
  - The whole film, with the parts as sections and shot thumbnails.
  - The voice waveform with words.
  - Music lanes and sound-effect marks.
  - Zoom. A box where you can type a film time ("3:20") and jump to it.
- **Shot panel:**
  - Shot type, on-screen words, clip or photo (picked from the film's library).
  - Cut point: drag it on the waveform and it snaps to a word.
  - Hold length, sound effects, music volume at that point.
  - Delete, merge or split a shot. Undo and redo.
- **Saving writes the same files Claude edits** (the film's shot lists). A change made in the editor and a change asked for in chat are the same thing. The page reloads when the files change on disk.
- **"Render changes" button:** runs Step 1, shows progress, pieces reused/rendered and the cost, then plays the real rendered result.
- Check it in the browser (Claude in Chrome on localhost): open, play, jump to 3:20, change a word, see it at once, render, see the real piece, undo.

### Step 3: footage, checks, credits (~2 h)
- **Footage panel:**
  - The film's clips and photos as thumbnails, each with its licence.
  - "Add from link" (archive.org, Wikimedia Commons, Pexels and similar, YouTube; start and length). The VPS downloads and cuts it with the existing scripts (`vps_up.sh`, `fetch_film.sh`). The licence goes into the film's ASSETS file automatically.
- **Checks after every render, shown in the editor:**
  - `film_check.py`: pace about 3–4 s per picture, black-and-white at most ~20%.
  - Loudness of about -14 LUFS, peak at -1 dBFS or below.
  - No decode errors.
  - Pictures from the middle and end of each changed shot.
- **Description:** made from the film's chapters and asset list (`description.py`).

### Step 4: VPS (only what's useful, ~1 h)
- The footage library lives on the VPS. The laptop keeps only the cut clips it needs.
- Optional: a free overnight full render in a capped Docker container on the VPS.
- **Never touch ClipCrew's containers or files**; use your own container and remove it when done (see `R/CLAUDE.md` and `vps_up.sh down`).
- Not in this build: uploading to YouTube from the VPS (it needs the owner's YouTube account connected). Write it in the README as a later idea.

### Step 5: teach future sessions (required)
- `studio/CLAUDE.md` and `README.md`:
  - How to start the editor.
  - How to make a fix asked for in chat: film time to part and shot, edit, render changes, join, check.
  - How to start a **new** film with the studio.
  - What each step costs.
- `R/CLAUDE.md`:
  - Add `studio/` to the folder table.
  - In the Jestermaxxing section, replace the "To change something: … render_part.sh … join.py" instructions with "use the studio" and the command.
- `R/productions/STYLE-THOUGHTPOD.md`: tools section points to the studio.
- Memory (the Claude memory folder of the R project; read its `MEMORY.md` and the format of the files in it first):
  - Write `film-studio.md` (type `project`): what it is, where it is, the commands, the costs, and the rule "fix films through the studio, not by full re-renders".
  - Add one line for it in `MEMORY.md`.
  - Update `jester-maxxing-video.md`.
  - The memory folder is outside the repo; never commit it.
- Keep `T/tools/video/scripts/render_part.sh` and `join.py` working until the studio has proved itself on the test film.

## Rules

- **Git:** small commits with clear messages (what and why). End commit messages with the attribution lines your session gives you. **Push to `main` after each step that passes its check (the owner asked for this on 2026-12-18).** Never force-push. Never commit secrets or media; the guard script must pass.
- **Laptop:** weak (8 cores, 7.5 GB RAM, no GPU, `/tmp` is RAM) and **only ~4.3 GB free disk**. One heavy job at a time. No full renders on the laptop. IPv6 is broken: `curl -4`, `yt-dlp --force-ipv4`. Ask the owner before deleting any film or part in `out/`.
- **Modal:** free $30/month credit shared with ClipCrew (about $11 used so far this month). **Never raise the spend limit or suggest it.** The budget for this whole build is **about $2**, and that includes the one full test render (~$0.70). Leave nothing running.
- **Secrets:** `T/.env` holds the Sarvam key. Never print it, never copy it, never commit it.
- **The film must stay safe:** don't change the voice, the script or the meaning of any shot. Content rules are in `R/CLAUDE.md` (sourced claims, licences, Samay Raina wording).
- **ClipCrew** (`R/../3_ai_clipper`): read and copy code only; change nothing there.

## Hand-over to the owner (at the end)

Short, plain English, answer first:
- How to open the editor (one command).
- Real numbers measured on the test film: time and cost of a word change, a cut move, a sound fix and a full render.
- What was pushed (commits).
- What was not checked.
