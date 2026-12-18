/* studio: the command line. Run "bin/studio help". */
import { type Film, listFilms, loadFilm, parseTime } from "./config.ts";
import { makeFilm, renderPieces, spent } from "./film.ts";
import { plan } from "./plan.ts";
import { filmSound } from "./sound.ts";
import { modal } from "./remote.ts";

const HELP = `studio: change a film and get it back in minutes, rendering only what changed.

  studio films                          list the films the studio knows (files in films/)
  studio render <film> [--part N]       render the shots that changed (on Modal); nothing else
                [--limit K]             (tests: only the first K pieces)
  studio film <film> [--part N]         render what changed, mix the sound, join on the laptop -> <out>/<NAME>.mp4
              [--name NAME]             (default NAME: the film's outName, or outName-part-N with --part)
              [--cloud] [--no-download] join in the cloud and download the whole film instead
  studio stop                           stop any studio machines still running in the cloud
  studio sound <film>                   mix the sound only (laptop, no render)
  studio plan <film> [--part N]         list the pieces: what is stored, what would render
  studio where <film> <time>            which part and shot is at a film time, e.g. 3:20
  studio edit <film> [--port P]         open the editor page
  studio check <film> <file.mp4>        pace and colour, loudness, decode errors (also run after "studio film")
  studio description <film> [--name N]  the YouTube description from the chapters and sources (after a whole-film join)
  studio spent                          what the studio has spent on Modal (estimate)
`;

const arg = (name: string) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const flag = (name: string) => process.argv.includes(name);
const log = (s: string) => console.log(s);
const money = (x: number) => `$${x.toFixed(3)}`;

const main = async () => {
  const [cmd, filmName] = process.argv.slice(2).filter((a, i, all) => !a.startsWith("--") && !(i > 0 && all[i - 1].startsWith("--")));
  if (!cmd || cmd === "help") return log(HELP);
  if (cmd === "films") return log(listFilms().join("\n"));
  if (cmd === "spent") {
    const s = spent();
    for (const l of s.lines.slice(-15)) log(`${l.at.slice(0, 16)}  ${l.film.padEnd(14)} ${l.what.padEnd(9)} ${money(l.cost ?? 0)}${l.pieces ? `  ${l.pieces} pieces` : ""}`);
    return log(`total (estimate, Modal list prices): ${money(s.total)}`);
  }
  if (cmd === "stop") {
    const r = await modal("stop", {});
    return log(r.stopped.length ? `stopped ${r.stopped.length} cloud app(s)` : "nothing was running");
  }
  if (!filmName) throw new Error(`which film? ${listFilms().join(", ")}`);
  const film: Film = loadFilm(filmName);
  const parts = arg("--part") ? arg("--part")!.split(",").map(Number) : undefined;

  if (cmd === "plan") {
    const p = plan(film, parts);
    for (const part of p.parts) log(`part ${part.n} "${part.title}": ${part.pieces.length} pieces, ${(part.frames / film.fps).toFixed(1)} s`);
    return log(`${p.pieces.length} pieces, ${(p.totalFrames / film.fps / 60).toFixed(2)} min`);
  }
  if (cmd === "where") {
    const t = parseTime(process.argv[4] ?? "0");
    const f = Math.round(t * film.fps);
    const p = plan(film);
    const hit = p.pieces.find((x) => f >= x.filmStart && f < x.filmStart + x.frames);
    if (!hit) return log(`nothing at ${t} s (the film is ${(p.totalFrames / film.fps).toFixed(1)} s)`);
    const tl = p.timelines[hit.part], s = tl.shots.find((x) => x.key === hit.key)!;
    return log(`${process.argv[4]} = part ${hit.part}, shot ${s.key} (${s.shot}), scene ${s.scene}; ${(s.dur / film.fps).toFixed(1)} s long. Edit ${film.fill(film.shotList, hit.part)}`);
  }
  if (cmd === "render") {
    const t0 = Date.now();
    const p = plan(film, parts);
    const r = await renderPieces(film, arg("--limit") ? p.pieces.slice(0, Number(arg("--limit"))) : p.pieces, log);
    log(`\n${r.rendered} rendered, ${r.reused} reused${r.failed ? `, ${r.failed} FAILED` : ""}; ${((Date.now() - t0) / 1000).toFixed(0)} s; Modal about ${money(r.cost)}`);
    if (r.failed) process.exitCode = 1;
    return;
  }
  if (cmd === "sound") {
    const p = plan(film);
    const s = filmSound(film, p.parts.map((x) => ({ n: x.n, frames: x.frames, tl: p.timelines[x.n] })), log);
    return log(s.made.length ? `sound ready: ${s.file}` : `sound unchanged: ${s.file}`);
  }
  if (cmd === "film") {
    const r = await makeFilm(film, { name: arg("--name"), parts, cloud: flag("--cloud"), download: !flag("--no-download") }, log);
    log(`\n${r.rendered} pieces rendered, ${r.reused} reused, ${r.fetched} downloaded (${r.fetchedMb} MB); sound remixed: ${r.soundParts.length ? `part ${r.soundParts.join(", ")}` : "none"}`);
    log(`film: ${r.frames} frames${r.file ? ` -> ${r.file}` : ""}; ${r.note}`);
    log(`time ${r.total.toFixed(0)} s; Modal about ${money(r.cost)}`);
    if (r.file && !flag("--no-check")) {
      const { checkFile, printChecks } = await import("./checks.ts");
      log(`\nchecks:\n${printChecks(await checkFile(film, r.file))}`);
    }
    return;
  }
  if (cmd === "prove") {   // studio prove <film> --part N --from A --to B: are the joins frame-exact?
    const { proveJoins } = await import("./prove.ts");
    const n = parts?.[0] ?? film.parts[0];
    const joined = arg("--file") ?? `${film.outDir}/${film.outName}-part-${n}.mp4`;
    const r = await proveJoins(film, n, Number(arg("--from") ?? 0), Number(arg("--to") ?? 299), joined, log);
    return log(r.min >= 35 ? "JOINS OK: every frame matches the direct render" : "JOINS DIFFER: look at the numbers above");
  }
  if (cmd === "check") {
    const file = process.argv.slice(2).filter((a) => !a.startsWith("--"))[2];
    if (!file) throw new Error("say which file: studio check <film> <file.mp4>");
    const { checkFile, printChecks } = await import("./checks.ts");
    const cs = await checkFile(film, file, log);
    log(printChecks(cs));
    return log(cs.every((c) => c.ok) ? "ALL OK" : "SOMETHING TO FIX (see FIX lines)");
  }
  if (cmd === "description") {
    if (!film.checks?.description) throw new Error(`${film.name} has no description script`);
    const name = arg("--name") ?? film.outName;
    const { existsSync } = await import("node:fs");
    if (!existsSync(`${film.outDir}/${name}.chapters.txt`)) throw new Error(`no ${name}.chapters.txt yet: it is written when the whole film is joined (studio film ${film.name})`);
    const { run } = await import("./checks.ts");
    const r = await run("python3", [film.at(film.checks.description), name], film.root);
    if (r.code !== 0) throw new Error(r.err.slice(-800));
    return log(r.out.trim());
  }
  if (cmd === "edit") {
    const { startEditor } = await import("./editor/server.ts");
    return startEditor(film, Number(arg("--port") ?? 4321));
  }
  throw new Error(`unknown command ${cmd}\n${HELP}`);
};

main().catch((e) => { console.error(`studio: ${(e as Error).message}`); process.exit(1); });
