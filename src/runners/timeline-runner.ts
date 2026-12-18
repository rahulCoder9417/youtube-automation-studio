/* Runs in its own process (so edited shot lists are always read fresh).
   Builds the timelines of the given parts with the film's own builder, writes them where the film keeps them
   (only if they changed), and prints them all as JSON.
   usage: tsx timeline-runner.ts <builder.ts> <out pattern with {n}> <parts, comma separated> */
import fs from "node:fs";
import { pathToFileURL } from "node:url";

const [builder, outPattern, partList] = process.argv.slice(2);
const { build } = (await import(pathToFileURL(builder).href)) as { build: (n: number) => Promise<unknown> };
const all: Record<string, unknown> = {};
const errors: Record<string, string> = {};
for (const n of partList.split(",").map(Number)) {
  try {
    const tl = await build(n);
    const text = JSON.stringify(tl, null, 1);
    const out = outPattern.replaceAll("{n}", String(n));
    if (!fs.existsSync(out) || fs.readFileSync(out, "utf8") !== text) fs.writeFileSync(out, text);
    all[n] = tl;
  } catch (e) {
    errors[n] = (e as Error).message;
  }
}
process.stdout.write(JSON.stringify({ timelines: all, errors }));
