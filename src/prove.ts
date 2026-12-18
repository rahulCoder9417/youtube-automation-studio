/* Proof that joined pieces are frame-exact: render a stretch of a part directly, in ONE render (composition Strip),
   and compare it frame by frame, at full size, with the same stretch of the joined part file. */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { SETTINGS, STUDIO, type Film, tmp } from "./config.ts";
import { sha, stable } from "./hash.ts";
import { type Log, cached, renderPieces } from "./film.ts";
import { plan } from "./plan.ts";
import { modal } from "./remote.ts";

export const proveJoins = async (film: Film, n: number, a: number, b: number, joined: string, log: Log) => {
  const p = plan(film, [n]);
  const tl = p.timelines[n];
  const pick = tl.shots.filter((s) => s.start + s.dur > a && s.start <= b);
  const shots = pick.map(({ key, start, shot, dur, cues, text, clip, img, words }) => ({ key, start, shot, dur, cues, text, clip, img, words }));
  const media = Object.assign({}, ...p.pieces.filter((x) => pick.some((s) => s.key === x.key)).map((x) => x.media));
  const label = `check-${sha(stable({ shots, a, b, SETTINGS, piece: fs.readFileSync(path.join(STUDIO, "remotion/Piece.tsx"), "utf8") })).slice(0, 16)}`;
  const cuts = pick.slice(1).map((s) => s.start).filter((c) => c > a && c <= b);
  log(`direct render of part ${n} frames ${a}-${b} (${cuts.length} cuts: ${cuts.join(", ")})`);
  const r = await renderPieces(film, [{
    label, part: n, key: "check", index: 0, of: 1, from: a, to: b, frames: b - a + 1, filmStart: 0, partStart: a,
    shot: { shot: "check", dur: 1, cues: {}, text: {}, clip: {}, img: {}, words: [] }, media, design: "", comp: "Strip", props: { tl: { totalFrames: tl.totalFrames, shots } },
  }], log);
  const local = cached(label);
  if (!fs.existsSync(local)) await modal("fetch", { files: [[`${label}.mp4`, local]] });
  const ks = Array.from({ length: b - a + 1 }, (_, i) => i);
  const cmp = spawnSync("uv", ["run", "-q", "--with", "numpy", "python", path.join(STUDIO, "engine/compare.py"), joined, String(a), local, "0", ks.join(","), "--sharp"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (cmp.status !== 0) throw new Error(cmp.stderr);
  const ps: Record<string, number> = JSON.parse(cmp.stdout);
  const vals = Object.values(ps);
  const around = cuts.flatMap((c) => [c - 1, c]).map((f) => `${f}:${ps[f - a]}`);
  log(`full-size PSNR, joined pieces vs direct render: min ${Math.min(...vals).toFixed(1)} dB, mean ${(vals.reduce((x, y) => x + y, 0) / vals.length).toFixed(1)} dB over ${vals.length} frames`);
  log(`at the cuts (frame:dB): ${around.join("  ")}`);
  fs.writeFileSync(tmp("checks", `${label}.json`), JSON.stringify({ n, a, b, cuts, psnr: ps, cost: r.cost }, null, 1));
  return { min: Math.min(...vals), cost: r.cost };
};
