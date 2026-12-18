/* Bundle the studio's Remotion compositions with one film's design code. No media goes in the bundle: pictures
   and clips are stored once on Modal by their hash and put next to the bundle inside the render container.
   The bundle is cached by a hash of everything that goes into it. */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { SETTINGS, STUDIO, type Film, TMP, tmp } from "./config.ts";
import { fileHash, sha } from "./hash.ts";

const imp = (abs: string) => JSON.stringify(abs.replace(/\.(tsx?|jsx?)$/, ""));

export const adapterText = (film: Film) => {
  const src = film.at(film.src);
  return [
    `/* Written by studio/src/bundle.ts: the film "${film.name}" as the studio sees it. */`,
    `export { ${film.designs.export} as SHOTS } from ${imp(path.join(src, film.designs.file))};`,
    `export { ${film.look.export} as Look } from ${imp(path.join(src, film.look.file))};`,
    `export { ${film.fonts.export} as loadFonts } from ${imp(path.join(src, film.fonts.file))};`,
    `export const FPS = ${film.fps}, W = ${film.width}, H = ${film.height};`,
    "",
  ].join("\n");
};

export const writeAdapter = (film: Film) => {
  const f = tmp("films", film.name, "film-adapter.ts");
  const text = adapterText(film);
  if (!fs.existsSync(f) || fs.readFileSync(f, "utf8") !== text) fs.writeFileSync(f, text);
  return f;
};

/** Hash of everything that goes into the bundle: our compositions, the film's code, the versions. */
export const bundleKey = (film: Film) => {
  const src = film.at(film.src);
  const files = [
    ...fs.readdirSync(src, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => path.join(d.parentPath, d.name)),
    ...["remotion/Piece.tsx", "remotion/Root.tsx", "remotion/index.ts", "src/runners/bundle-runner.ts"].map((f) => path.join(STUDIO, f)),
  ].sort();
  return sha([adapterText(film), SETTINGS.remotion, ...files.map((f) => `${path.relative(film.root, f)}:${fileHash(f)}`)].join("\n")).slice(0, 20);
};

/** Returns the bundle folder (cached). Bundling is heavy for this laptop, so it waits for the shared heavy-job lock. */
export const bundleFilm = (film: Film, log: (s: string) => void = console.log) => {
  const key = bundleKey(film);
  const dir = path.join(TMP, "bundles", key);
  if (fs.existsSync(path.join(dir, "index.html"))) return { key, dir, fresh: false };
  const adapter = writeAdapter(film);
  log(`bundling the film's code (once per code change)...`);
  const t0 = Date.now();
  const lock = film.heavyLock ? film.at(film.heavyLock) : path.join(TMP, "heavy.lock");
  const cmd = [path.join(STUDIO, "node_modules/.bin/tsx"), path.join(STUDIO, "src/runners/bundle-runner.ts"), path.join(STUDIO, "remotion/index.ts"), adapter, dir + ".part"];
  fs.rmSync(dir + ".part", { recursive: true, force: true });
  const r = spawnSync("flock", [lock, ...cmd], { cwd: STUDIO, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (r.status !== 0) throw new Error(`bundling failed:\n${(r.stderr || r.stdout).slice(-3000)}`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.renameSync(dir + ".part", dir);
  log(`bundled in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  // keep the 3 newest bundles only
  const all = fs.readdirSync(path.join(TMP, "bundles")).map((d) => path.join(TMP, "bundles", d)).filter((d) => !d.endsWith(".part"));
  all.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs).slice(3).forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
  return { key, dir, fresh: true };
};
