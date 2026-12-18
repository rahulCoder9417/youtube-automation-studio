/* Runs in its own process, in the film's video folder. Finds, for every shot design, the source file that
   defines it, and the import graph of the film's design code. The studio then gives each design a code hash
   made only of the files it really uses, so editing part 6's designs never re-renders part 2.
   usage: tsx code-runner.ts <src dir> <designs file> <designs export> [more files to add to the graph, e.g. the look] */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const [srcDir, designsFile, designsExport, ...extra] = process.argv.slice(2);
const EXT = [".tsx", ".ts", ".jsx", ".js", ".mjs"];

const resolveImport = (from: string, spec: string): string | null => {
  if (!spec.startsWith(".")) return null;
  const base = path.resolve(path.dirname(from), spec);
  for (const c of [base, ...EXT.map((e) => base + e), ...EXT.map((e) => path.join(base, "index" + e))]) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  }
  return null;
};

const graph: Record<string, string[]> = {};
const walk = (abs: string) => {
  const rel = path.relative(srcDir, abs);
  if (graph[rel]) return;
  graph[rel] = [];
  const text = fs.readFileSync(abs, "utf8");
  const specs = [...text.matchAll(/(?:^|\n)\s*(?:import|export)\s[^;]*?from\s*["']([^"']+)["']/g), ...text.matchAll(/import\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]);
  for (const s of specs) {
    const r = resolveImport(abs, s);
    if (r) { graph[rel].push(path.relative(srcDir, r)); walk(r); }
  }
};
const designsAbs = path.resolve(srcDir, designsFile);
walk(designsAbs);
const designModules = Object.keys(graph);
for (const e of extra) walk(path.resolve(srcDir, e));

const isComp = (v: unknown) => typeof v === "function" || (!!v && typeof v === "object" && "$$typeof" in (v as object));
const own = new Map<unknown, string>(), inObject = new Map<unknown, string>();
const designsRel = path.relative(srcDir, designsAbs);
let designs: Record<string, unknown> = {};
for (const rel of designModules) {
  const mod = await import(pathToFileURL(path.resolve(srcDir, rel)).href);
  if (rel === designsRel) designs = mod[designsExport];
  for (const v of Object.values(mod)) {
    if (isComp(v)) { if (!own.has(v) || own.get(v) === designsRel) own.set(v, rel); }
    else if (v && typeof v === "object") {
      for (const x of Object.values(v as object)) if (isComp(x) && (!inObject.has(x) || inObject.get(x) === designsRel)) inObject.set(x, rel);
    }
  }
}
if (!designs || typeof designs !== "object") throw new Error(`${designsFile} does not export ${designsExport}`);
const defining: Record<string, string> = {};
for (const [name, comp] of Object.entries(designs)) defining[name] = own.get(comp) ?? inObject.get(comp) ?? designsRel;
process.stdout.write(JSON.stringify({ graph, defining, designs: designsRel }));
