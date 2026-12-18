/* Checks after a render: pace and colour (the film's own film_check.py), loudness and peak, decode errors,
   and pictures from the middle and end of each changed shot. They run on the laptop, one after another. */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { type Film, STUDIO, tmp } from "./config.ts";
import { cached } from "./film.ts";

export type Check = { name: string; ok: boolean; text: string };
export type Still = { key: string; label: string; mid: string; end: string };

/** Run a program without blocking the editor's server. */
export const run = (cmd: string, args: string[], cwd?: string, onLine?: (s: string) => void) =>
  new Promise<{ code: number; out: string; err: string }>((ok) => {
    const p = spawn(cmd, args, { cwd });
    let out = "", err = "";
    p.stdout.on("data", (d) => { out += d; if (onLine) for (const l of String(d).split("\n")) if (l.trim()) onLine(l.trim()); });
    p.stderr.on("data", (d) => { if (err.length < 50000) err += d; });
    p.on("error", (e) => ok({ code: 1, out, err: String(e) }));
    p.on("close", (code) => ok({ code: code ?? 1, out, err }));
  });

export const checkFile = async (film: Film, file: string, log: (s: string) => void = () => {}): Promise<Check[]> => {
  const res: Check[] = [];
  if (film.checks?.film) {
    log("checking pace and colour...");
    const r = await run("python3", [film.at(film.checks.film), file]);
    const lines = r.out.trim().split("\n").filter(Boolean);
    res.push({ name: "pace and colour", ok: r.code === 0 && lines.at(-1) === "OK", text: lines.join(" | ") || r.err.slice(-300) });
  }
  log("measuring loudness...");
  const m = await run("python3", [path.join(STUDIO, "engine/sound.py"), "measure", file]);
  if (m.code === 0) {
    const { lufs, peak } = JSON.parse(m.out.trim().split("\n").pop()!);
    res.push({ name: "loudness", ok: Math.abs(lufs + 14) <= 1 && peak <= -1, text: `${lufs.toFixed(1)} LUFS (goal -14), peak ${peak.toFixed(1)} dBFS (goal -1 or lower)` });
  } else res.push({ name: "loudness", ok: false, text: m.err.slice(-300) });
  log("decoding the whole file to look for errors...");
  const d = await run("nice", ["ffmpeg", "-nostdin", "-v", "error", "-threads", "4", "-i", file, "-f", "null", "-"]);
  const errs = d.err.trim().split("\n").filter(Boolean);
  res.push({ name: "decode", ok: d.code === 0 && errs.length === 0, text: errs.length ? `${errs.length} error lines, first: ${errs[0]}` : "no decode errors" });
  return res;
};

/** A picture from the middle and from the last frame of each piece (made from the laptop's copy). */
export const stills = async (film: Film, pieces: { key: string; label: string; frames: number }[]): Promise<Still[]> => {
  const out: Still[] = [];
  for (const p of pieces) {
    const src = cached(p.label);
    if (!fs.existsSync(src)) continue;
    const names = { mid: `${p.label}-mid.jpg`, end: `${p.label}-end.jpg` };
    for (const [k, at] of [["mid", Math.floor(p.frames / 2)], ["end", p.frames - 1]] as const) {
      const f = tmp("stills", names[k]);
      if (!fs.existsSync(f)) await run("ffmpeg", ["-nostdin", "-v", "error", "-y", "-ss", (at / film.fps).toFixed(3), "-i", src, "-frames:v", "1", "-vf", "scale=384:-2", "-q:v", "4", f]);
    }
    out.push({ key: p.key, label: p.label, mid: `/still/${names.mid}`, end: `/still/${names.end}` });
  }
  return out;
};

export const printChecks = (cs: Check[]) => cs.map((c) => `${c.ok ? "OK  " : "FIX "} ${c.name}: ${c.text}`).join("\n");
