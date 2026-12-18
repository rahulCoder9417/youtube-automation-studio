/* The two big jobs: render the missing pieces, and make the film (pieces + sound, joined without re-encoding). */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { SETTINGS, type Film, TMP, tmp } from "./config.ts";
import { fileHash, sha } from "./hash.ts";
import { bundleFilm } from "./bundle.ts";
import { type Piece, type Plan, plan } from "./plan.ts";
import { type Event, modal } from "./remote.ts";
import { filmSound } from "./sound.ts";

export type Log = (s: string) => void;
const COSTS = () => tmp("costs.jsonl");

const record = (what: string, film: string, o: object) =>
  fs.appendFileSync(COSTS(), JSON.stringify({ at: new Date().toISOString(), what, film, ...o }) + "\n");

export const spent = () => {
  if (!fs.existsSync(COSTS())) return { total: 0, lines: [] as any[] };
  const lines = fs.readFileSync(COSTS(), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return { total: lines.reduce((a, l) => a + (l.cost ?? 0), 0), lines };
};

/** Every file every shot needs (grain, fonts...) by path -> sha1. */
const alwaysFiles = (film: Film) => {
  const out: Record<string, string> = {};
  for (const a of film.always) {
    const abs = film.at(a);
    if (fs.statSync(abs).isDirectory()) {
      for (const d of fs.readdirSync(abs, { recursive: true, withFileTypes: true })) {
        if (d.isFile()) { const f = path.join(d.parentPath, d.name); out[path.relative(film.root, f)] = fileHash(f); }
      }
    } else out[a] = fileHash(abs);
  }
  return out;
};

export type RenderReport = { pieces: number; reused: number; rendered: number; failed: number; seconds: number; cost: number; containerS: number; errors: string[] };

/** Render the pieces that are not stored yet. */
export const renderPieces = async (film: Film, pieces: Piece[], log: Log, onEvent: (e: Event) => void = () => {}): Promise<RenderReport> => {
  const t0 = Date.now();
  const uniq = [...new Map(pieces.map((p) => [p.label, p])).values()];
  const always = alwaysFiles(film);
  const media: Record<string, string> = {};
  for (const [rel, h] of Object.entries(always)) media[h] = film.at(rel);
  for (const p of uniq) for (const [rel, h] of Object.entries(p.media)) media[h] = film.at(rel);
  const bundle = bundleFilm(film, log);
  const res = await modal("render", {
    bundle: bundle.key, bundleDir: bundle.dir, media, always, settings: SETTINGS, jobFrames: 200,
    pieces: uniq.map((p) => ({ label: p.label, shot: p.shot, from: p.from, to: p.to, frames: p.frames, media: p.media, ...(p.comp ? { comp: p.comp, props: p.props } : {}) })),
  }, (e) => {
    if (e.event === "upload") log(`uploading ${e.what}${e.files ? `: ${e.files} files, ${e.mb} MB` : e.mb ? `: ${e.mb} MB` : ""}`);
    if (e.event === "start") log(`rendering ${e.pieces} of ${uniq.length} pieces (${e.frames} frames) in ${e.jobs} cloud job${e.jobs > 1 ? "s" : ""}`);
    if (e.event === "job") {
      const fr = e.pieces.reduce((a: number, x: any) => a + x.frames, 0), rs = e.pieces.reduce((a: number, x: any) => a + x.seconds, 0);
      log(`  ${e.done}/${e.of} pieces done (job ${e.job}: ${e.pieces.length} pieces, ${fr} frames, ${e.total_s} s in the container, ${rs.toFixed(0)} s rendering, ${(fr / Math.max(rs, 0.1)).toFixed(1)} frames/s, CPU used ${e.cpu_s} s)`);
    }
    if (e.event === "error") log(`  ERROR ${e.error}`);
    if (e.event === "retry") log(`  (network: retrying ${e.what})`);
    onEvent(e);
  });
  const report = {
    pieces: uniq.length, rendered: res.rendered, reused: uniq.length - res.rendered - (res.failed ?? 0), failed: res.failed ?? 0,
    seconds: (Date.now() - t0) / 1000, cost: res.cost, containerS: res.container_s, errors: res.errors ?? [],
  };
  if (res.rendered) record("render", film.name, { pieces: res.rendered, container_s: res.container_s, cost: res.cost });
  return report;
};

const freeBytes = (dir: string) => { const s = fs.statfsSync(dir); return s.bavail * s.bsize; };
const GB = (b: number) => `${(b / 1e9).toFixed(2)} GB`;
const PER_FRAME = 200e3;           // bytes per 1080p frame at these settings, on the safe side (measured average: about 125 kB)

/** The laptop's copy of stored pieces. Only what the laptop needs is downloaded; the cloud keeps everything. */
export const CACHE = path.join(TMP, "pieces");
export const cached = (label: string) => path.join(CACHE, `${label}.mp4`);

/** Make room on the laptop by removing cached pieces the current film does not use (oldest first). */
const makeRoom = (need: number, keep: Set<string>, log: Log) => {
  fs.mkdirSync(CACHE, { recursive: true });
  if (freeBytes(CACHE) >= need) return true;
  const spare = fs.readdirSync(CACHE).filter((f) => f.endsWith(".mp4") && !keep.has(f.slice(0, -4)))
    .map((f) => ({ f: path.join(CACHE, f), t: fs.statSync(path.join(CACHE, f)).mtimeMs })).sort((a, b) => a.t - b.t);
  let freed = 0;
  for (const x of spare) {
    if (freeBytes(CACHE) >= need) break;
    freed += fs.statSync(x.f).size; fs.rmSync(x.f);
  }
  if (freed) log(`made room: removed ${GB(freed)} of old pieces from the laptop (they stay in the cloud)`);
  return freeBytes(CACHE) >= need;
};

/** Download the pieces the laptop does not have yet. */
export const fetchPieces = async (film: Film, pieces: Piece[], log: Log, onEvent: (e: Event) => void = () => {}) => {
  const uniq = [...new Map(pieces.map((p) => [p.label, p])).values()];
  const missing = uniq.filter((p) => !fs.existsSync(cached(p.label)));
  const now = new Date();
  for (const p of uniq) if (!missing.includes(p)) fs.utimesSync(cached(p.label), now, now);    // recently used: keep
  if (!missing.length) return { files: 0, mb: 0, seconds: 0, mbps: 0 };
  const need = missing.reduce((a, p) => a + p.frames * PER_FRAME, 0);
  if (!makeRoom(need + 3e8, new Set(uniq.map((p) => p.label)), log)) {
    throw new Error(`not enough disk: ${missing.length} pieces need about ${GB(need)} and only ${GB(freeBytes(CACHE))} is free`);
  }
  log(`downloading ${missing.length} piece${missing.length > 1 ? "s" : ""} to the laptop (about ${GB(missing.reduce((a, p) => a + p.frames * 125e3, 0))})...`);
  return modal("fetch", { files: missing.map((p) => [`${p.label}.mp4`, cached(p.label)]), parallel: 6 }, (e) => {
    if (e.event === "progress") log(`  ${e.files}/${e.of} pieces, ${e.mb} MB (${e.mbps} MB/s)`);
    onEvent(e);
  });
};

const frameCount = (f: string) => {
  const r = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v", "-count_packets", "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", f], { encoding: "utf8" });
  return Number(r.stdout.trim());
};

/** Join pieces and sound on the laptop: stream copy, nothing is re-encoded. */
export const joinLocal = (labels: string[], audio: string, out: string, listFile: string) => {
  fs.writeFileSync(listFile, labels.map((l) => `file '${cached(l).replaceAll("'", "'\\''")}'`).join("\n") + "\n");
  const part = out.replace(/\.mp4$/, ".part.mp4");
  const r = spawnSync("ffmpeg", ["-nostdin", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", listFile, "-i", audio,
    "-map", "0:v", "-map", "1:a", "-c", "copy", "-video_track_timescale", "15360", "-movflags", "+faststart", part], { encoding: "utf8" });
  if (r.status !== 0) { fs.rmSync(part, { force: true }); throw new Error(`joining failed: ${r.stderr.slice(-1500)}`); }
  const frames = frameCount(part);
  fs.renameSync(part, out);
  return frames;
};

export type FilmReport = RenderReport & {
  name: string; file: string | null; frames: number; note: string; total: number; soundParts: number[];
  fetched: number; fetchedMb: number; joinS: number;
};

/** Render what is missing (cloud), mix the sound (laptop), download only the missing pieces, join on the laptop.
    parts: only these parts (a test film or a part file). cloud: join in the cloud and download the whole film instead
    (for a laptop with little disk and a fast connection). */
export const makeFilm = async (film: Film, opts: { name?: string; parts?: number[]; cloud?: boolean; download?: boolean }, log: Log, onEvent: (e: Event) => void = () => {}): Promise<FilmReport> => {
  const t0 = Date.now();
  const p: Plan = plan(film, opts.parts);
  if (Object.keys(p.errors).length) throw new Error(`timeline errors: ${JSON.stringify(p.errors)}`);
  const r = await renderPieces(film, p.pieces, log, onEvent);
  if (r.failed) throw new Error(`${r.failed} pieces failed to render: ${r.errors[0] ?? ""}`);
  const sound = filmSound(film, p.parts.map((x) => ({ n: x.n, frames: x.frames, tl: p.timelines[x.n] })), log);
  const frames = p.parts.reduce((a, x) => a + x.frames, 0);
  const labels = p.pieces.map((x) => x.label);
  const name = opts.name ?? (opts.parts ? `${film.outName}-part-${opts.parts.join("-")}` : film.outName);
  const file = path.join(film.outDir, `${name}.mp4`);
  const own = name.startsWith(film.outName);         // the studio's own working copies may be replaced
  const base = { ...r, name, soundParts: sound.made, fetched: 0, fetchedMb: 0, joinS: 0 };
  const done = (o: { file: string | null; frames: number; note: string }) => ({ ...base, ...o, total: (Date.now() - t0) / 1000 });

  if (!opts.cloud) {
    const f = await fetchPieces(film, p.pieces, log, onEvent);
    base.fetched = f.files; base.fetchedMb = f.mb;
    const size = labels.reduce((a, l) => a + fs.statSync(cached(l)).size, 0) + fs.statSync(sound.file).size;
    if (freeBytes(film.outDir) < size + 2e8 && own && fs.existsSync(file)) {
      log(`making room: removing the previous ${name}.mp4 (the studio's own working copy)`);
      fs.rmSync(file);
    }
    if (freeBytes(film.outDir) < size + 2e8) {
      return done({ file: null, frames, note: `NOT joined: the film needs ${GB(size)} and only ${GB(freeBytes(film.outDir))} is free. Free some space and run the same command again (nothing is rendered twice).` });
    }
    log(`joining ${labels.length} pieces and the sound on the laptop (no re-encode)...`);
    const tj = Date.now();
    const got = joinLocal(labels, sound.file, file, tmp("films", film.name, "join-list.txt"));
    base.joinS = (Date.now() - tj) / 1000;
    if (got !== frames) throw new Error(`the joined film has ${got} frames, expected ${frames}`);
    if (!opts.parts) writeChapters(film, p, path.join(film.outDir, `${name}.chapters.txt`));
    return done({ file, frames: got, note: `joined on the laptop in ${base.joinS.toFixed(0)} s` });
  }

  // cloud join, then download the whole film
  const key = sha(labels.join(",") + "|" + sound.key).slice(0, 16);
  const remote = `films/${film.name}/${key}.mp4`;
  const stateFile = tmp("films", film.name, "films.json");
  const state: { remote: string[]; local: Record<string, string> } = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, "utf8")) : { remote: [], local: {} };
  if (!state.remote.includes(remote)) {
    log(`joining ${labels.length} pieces and the sound in the cloud (no re-encode)...`);
    const a = await modal("assemble", { labels, audio: `audio/${sound.key}.m4a`, audioFile: sound.file, out: remote }, onEvent);
    if (a.frames !== frames) throw new Error(`the joined film has ${a.frames} frames, expected ${frames}`);
    record("assemble", film.name, { cost: a.cost, seconds: a.seconds });
    base.cost += a.cost;
    state.remote = [remote, ...state.remote.filter((x) => x !== remote)];
    const old = state.remote.slice(2);       // keep the 2 newest films in the cloud
    if (old.length) await modal("drop", { files: old });
    state.remote = state.remote.slice(0, 2);
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 1));
  }
  if (opts.download === false) return done({ file: null, frames, note: "joined in the cloud, not downloaded (--no-download)" });
  if (state.local[name] === remote && fs.existsSync(file)) return done({ file, frames, note: "already on the laptop" });
  const size = frames * PER_FRAME;
  if (freeBytes(film.outDir) < size + 3e8 && own && fs.existsSync(file)) { log(`making room: removing the previous ${name}.mp4`); fs.rmSync(file); }
  if (freeBytes(film.outDir) < size + 3e8) return done({ file: null, frames, note: `NOT downloaded: about ${GB(size)} needed, ${GB(freeBytes(film.outDir))} free. It is ready in the cloud.` });
  log(`downloading the film (about ${GB(frames * 125e3)})...`);
  const d = await modal("fetch", { files: [[remote, file]] }, (e) => { if (e.event === "progress") log(`  ${e.mb} MB (${e.mbps} MB/s)`); onEvent(e); });
  state.local[name] = remote;
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 1));
  if (!opts.parts) writeChapters(film, p, path.join(film.outDir, `${name}.chapters.txt`));
  return done({ file, frames, note: `joined in the cloud, downloaded at ${d.mbps} MB/s` });
};

const writeChapters = (film: Film, p: Plan, f: string) =>
  fs.writeFileSync(f, p.parts.map((x) => `${Math.floor(x.filmStart / film.fps / 60)}:${String(Math.floor((x.filmStart / film.fps) % 60)).padStart(2, "0")} ${x.title}`).join("\n") + "\n");
