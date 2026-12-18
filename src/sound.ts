/* Sound: mixed on the laptop with the film's own mixer, then levelled to -14 LUFS. Never triggers a picture render.
   Each part's mix is cached under a label made of everything it hears (voice, effects, music, levels, files). */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { STUDIO, type Film, tmp } from "./config.ts";
import { fileHash, sha, stable } from "./hash.ts";
import type { Timeline } from "./plan.ts";

const SOUND_VERSION = "1";
const py = (args: string[]) => {
  const r = spawnSync("python3", [path.join(STUDIO, "engine/sound.py"), ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`sound step failed: ${(r.stderr || r.stdout).slice(-1500)}`);
  return JSON.parse(r.stdout.trim().split("\n").pop()!);
};

export const soundLabel = (film: Film, tl: Timeline) => {
  const files = new Set<string>();
  tl.scenes.forEach((s) => s.voice && files.add(s.voice));
  tl.sfx.forEach((s) => files.add(s.file));
  tl.music.forEach((m) => files.add(m.file));
  const mixer = film.sound.mix.map((a) => film.at(path.join(film.sound.cwd, a))).filter((f) => /\.(py|js|ts|mjs)$/.test(f) && fs.existsSync(f));
  return sha(stable({
    v: SOUND_VERSION, fps: tl.fps, total: tl.totalFrames,
    scenes: tl.scenes.map((s) => [s.voice, s.voiceStart, s.voiceDur]), sfx: tl.sfx, music: tl.music,
    files: [...files].sort().map((f) => [f, fileHash(film.at(f))]),
    code: [...mixer, path.join(STUDIO, "engine/sound.py")].map((f) => fileHash(f)),
  })).slice(0, 20);
};

/** The levelled sound of one part (cached). Returns the wav path and whether it was made now. */
export const partSound = (film: Film, n: number, tl: Timeline) => {
  const label = soundLabel(film, tl);
  const out = tmp("sound", film.name, `part-${n}-${label}.wav`);
  if (fs.existsSync(out)) return { file: out, label, fresh: false };
  const cmd = film.sound.mix.map((a) => film.fill(a, n));
  const r = spawnSync(cmd[0], cmd.slice(1), { cwd: film.at(film.sound.cwd), encoding: "utf8" });
  if (r.status !== 0) throw new Error(`mixing part ${n} failed: ${(r.stderr || r.stdout).slice(-1500)}`);
  py(["normalize", film.at(film.fill(film.sound.out, n)), out]);
  // keep only the newest mix of each part
  for (const f of fs.readdirSync(path.dirname(out))) {
    if (f.startsWith(`part-${n}-`) && f !== path.basename(out)) fs.rmSync(path.join(path.dirname(out), f), { force: true });
  }
  return { file: out, label, fresh: true };
};

/** The film's whole sound track as one AAC file (cached by its parts). */
export const filmSound = (film: Film, parts: { n: number; frames: number; tl: Timeline }[], log: (s: string) => void = console.log) => {
  const made: number[] = [];
  const pairs = parts.map((p) => {
    const s = partSound(film, p.n, p.tl);
    if (s.fresh) made.push(p.n);
    return { ...s, frames: p.frames };
  });
  if (made.length) log(`sound: mixed part${made.length > 1 ? "s" : ""} ${made.join(", ")} again`);
  const key = sha(stable(pairs.map((p) => [p.label, p.frames]))).slice(0, 20);
  const out = tmp("sound", film.name, `film-${key}.m4a`);
  if (fs.existsSync(out)) return { file: out, key, fresh: false, made };
  const m = py(["film", out, String(film.fps), ...pairs.flatMap((p) => [p.file, String(p.frames)])]);
  log(`sound: film track ${m.lufs.toFixed(1)} LUFS, peak ${m.peak.toFixed(1)} dBFS`);
  for (const f of fs.readdirSync(path.dirname(out))) {
    if (f.startsWith("film-") && f !== path.basename(out)) fs.rmSync(path.join(path.dirname(out), f), { force: true });
  }
  return { file: out, key, fresh: true, made };
};
