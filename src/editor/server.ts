/* The editor's local web server (studio edit <film>). Serves the page, the film's media, and a small API.
   Every edit is written into the film's own shot list file, so an edit here and an edit asked for in chat are the
   same thing; when the files change on disk (Claude, another editor), the page is told to reload them. */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { type Film, STUDIO, tmp } from "../config.ts";
import { fileHash, sha } from "../hash.ts";
import { writeAdapter } from "../bundle.ts";
import { CACHE, cached, makeFilm, spent } from "../film.ts";
import { type Plan, type Timeline, plan } from "../plan.ts";
import { modal } from "../remote.ts";
import { partSound } from "../sound.ts";
import { type Op, describe, patch } from "./patch.ts";
import { checkFile, run, stills } from "../checks.ts";
import { type AddRequest, addFromLink, library } from "../footage.ts";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".mp4": "video/mp4", ".wav": "audio/wav", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".png": "image/png", ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg", ".webp": "image/webp", ".ttf": "font/ttf", ".otf": "font/otf", ".svg": "image/svg+xml", ".map": "application/json",
};

const MEDIA = /\.(mp4|mov|webm|m4v|wav|mp3|m4a|aac|ogg|opus|flac|png|jpe?g|webp|gif|svg|ttf|otf|woff2?)$/i;

/** Serve a file, with byte ranges (video and audio need them to seek). */
const sendFile = (req: http.IncomingMessage, res: http.ServerResponse, file: string) => {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404).end("not found"); return; }
  const size = fs.statSync(file).size, type = TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? "");
  if (m) {
    const start = m[1] ? Number(m[1]) : size - Number(m[2]), end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    res.writeHead(206, { "Content-Type": type, "Content-Range": `bytes ${start}-${end}/${size}`, "Accept-Ranges": "bytes", "Content-Length": end - start + 1, "Cache-Control": "no-cache" });
    fs.createReadStream(file, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { "Content-Type": type, "Content-Length": size, "Accept-Ranges": "bytes", "Cache-Control": "no-cache" });
    fs.createReadStream(file).pipe(res);
  }
};

const readBody = (req: http.IncomingMessage) => new Promise<any>((ok, bad) => {
  let s = ""; req.on("data", (d) => { s += d; }); req.on("end", () => { try { ok(s ? JSON.parse(s) : {}); } catch (e) { bad(e); } });
});

/** Voice loudness every 10 ms for a part (what the waveform lane draws), cached by the voice files. */
const voicePeaks = (film: Film, tl: Timeline) => {
  const per = 100;   // values per second
  const key = sha(JSON.stringify(tl.scenes.map((s) => [s.voice, s.voiceStart, s.voice ? fileHash(film.at(s.voice)) : ""]))).slice(0, 16);
  const f = tmp("wave", `${tl.id}-${key}.json`);
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, "utf8"));
  const out = new Array(Math.ceil((tl.totalFrames / tl.fps) * per)).fill(0);
  for (const s of tl.scenes) {
    if (!s.voice) continue;
    const r = spawnSync("ffmpeg", ["-v", "error", "-i", film.at(s.voice), "-ac", "1", "-ar", "4000", "-f", "s16le", "-"], { maxBuffer: 1 << 28 });
    const x = new Int16Array(r.stdout.buffer, r.stdout.byteOffset, Math.floor(r.stdout.length / 2));
    const at = Math.round((s.voiceStart / tl.fps) * per), win = 4000 / per;
    for (let i = 0; i * win < x.length; i++) {
      let m = 0;
      for (let j = i * win; j < Math.min(x.length, (i + 1) * win); j++) m = Math.max(m, Math.abs(x[j]));
      if (at + i < out.length) out[at + i] = Math.round((m / 32768) * 255);
    }
  }
  fs.writeFileSync(f, JSON.stringify(out));
  return out;
};

const listMedia = (film: Film, dir: string, re: RegExp) => {
  const abs = film.at(dir);
  if (!fs.existsSync(abs)) return [];
  return fs.readdirSync(abs, { recursive: true, withFileTypes: true }).filter((d) => d.isFile() && re.test(d.name))
    .map((d) => path.relative(film.root, path.join(d.parentPath, d.name))).sort();
};

export const startEditor = async (film: Film, port: number) => {
  const log = (s: string) => console.log(`[editor] ${s}`);
  const clients = new Set<http.ServerResponse>();
  const send = (o: object) => { const s = `data: ${JSON.stringify(o)}\n\n`; for (const c of clients) c.write(s); };
  const shotListFile = (n: number) => film.at(film.fill(film.shotList, n));
  const storedFile = tmp("films", film.name, "stored.json");
  const stored = new Set<string>(fs.existsSync(storedFile) ? JSON.parse(fs.readFileSync(storedFile, "utf8")) : []);
  const saveStored = () => fs.writeFileSync(storedFile, JSON.stringify([...stored]));
  let current: Plan = plan(film);
  const written = new Map<number, string>();       // what we wrote last, to tell our own writes from others'
  let rendering = false, adding = false;
  let lastOutput: { url: string; file: string; part: number | null } | null = null;
  {   // the newest file the studio made for this film, so "Watch the real render" works after a restart
    const mine = fs.existsSync(film.outDir) ? fs.readdirSync(film.outDir).filter((f) => f.startsWith(film.outName) && f.endsWith(".mp4"))
      .map((f) => ({ f, t: fs.statSync(path.join(film.outDir, f)).mtimeMs })).sort((a, b) => b.t - a.t) : [];
    if (mine[0]) lastOutput = { url: `/out/${mine[0].f}`, file: path.join(film.outDir, mine[0].f), part: Number(/-part-(\d+)\.mp4$/.exec(mine[0].f)?.[1]) || null };
  }
  const uses = () => {
    const n = new Map<string, number>();
    for (const tl of Object.values(current.timelines)) for (const s of tl.shots) for (const f of [...Object.values(s.clip), ...Object.values(s.img)]) n.set(f, (n.get(f) ?? 0) + 1);
    return n;
  };
  const runChecks = async (file: string, changed: { key: string; label: string; frames: number }[]) => {
    send({ type: "checks", phase: "start", file: path.basename(file) });
    try {
      const results = await checkFile(film, file, (line) => send({ type: "checks", phase: "log", line }));
      const pics = await stills(film, changed);
      send({ type: "checks", phase: "done", file: path.basename(file), results, stills: pics });
    } catch (e) { send({ type: "checks", phase: "error", message: (e as Error).message }); }
  };

  // ------------------------------------------------------------------ the page bundle (esbuild, fast)
  const pageDir = tmp("editor-page", "x").replace(/x$/, "");
  const buildPage = async () => {
    const esbuild = await import("esbuild");
    const adapter = writeAdapter(film);
    const one = new Set(["react", "react-dom", "remotion", "@remotion/player"]);
    const t0 = Date.now();
    await esbuild.build({
      entryPoints: [path.join(STUDIO, "editor/app.tsx")], bundle: true, outfile: path.join(pageDir, "app.js"), format: "esm", jsx: "automatic",
      sourcemap: "linked", minify: false, logLevel: "error", loader: { ".ts": "ts", ".tsx": "tsx" }, define: { "process.env.NODE_ENV": '"development"' },
      plugins: [{
        name: "one-copy", setup(b) {
          // the film's code and ours must share one React and one Remotion (the studio's copies)
          b.onResolve({ filter: /^(react|react-dom|remotion|@remotion\/player)(\/.*)?$/ }, async (a) => {
            if (a.pluginData === "again") return undefined;
            const name = a.path.split("/").slice(0, a.path.startsWith("@") ? 2 : 1).join("/");
            if (!one.has(name)) return undefined;
            const r = await b.resolve(a.path, { resolveDir: STUDIO, kind: a.kind, pluginData: "again" });
            return { path: r.path, errors: r.errors };
          });
          b.onResolve({ filter: /^@film$/ }, () => ({ path: adapter }));
        },
      }],
    });
    log(`page built in ${Date.now() - t0} ms`);
  };
  await buildPage();

  // ------------------------------------------------------------------ state
  const partState = (n: number) => {
    const tl = current.timelines[n];
    const meta = current.parts.find((p) => p.n === n)!;
    const text = fs.readFileSync(shotListFile(n), "utf8");
    let source: ReturnType<typeof describe> | null = null, sourceError: string | null = null;
    try { source = describe(text); } catch (e) { sourceError = (e as Error).message; }
    return {
      n, title: meta.title, frames: meta.frames, filmStart: meta.filmStart, timeline: tl, text, source, sourceError,
      pieces: meta.pieces.map((p) => ({ label: p.label, key: p.key, index: p.index, from: p.from, frames: p.frames, partStart: p.partStart, design: p.design,
        stored: stored.has(p.label) || fs.existsSync(cached(p.label)), local: fs.existsSync(cached(p.label)) })),
      sound: soundUrl(n),
    };
  };
  const soundCache = new Map<number, string>();
  const soundUrl = (n: number) => soundCache.get(n) ?? `/media/${film.fill(film.sound.out, n)}`;
  const refreshSound = (n: number) => {
    setTimeout(() => {
      try {
        const s = partSound(film, n, current.timelines[n]);
        soundCache.set(n, `/sound/${path.basename(s.file)}`);
        if (s.fresh) send({ type: "sound", part: n, url: soundCache.get(n) });
      } catch (e) { send({ type: "error", message: `sound of part ${n}: ${(e as Error).message}` }); }
    }, 50);
  };
  const state = () => ({
    film: { name: film.name, title: film.title, fps: film.fps, width: film.width, height: film.height, outName: film.outName },
    totalFrames: current.totalFrames, parts: current.parts.map((p) => partState(p.n)),
    library: {
      clips: listMedia(film, "assets/clips", /\.(mp4|mov|webm)$/i), images: listMedia(film, "assets/images", /\.(jpe?g|png|webp)$/i),
    },
    lastOutput,
    spent: spent().total, rendering,
  });
  const rebuild = (n: number) => {
    const p = plan(film, [n]);
    const errs = p.errors[n];
    if (errs) throw new Error(errs);
    current.timelines[n] = p.timelines[n];
    const old = current.parts.findIndex((x) => x.n === n);
    current.parts[old] = p.parts[0];
    // positions of later parts may have moved
    let at = 0;
    for (const x of current.parts) { x.filmStart = at; for (const pc of x.pieces) pc.filmStart = at + pc.partStart; at += x.frames; }
    current.totalFrames = at;
    current.pieces = current.parts.flatMap((x) => x.pieces);
    refreshSound(n);
  };
  for (const p of current.parts) refreshSound(p.n);

  // what the cloud already has (in the background; the page shows estimates until then)
  modal("have", { labels: current.pieces.map((p) => p.label) }).then((r) => {
    for (const l of r.have) stored.add(l);
    saveStored(); send({ type: "stored" });
  }).catch((e) => log(`could not ask the cloud what is stored: ${(e as Error).message.split("\n")[0]}`));

  // ------------------------------------------------------------------ watch the film's files
  const timers = new Map<string, NodeJS.Timeout>();
  const later = (key: string, fn: () => void) => { clearTimeout(timers.get(key)); timers.set(key, setTimeout(fn, 300)); };
  const partsDir = path.dirname(shotListFile(film.parts[0]));
  fs.watch(partsDir, (_e, name) => {
    const m = name && /(\d+)\.ts$/.exec(name);
    const n = m ? Number(m[1]) : NaN;
    if (!film.parts.includes(n)) return;
    later(`part${n}`, () => {
      const text = fs.readFileSync(shotListFile(n), "utf8");
      if (written.get(n) === text) return;     // our own write
      written.set(n, text);
      try { rebuild(n); send({ type: "changed", part: n, outside: true }); log(`part ${n} changed on disk`); }
      catch (e) { send({ type: "error", message: `part ${n}: ${(e as Error).message}` }); }
    });
  });
  fs.watch(film.at(film.src), { recursive: true }, () => later("src", async () => {
    try { await buildPage(); current = plan(film); send({ type: "reload" }); log("design code changed: page rebuilt"); }
    catch (e) { send({ type: "error", message: `design code: ${(e as Error).message}` }); }
  }));
  for (const f of ["app.tsx", "Timeline.tsx", "ShotPanel.tsx", "lib.ts", "history.ts", "view.ts"]) {
    const abs = path.join(STUDIO, "editor", f);
    if (fs.existsSync(abs)) fs.watch(abs, () => later("page", async () => { try { await buildPage(); send({ type: "reload" }); } catch (e) { log(String(e)); } }));
  }

  // ------------------------------------------------------------------ edits
  const write = (n: number, text: string) => {
    const f = shotListFile(n);
    const before = fs.readFileSync(f, "utf8");
    written.set(n, text);
    fs.writeFileSync(f, text);
    try { rebuild(n); } catch (e) { written.set(n, before); fs.writeFileSync(f, before); rebuild(n); throw e; }   // a broken edit is undone at once
    return partState(n);
  };

  // ------------------------------------------------------------------ render
  const startRender = (parts: number[] | undefined) => {
    if (rendering) throw new Error("a render is already running");
    rendering = true;
    const t0 = Date.now();
    const inScope = parts ? current.parts.filter((p) => parts.includes(p.n)) : current.parts;
    const changed = inScope.flatMap((p) => p.pieces).filter((pc) => !stored.has(pc.label) && !fs.existsSync(cached(pc.label)))
      .map((pc) => ({ key: `${pc.key}${pc.of > 1 ? ` (${pc.index + 1}/${pc.of})` : ""}`, label: pc.label, frames: pc.frames }));
    send({ type: "render", phase: "start", parts });
    makeFilm(film, { parts }, (s) => send({ type: "render", phase: "log", line: s }), () => {})
      .then((r) => {
        const scope = parts ? current.parts.filter((p) => parts.includes(p.n)) : current.parts;
        for (const p of scope) for (const pc of p.pieces) stored.add(pc.label);
        saveStored();
        const url = r.file ? `/out/${path.basename(r.file)}` : null;
        if (r.file && url) lastOutput = { url, file: r.file, part: parts?.length === 1 ? parts[0] : null };
        send({ type: "render", phase: "done", report: { ...r, seconds: (Date.now() - t0) / 1000 }, url });
        if (r.file) void runChecks(r.file, changed);
      })
      .catch((e) => send({ type: "render", phase: "error", message: (e as Error).message }))
      .finally(() => { rendering = false; });
  };

  // ------------------------------------------------------------------ http
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const p = decodeURIComponent(url.pathname);
    const json = (o: unknown, code = 200) => { res.writeHead(code, { "Content-Type": "application/json" }).end(JSON.stringify(o)); };
    // Only this laptop's own page may use the editor: other web pages open in the browser must not read the
    // film's files or write to its shot lists.
    const host = req.headers.host ?? "";
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) return json({ error: "not allowed" }, 403);
    if (req.method !== "GET" && req.method !== "HEAD") {
      const origin = req.headers.origin;
      if ((origin && origin !== `http://${host}`) || !String(req.headers["content-type"] ?? "").startsWith("application/json")) return json({ error: "not allowed" }, 403);
    }
    try {
      if (p === "/" || p === "/index.html") return sendFile(req, res, path.join(STUDIO, "editor/index.html"));
      if (p.startsWith("/page/")) return sendFile(req, res, path.join(pageDir, path.basename(p)));
      if (p === "/style.css") return sendFile(req, res, path.join(STUDIO, "editor/style.css"));
      if (p.startsWith("/media/")) {
        const f = path.resolve(film.root, p.slice(7));
        // pictures, clips, sounds and fonts only: never the film's .env or code
        if (!f.startsWith(film.root + path.sep) || /(^|[\\/])\./.test(path.relative(film.root, f)) || !MEDIA.test(f)) return json({ error: "not a media file of this film" }, 403);
        return sendFile(req, res, f);
      }
      if (p.startsWith("/sound/")) return sendFile(req, res, path.join(STUDIO, ".tmp/sound", film.name, path.basename(p)));
      if (p.startsWith("/piece/")) return sendFile(req, res, path.join(CACHE, path.basename(p)));
      if (p.startsWith("/out/")) {
        const name = path.basename(p);
        if (!name.startsWith(film.outName)) return json({ error: "only the studio's own files" }, 403);
        return sendFile(req, res, path.join(film.outDir, name));
      }
      if (p.startsWith("/thumb/")) {
        const label = path.basename(p, ".jpg"), thumb = tmp("thumbs", `${label}.jpg`);
        if (!fs.existsSync(thumb)) {
          if (!fs.existsSync(cached(label))) { res.writeHead(404).end(); return; }
          spawnSync("ffmpeg", ["-v", "error", "-y", "-ss", "0.3", "-i", cached(label), "-frames:v", "1", "-vf", "scale=192:-2", "-q:v", "5", thumb]);
        }
        return sendFile(req, res, thumb);
      }
      if (p === "/events") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
        res.write("data: {\"type\":\"hello\"}\n\n");
        clients.add(res); req.on("close", () => clients.delete(res));
        return;
      }
      if (p === "/api/state") return json(state());
      if (p.startsWith("/api/wave/")) {
        const n = Number(p.split("/").pop());
        return json(voicePeaks(film, current.timelines[n]));
      }
      if (p === "/api/edit" && req.method === "POST") {
        const b = await readBody(req) as { part: number; ops: Op[] };
        const text = patch(fs.readFileSync(shotListFile(b.part), "utf8"), b.ops);
        return json({ part: write(b.part, text), totalFrames: current.totalFrames });
      }
      if (p === "/api/write" && req.method === "POST") {    // undo and redo send a whole earlier text back
        const b = await readBody(req) as { part: number; text: string };
        return json({ part: write(b.part, b.text), totalFrames: current.totalFrames });
      }
      if (p === "/api/render" && req.method === "POST") {
        const b = await readBody(req) as { parts?: number[] };
        startRender(b.parts);
        return json({ ok: true });
      }
      if (p === "/api/state/part") return json(partState(Number(url.searchParams.get("n"))));
      if (p === "/api/library") {
        const u = uses();
        return json(library(film).map((x) => ({ ...x, used: u.get(x.file) ?? 0 })));
      }
      if (p.startsWith("/libthumb/")) {
        const rel = p.slice(10).replace(/\.jpg$/, "");
        const src = path.resolve(film.root, rel);
        if (!src.startsWith(film.at("assets") + path.sep) || !MEDIA.test(src) || !fs.existsSync(src)) { res.writeHead(404).end(); return; }
        const thumb = tmp("libthumbs", `${sha(rel + fs.statSync(src).mtimeMs).slice(0, 20)}.jpg`);
        if (!fs.existsSync(thumb)) {
          const clip = /\.(mp4|mov|webm)$/i.test(src);
          await run("ffmpeg", ["-nostdin", "-v", "error", "-y", ...(clip ? ["-ss", "1"] : []), "-i", src, "-frames:v", "1", "-vf", "scale=240:-2", "-q:v", "5", thumb]);
          if (!fs.existsSync(thumb) && clip) await run("ffmpeg", ["-nostdin", "-v", "error", "-y", "-i", src, "-frames:v", "1", "-vf", "scale=240:-2", "-q:v", "5", thumb]);
        }
        return sendFile(req, res, thumb);
      }
      if (p.startsWith("/still/")) return sendFile(req, res, path.join(STUDIO, ".tmp/stills", path.basename(p)));
      if (p === "/api/footage" && req.method === "POST") {
        if (adding) throw new Error("a clip is already being added; wait for it");
        const b = await readBody(req) as AddRequest;
        adding = true;
        send({ type: "footage", phase: "start", name: b.name });
        addFromLink(film, b, (line) => send({ type: "footage", phase: "log", line }))
          .then((r) => send({ type: "footage", phase: "done", ...r }))
          .catch((e) => send({ type: "footage", phase: "error", message: (e as Error).message }))
          .finally(() => { adding = false; });
        return json({ ok: true });
      }
      if (p === "/api/check" && req.method === "POST") {
        if (!lastOutput) throw new Error("render something first");
        void runChecks(lastOutput.file, []);
        return json({ ok: true });
      }
      res.writeHead(404).end("not found");
    } catch (e) {
      json({ error: (e as Error).message }, 400);
    }
  });
  server.listen(port, "127.0.0.1", () => log(`open http://localhost:${port}  (film: ${film.title}; stop with Ctrl+C)`));
};
