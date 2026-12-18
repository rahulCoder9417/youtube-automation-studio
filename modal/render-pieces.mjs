/* Runs inside the Modal container: renders a list of pieces, one Remotion render per piece, one shared browser.
   usage: node render-pieces.mjs <job.json>
   job: { serveUrl, cores, outDir, settings: {crf, x264Preset, jpegQuality, pixelFormat, colorSpace, ...},
          pieces: [{ label, shot, from, to }] }
   Prints one JSON line per finished piece. */
import fs from "node:fs";
import os from "node:os";
import { openBrowser, renderMedia, selectComposition } from "@remotion/renderer";

const job = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const s = job.settings;
const t0 = Date.now();
const browser = await openBrowser("chrome", { logLevel: "warn" });
const tBrowser = Date.now();
for (const p of job.pieces) {
  const t = Date.now();
  const inputProps = p.props ?? { shot: p.shot };          // a check render of a whole stretch uses comp "Strip" with props
  const common = { serveUrl: job.serveUrl, inputProps, puppeteerInstance: browser, logLevel: "warn", timeoutInMilliseconds: 120000 };
  const comp = await selectComposition({ ...common, id: p.comp ?? "Piece" });
  const frames = p.to - p.from + 1;
  const out = `${job.outDir}/${p.label}.mp4`;
  await renderMedia({
    ...common, composition: comp, codec: "h264", muted: true, outputLocation: out, frameRange: [p.from, p.to],
    imageFormat: s.imageFormat, jpegQuality: s.jpegQuality, crf: s.crf, x264Preset: s.x264Preset, pixelFormat: s.pixelFormat,
    colorSpace: s.colorSpace, concurrency: Math.max(1, Math.min(job.cores, Math.ceil(frames / 5))), overwrite: true,
  });
  console.log(JSON.stringify({ label: p.label, frames, seconds: (Date.now() - t) / 1000, bytes: fs.statSync(out).size }));
}
await browser.close(true, "warn", false);
console.log(JSON.stringify({ done: true, browser_s: (tBrowser - t0) / 1000, total_s: (Date.now() - t0) / 1000, cpus: os.cpus().length }));
