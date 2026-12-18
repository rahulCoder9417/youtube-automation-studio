/* Content hashes. A file's hash is cached by size and modification time, so the 1 GB of media is read once. */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./config.ts";

export const sha = (s: string | Buffer) => crypto.createHash("sha256").update(s).digest("hex");

/** JSON with sorted keys, so the same data always gives the same text. */
export const stable = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v as object).sort().filter((k) => (v as any)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stable((v as any)[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
};

const CACHE = tmp("hashes.json");
let cache: Record<string, [number, number, string]> | null = null;
let dirty = false;

const load = () => {
  if (!cache) {
    try { cache = JSON.parse(fs.readFileSync(CACHE, "utf8")); } catch { cache = {}; }
  }
  return cache!;
};

/** sha1 of a file's bytes (sha1 is what the media store on Modal is keyed by). */
export const fileHash = (abs: string): string => {
  const c = load();
  const st = fs.statSync(abs);
  const hit = c[abs];
  if (hit && hit[0] === st.size && hit[1] === st.mtimeMs) return hit[2];
  const h = crypto.createHash("sha1").update(fs.readFileSync(abs)).digest("hex");
  c[abs] = [st.size, st.mtimeMs, h];
  dirty = true;
  return h;
};

/** Hash of a file, or of every file in a folder (by relative name and content). */
export const pathHash = (abs: string): string => {
  if (!fs.statSync(abs).isDirectory()) return fileHash(abs);
  const files = fs.readdirSync(abs, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile()).map((d) => path.join(d.parentPath, d.name)).sort();
  return sha(files.map((f) => `${path.relative(abs, f)}:${fileHash(f)}`).join("\n"));
};

export const saveHashes = () => {
  if (!dirty || !cache) return;
  fs.writeFileSync(CACHE + ".part", JSON.stringify(cache));
  fs.renameSync(CACHE + ".part", CACHE);
  dirty = false;
};
process.on("exit", saveHashes);
