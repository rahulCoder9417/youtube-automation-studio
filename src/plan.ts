/* The plan of a film: its timelines, its pieces, and each piece's label.

   A piece is one shot (or one slice of a shot longer than MAX_PIECE frames). Its label is a hash of everything
   that decides what it shows: the shot's data and length, the slice, the bytes of the pictures and clips it uses,
   the code of its design (only the files that design imports), the film's look and fonts, the render settings and
   the engine version. Where the shot sits in the film is NOT part of the label, so a shot that only moved keeps it. */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ENGINE_VERSION, MAX_PIECE, SETTINGS, STUDIO, type Film, tmp } from "./config.ts";
import { fileHash, pathHash, sha, stable } from "./hash.ts";

export type Word = { w: string; f: number; e: number };
export type TlShot = {
  key: string; shot: string; scene: string; start: number; dur: number;
  cues: Record<string, number>; text: Record<string, string>; clip: Record<string, string>; img: Record<string, string>; words: Word[];
};
export type Timeline = {
  id: string; title: string; fps: number; totalFrames: number; estimated: boolean; shots: TlShot[];
  scenes: { id: string; start: number; dur: number; voice: string | null; voiceStart: number; voiceDur: number }[];
  sfx: { name: string; file: string; frame: number; hit: number; db: number; dur?: number }[];
  music: { file: string; from: number; to: number; skip: number; db: number; fadeIn: number; fadeOut: number }[];
};
export type PieceShot = Pick<TlShot, "shot" | "dur" | "cues" | "text" | "clip" | "img" | "words">;
export type Piece = {
  label: string; part: number; key: string; index: number; of: number;
  from: number; to: number; frames: number;          // frames inside the shot (to is included)
  filmStart: number; partStart: number;              // where the piece sits now (not part of the label)
  shot: PieceShot; media: Record<string, string>;    // media path -> sha1
  design: string;                                    // the source file that defines the shot's design
  comp?: string; props?: unknown;                    // only for check renders (a whole stretch, comp "Strip")
};
export type Plan = {
  film: Film; timelines: Record<number, Timeline>; pieces: Piece[];
  parts: { n: number; title: string; frames: number; filmStart: number; pieces: Piece[] }[];
  totalFrames: number; errors: Record<string, string>;
};

const TSX = path.join(STUDIO, "node_modules/.bin/tsx");

export const runTsx = (script: string, args: string[], cwd: string) => {
  const r = spawnSync(TSX, [path.join(STUDIO, "src/runners", script), ...args], { cwd, encoding: "utf8", maxBuffer: 512 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`${script} failed:\n${(r.stderr || r.stdout).slice(-3000)}`);
  return { out: JSON.parse(r.stdout), warnings: r.stderr.trim() };
};

/** Build the timelines of these parts with the film's own builder (fresh process, so edits are always seen). */
export const buildTimelines = (film: Film, parts = film.parts) => {
  const { out, warnings } = runTsx("timeline-runner.ts", [film.at(film.timeline.builder), film.at(film.timeline.out), parts.join(",")], path.dirname(film.at(film.timeline.builder)));
  return { timelines: out.timelines as Record<number, Timeline>, errors: out.errors as Record<string, string>, warnings };
};

type CodeMap = { graph: Record<string, string[]>; defining: Record<string, string>; designs: string };

/** Which source files each design really uses. Cached until any file of the film's design code changes. */
export const codeMap = (film: Film): CodeMap => {
  const src = film.at(film.src);
  const files = fs.readdirSync(src, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => path.join(d.parentPath, d.name)).sort();
  const key = sha(files.map((f) => `${path.relative(src, f)}:${fileHash(f)}`).join("\n"));
  const cacheFile = tmp("films", film.name, "code-map.json");
  try {
    const c = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
    if (c.key === key) return c.map;
  } catch { /* no cache yet */ }
  const { out } = runTsx("code-runner.ts", [src, film.designs.file, film.designs.export, film.look.file, film.fonts.file], path.dirname(src));
  fs.writeFileSync(cacheFile, JSON.stringify({ key, map: out }));
  return out;
};

/** Code hash of every design, plus the hash of the look (look + fonts files and the files every shot uses). */
export const codeHashes = (film: Film, map: CodeMap) => {
  const src = film.at(film.src);
  const designFiles = new Set(Object.values(map.defining));
  const deps = (start: string, skipDesigns: boolean) => {
    const seen = new Set<string>(), stack = [start];
    while (stack.length) {
      const m = stack.pop()!;
      if (seen.has(m)) continue;
      seen.add(m);
      for (const d of map.graph[m] ?? []) {
        // From the file that lists all designs, never follow into other designs' files: each design counts only what it uses.
        if (m === map.designs && designFiles.has(d) && d !== start) continue;
        if (skipDesigns && (d === map.designs || designFiles.has(d))) continue;
        stack.push(d);
      }
    }
    return [...seen].sort();
  };
  const hashOf = (files: string[]) => sha(files.map((f) => `${f}:${fileHash(path.join(src, f))}`).join("\n"));
  const byFile: Record<string, string> = {};
  for (const f of designFiles) byFile[f] = hashOf(deps(f, false));
  const design: Record<string, { file: string; hash: string }> = {};
  for (const [name, f] of Object.entries(map.defining)) design[name] = { file: f, hash: byFile[f] };
  const lookFiles = [...new Set([...deps(film.look.file, true), ...deps(film.fonts.file, true)])].sort();
  const look = sha([hashOf(lookFiles), ...film.always.map((a) => `${a}:${pathHash(film.at(a))}`)].join("\n"));
  const engine = sha(fs.readFileSync(path.join(STUDIO, "remotion/Piece.tsx"), "utf8"));   // how one shot is drawn
  return { design, look, engine };
};

/** Every media file a shot uses: any string in its data that names an existing file in the film folder. */
const mediaOf = (film: Film, s: PieceShot): Record<string, string> => {
  const out: Record<string, string> = {};
  const visit = (v: unknown) => {
    if (typeof v === "string") {
      if (/^assets\//.test(v)) {
        const abs = film.at(v);
        if (!fs.existsSync(abs)) throw new Error(`missing file ${v}`);
        out[v] = fileHash(abs);
      }
    } else if (v && typeof v === "object") Object.values(v).forEach(visit);
  };
  visit([s.clip, s.img, s.text]);
  return out;
};

export const plan = (film: Film, onlyParts?: number[]): Plan => {
  const { timelines, errors } = buildTimelines(film, onlyParts ?? film.parts);
  const code = codeHashes(film, codeMap(film));
  const settings = { ...SETTINGS, fps: film.fps, width: film.width, height: film.height, engine: ENGINE_VERSION };
  const pieces: Piece[] = [];
  const parts: Plan["parts"] = [];
  let filmStart = 0;
  // Frame positions in the film need every part's length, so parts we did not build are read from their saved timelines.
  for (const n of film.parts) {
    let tl = timelines[n];
    if (!tl) {
      const f = film.at(film.fill(film.timeline.out, n));
      if (!fs.existsSync(f)) throw new Error(`part ${n} has no timeline yet: ${errors[n] ?? "build it first"}`);
      tl = JSON.parse(fs.readFileSync(f, "utf8"));
      if (onlyParts && !onlyParts.includes(n)) { filmStart += tl.totalFrames; continue; }
      timelines[n] = tl;
    }
    const partPieces: Piece[] = [];
    for (const s of tl.shots) {
      const shot: PieceShot = { shot: s.shot, dur: s.dur, cues: s.cues, text: s.text, clip: s.clip, img: s.img, words: s.words };
      const d = code.design[s.shot];
      if (!d) throw new Error(`part ${n}, ${s.key}: no shot design called ${s.shot}`);
      const media = mediaOf(film, shot);
      const n2 = Math.ceil(s.dur / MAX_PIECE);
      for (let i = 0; i < n2; i++) {
        const from = Math.round((i * s.dur) / n2), to = Math.round(((i + 1) * s.dur) / n2) - 1;
        const label = sha(stable({ settings, engine: code.engine, look: code.look, design: d.hash, shot, from, to, media })).slice(0, 24);
        partPieces.push({ label, part: n, key: s.key, index: i, of: n2, from, to, frames: to - from + 1, filmStart: filmStart + s.start + from, partStart: s.start + from, shot, media, design: d.file });
      }
    }
    parts.push({ n, title: tl.title, frames: tl.totalFrames, filmStart, pieces: partPieces });
    pieces.push(...partPieces);
    filmStart += tl.totalFrames;
  }
  return { film, timelines, pieces, parts, totalFrames: filmStart, errors };
};
