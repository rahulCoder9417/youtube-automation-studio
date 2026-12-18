/* Where things are. A film is a small JSON file in films/ that points at the film's own folder (its shot lists,
   design code, voice and media stay there; the studio never copies media). */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const STUDIO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const TMP = path.join(STUDIO, ".tmp");
export const FILMS = path.join(STUDIO, "films");
export const ENGINE_VERSION = "1";

/** Render settings. Every piece is encoded with exactly these, so pieces join by stream copy. They are part of every label. */
export const SETTINGS = {
  codec: "h264", crf: 18, x264Preset: "fast", imageFormat: "jpeg", jpegQuality: 95, pixelFormat: "yuv420p", colorSpace: "bt709",
  remotion: "4.0.250",
} as const;
export const MAX_PIECE = 240;          // frames; a longer shot is split into several pieces (8 s at 30 fps)

export type FilmConfig = {
  name: string; title: string; root: string; out: string; outName: string;
  fps: number; width: number; height: number; parts: number[];
  src: string; designs: { file: string; export: string }; look: { file: string; export: string }; fonts: { file: string; export: string };
  always: string[]; shotList: string;
  timeline: { builder: string; out: string };
  sound: { cwd: string; mix: string[]; out: string };
  checks?: { film?: string; description?: string };
  licences?: string[];
  /** adding footage from a link: commands run in the film's folder; {link} {name} {start} {seconds} {out} {raw} {look} are filled in */
  footage?: { up: string[]; fetch: string[]; raw: string; cut: string[]; clips: string; licenceFile: string };
  heavyLock?: string;
};

export type Film = FilmConfig & {
  /** absolute path of a file inside the film's folder */
  at: (rel: string) => string;
  /** fill {n} and {root} in a pattern */
  fill: (pattern: string, n?: number) => string;
  outDir: string;
};

export const listFilms = (): string[] =>
  fs.readdirSync(FILMS).filter((f) => f.endsWith(".json")).map((f) => f.replace(/\.json$/, "")).sort();

export const loadFilm = (name: string): Film => {
  const file = path.join(FILMS, `${name}.json`);
  if (!fs.existsSync(file)) throw new Error(`No film called "${name}". Films: ${listFilms().join(", ") || "none"} (files in studio/films/)`);
  const c = JSON.parse(fs.readFileSync(file, "utf8")) as FilmConfig;
  const root = path.resolve(STUDIO, c.root);   // paths in a film file are relative to the studio folder
  if (!fs.existsSync(root)) throw new Error(`${name}: the film folder ${c.root} does not exist`);
  const at = (rel: string) => path.resolve(root, rel);
  const fill = (p: string, n?: number) => p.replaceAll("{root}", root).replaceAll("{n}", String(n ?? ""));
  return { ...c, root, at, fill, outDir: path.resolve(STUDIO, c.out) };
};

export const tmp = (...p: string[]) => {
  const f = path.join(TMP, ...p);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  return f;
};

export const fmtTime = (frames: number, fps = 30) => {
  const s = frames / fps;
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;
};

/** "3:20", "200", "3:20.5" -> seconds */
export const parseTime = (t: string): number => {
  const parts = t.trim().split(":").map(Number);
  if (parts.some((x) => Number.isNaN(x))) throw new Error(`Not a time: ${t}`);
  return parts.reduce((a, b) => a * 60 + b, 0);
};
