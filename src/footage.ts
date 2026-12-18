/* The film's footage: its clips and pictures with their licences (read from the film's ASSETS files), and new clips
   added from a link. A new clip is cut on the VPS by the film's own scripts (only the piece travels to the laptop),
   given the film's look on the laptop, and its licence is written into the film's ASSETS file at once. */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Film } from "./config.ts";
import { run } from "./checks.ts";

export type Item = { file: string; kind: "clip" | "img"; licence: string | null; from: string | null };

const strip = (s: string) => s.replace(/\*\*?|`/g, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").trim();

/** Table rows of the film's licence files: [file, first cell's names, the other cells]. */
const licenceRows = (film: Film) => {
  const files = fs.readdirSync(film.root).filter((f) => /^ASSETS.*\.md$/.test(f)).sort();
  const rows: { file: string; part: number | null; names: string[]; text: string }[] = [];
  for (const f of files) {
    const part = Number(/part-(\d+)/.exec(f)?.[1]) || (f === "ASSETS.md" ? 1 : null);
    for (const line of fs.readFileSync(path.join(film.root, f), "utf8").split("\n")) {
      if (!line.startsWith("|") || /^\|\s*-+/.test(line)) continue;
      const cells = line.split("|").slice(1, -1).map(strip);
      if (cells.length < 2 || /^(clip|files?|file|name|picture|what)\b/i.test(cells[0])) continue;
      let names = cells[0].replace(/\([^)]*\)/g, "").split(/[,;]|\band\b/).map((x) => x.trim().replace(/\.(mp4|jpe?g|png|webp)$/i, "").replace(/^.*\//, "")).filter(Boolean);
      const prefix = /^(p\d+s?)-/.exec(names[0] ?? "")?.[1];      // "p5-chapter, -shove, -ear" = p5-shove, p5-ear
      if (prefix) names = names.map((n) => (n.startsWith("-") ? prefix + n : n));
      rows.push({ file: f, part, names, text: cells.slice(1).filter(Boolean).join(" · ") });
    }
  }
  return rows;
};

export const library = (film: Film): Item[] => {
  const rows = licenceRows(film);
  const find = (base: string) => {
    const part = Number(/^p(\d+)s?-/.exec(base)?.[1]) || null;
    const names = [base, base.replace(/^p\d+s?-/, "")];
    for (const n of names) {
      const hit = rows.find((r) => (part === null || r.part === part) && r.names.includes(n)) ?? rows.find((r) => r.names.includes(n));
      if (hit) return { licence: hit.text, from: hit.file };
    }
    return { licence: null, from: null };
  };
  const list = (dir: string, re: RegExp, kind: Item["kind"]) => {
    const abs = film.at(dir);
    if (!fs.existsSync(abs)) return [];
    return fs.readdirSync(abs).filter((f) => re.test(f)).sort().map((f) => ({ file: `${dir}/${f}`, kind, ...find(f.replace(/\.[^.]+$/, "")) }));
  };
  return [...list("assets/clips", /\.(mp4|mov|webm)$/i, "clip"), ...list("assets/images", /\.(jpe?g|png|webp)$/i, "img")];
};

/** Turn a page link into a link to the video file itself. */
export const resolveLink = async (link: string): Promise<string> => {
  const u = new URL(link);
  if (/\.(mp4|webm|mov|m4v|ogv|mkv)$/i.test(u.pathname)) return link;
  if (/(^|\.)archive\.org$/.test(u.hostname)) {
    const id = /\/(details|download)\/([^/]+)/.exec(u.pathname)?.[2];
    if (!id) throw new Error("archive.org: give the item's page (archive.org/details/...)");
    const r = spawnSync("curl", ["-4", "-s", "--max-time", "30", `https://archive.org/metadata/${id}`], { encoding: "utf8", maxBuffer: 1 << 26 });
    const files = (JSON.parse(r.stdout || "{}").files ?? []) as { name: string; size?: string; format?: string }[];
    const mp4 = files.filter((f) => /\.mp4$/i.test(f.name)).sort((a, b) => Number(b.size ?? 0) - Number(a.size ?? 0));
    if (!mp4.length) throw new Error(`archive.org item ${id} has no .mp4 file`);
    return `https://archive.org/download/${id}/${mp4[0].name.split("/").map(encodeURIComponent).join("/")}`;
  }
  if (/commons\.wikimedia\.org$/.test(u.hostname)) {
    const name = /\/wiki\/(File:.+)$/.exec(u.pathname)?.[1];
    if (!name) throw new Error("Wikimedia Commons: give the file's page (commons.wikimedia.org/wiki/File:...)");
    return `https://commons.wikimedia.org/wiki/Special:FilePath/${name.slice(5)}`;
  }
  if (/(youtube\.com|youtu\.be)$/.test(u.hostname)) throw new Error("YouTube links are not supported yet (the VPS helper has no YouTube downloader). Use archive.org, Wikimedia Commons, or a direct .mp4 link.");
  if (/pexels\.com$|mixkit\.co$|pixabay\.com$/.test(u.hostname)) throw new Error("Open the video's download button and copy the link of the .mp4 file itself.");
  throw new Error("Give a direct link to a video file (.mp4/.webm), an archive.org item page or a Wikimedia Commons file page.");
};

export type AddRequest = { link: string; name: string; start: number; seconds: number; look: "HD" | "OLD"; licence: string; part: number };

export const addFromLink = async (film: Film, q: AddRequest, log: (s: string) => void) => {
  const f = film.footage;
  if (!f) throw new Error(`the film "${film.name}" has no footage settings`);
  if (!/^[a-z0-9-]{2,30}$/.test(q.name)) throw new Error("name: 2-30 small letters, numbers and -");
  if (!(q.start >= 0) || !(q.seconds > 0 && q.seconds <= 60)) throw new Error("start must be 0 or more, length between 0 and 60 s");
  if (!q.licence || q.licence.trim().length < 3) throw new Error("say the licence (for example: Public domain, archive.org)");
  if (!film.parts.includes(q.part)) throw new Error(`no part ${q.part}`);
  const out = `p${q.part}-${q.name}`, clip = `${f.clips}/${out}.mp4`;
  if (fs.existsSync(film.at(clip))) throw new Error(`${clip} already exists; pick another name`);
  const fill = (a: string) => a.replaceAll("{link}", direct).replaceAll("{name}", `st-${q.name}`).replaceAll("{start}", String(q.start))
    .replaceAll("{seconds}", String(q.seconds)).replaceAll("{out}", out).replaceAll("{raw}", f.raw.replaceAll("{name}", `st-${q.name}`)).replaceAll("{look}", q.look);
  const step = async (what: string, cmd: string[]) => {
    log(what);
    const r = await run(cmd[0], cmd.slice(1).map(fill), film.root, log);
    if (r.code !== 0) throw new Error(`${what} failed: ${(r.err || r.out).trim().split("\n").slice(-3).join(" ")}`);
  };
  log("finding the video file behind the link...");
  const direct = await resolveLink(q.link);
  await step("starting the download helper on the VPS (does nothing if it is already up)...", f.up);
  await step(`cutting ${q.seconds} s from ${q.start} s on the VPS...`, f.fetch);
  await step("giving it the film's look on the laptop...", f.cut);
  if (!fs.existsSync(film.at(clip))) throw new Error(`the cut did not make ${clip}`);
  // the licence, written down at once
  const lf = fs.existsSync(film.at(f.licenceFile.replaceAll("{n}", String(q.part)))) ? f.licenceFile.replaceAll("{n}", String(q.part)) : "ASSETS.md";
  const abs = film.at(lf);
  let text = fs.readFileSync(abs, "utf8");
  const head = "## Added in the studio";
  if (!text.includes(head)) text = `${text.replace(/\n*$/, "\n")}\n${head}\n\n| Clip | Source | Licence |\n|---|---|---|\n`;
  text = `${text.replace(/\n*$/, "\n")}| ${out} | ${q.link.replace(/\|/g, "%7C")} (from ${q.start} s, ${q.seconds} s) | ${q.licence.replace(/\|/g, "/").trim()} |\n`;
  fs.writeFileSync(abs, text);
  log(`added ${clip}; licence written in ${lf}`);
  return { clip, licenceFile: lf };
};
