/* usage: tsx bundle-runner.ts <entry> <film adapter file> <out dir>   (run under flock by src/bundle.ts) */
import fs from "node:fs";
import { bundle } from "@remotion/bundler";

const [entry, adapter, outDir] = process.argv.slice(2);
const emptyPublic = outDir + ".public";   // no media in the bundle
fs.mkdirSync(emptyPublic, { recursive: true });
try {
  await bundle({
    entryPoint: entry, outDir, publicDir: emptyPublic, onProgress: () => {},
    webpackOverride: (c) => ({ ...c, resolve: { ...c.resolve, alias: { ...(c.resolve?.alias as object), "@film": adapter } } }),
  });
} finally {
  fs.rmSync(emptyPublic, { recursive: true, force: true });
}
