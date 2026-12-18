/* Types and server calls shared by the editor page. */
export type Word = { w: string; f: number; e: number };
export type TlShot = { key: string; shot: string; scene: string; start: number; dur: number; cues: Record<string, number>; text: Record<string, string>; clip: Record<string, string>; img: Record<string, string>; words: Word[] };
export type Timeline = {
  id: string; title: string; fps: number; totalFrames: number; shots: TlShot[];
  scenes: { id: string; start: number; dur: number; voice: string | null; voiceStart: number; voiceDur: number }[];
  sfx: { name: string; file: string; frame: number; hit: number; db: number; dur?: number }[];
  music: { file: string; from: number; to: number; skip: number; db: number; fadeIn: number; fadeOut: number }[];
};
export type SourceShot = { shot: string; at: string; cues: Record<string, string>; text: Record<string, string>; sfx: any[]; clip: any; img: any };
export type Source = { scenes: { id: string; pad?: number; hold?: number; shots: SourceShot[] }[]; sounds: string[]; music: any[] };
export type PieceInfo = { label: string; key: string; index: number; from: number; frames: number; partStart: number; design: string; stored: boolean; local: boolean };
export type Part = { n: number; title: string; frames: number; filmStart: number; timeline: Timeline; text: string; source: Source | null; sourceError: string | null; pieces: PieceInfo[]; sound: string };
export type State = {
  film: { name: string; title: string; fps: number; width: number; height: number; outName: string };
  totalFrames: number; parts: Part[]; library: { clips: string[]; images: string[] }; spent: number; rendering: boolean;
  lastOutput: { url: string; file: string; part: number | null } | null;
};
export type Op = Record<string, unknown> & { op: string };

export const api = async <T,>(path: string, body?: unknown): Promise<T> => {
  const r = await fetch(path, body === undefined ? undefined : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? r.statusText);
  return j as T;
};

export const clock = (frames: number, fps = 30, tenths = true) => {
  const s = Math.max(0, frames) / fps;
  const m = Math.floor(s / 60), r = s - m * 60;
  return `${m}:${tenths ? r.toFixed(1).padStart(4, "0") : String(Math.floor(r)).padStart(2, "0")}`;
};
export const parseClock = (t: string) => t.trim().split(":").map(Number).reduce((a, b) => a * 60 + b, 0);
export const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9\u0900-\u097f]/g, "");

/** The anchor for a cut at a word: "word" or "word#2" (2nd time it is said), with an offset in seconds. */
export const anchorFor = (words: Word[], i: number, offset: number) => {
  const w = words[i], nth = words.slice(0, i + 1).filter((x) => norm(x.w) === norm(w.w)).length;
  const name = w.w.replace(/[^\p{L}\p{N}-]/gu, "") + (nth > 1 ? `#${nth}` : "");
  const o = Math.round(offset * 100) / 100;
  return o === 0 ? name : `${name}${o > 0 ? "+" : ""}${o}`;
};

/** Cost of rendering frames on the cloud (measured on 2-core machines, with a margin). */
export const cost = (frames: number) => frames * 0.000015;
