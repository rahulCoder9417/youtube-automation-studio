/* Talk to the studio's Modal side (modal/studio_modal.py). Uses the Modal CLI profile in MODAL_PROFILE
   (default "clipcrew", the one this project uses; see the project's CLAUDE.md). */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { STUDIO, tmp } from "./config.ts";

export type Event = { event: string; [k: string]: any };

export const modal = (cmd: "have" | "render" | "assemble" | "fetch" | "drop" | "sizes" | "stop", req: object, onEvent: (e: Event) => void = () => {}): Promise<Event> => {
  const reqFile = tmp("requests", `${cmd}-${process.pid}-${Date.now()}.json`);
  fs.writeFileSync(reqFile, JSON.stringify(req));
  return new Promise((resolve, reject) => {
    const p = spawn("uv", ["run", "-q", "--with", "modal", "python", path.join(STUDIO, "modal/studio_modal.py"), cmd, reqFile], {
      cwd: STUDIO, env: { ...process.env, MODAL_PROFILE: process.env.MODAL_PROFILE ?? "clipcrew" }, stdio: ["ignore", "pipe", "pipe"],
    });
    // If this command is stopped, stop the cloud side too (it then stops its machines).
    const forward = (sig: NodeJS.Signals) => () => { p.kill(sig); };
    const onInt = forward("SIGINT"), onTerm = forward("SIGTERM");
    process.on("SIGINT", onInt); process.on("SIGTERM", onTerm);
    let result: Event | null = null, buf = "", err = "";
    p.stdout.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!line.startsWith("@@")) continue;
        const e = JSON.parse(line.slice(2)) as Event;
        if (e.event === "result") result = e; else onEvent(e);
      }
    });
    p.stderr.on("data", (d) => { err = (err + d).slice(-6000); });
    p.on("close", (code) => {
      process.off("SIGINT", onInt); process.off("SIGTERM", onTerm);
      fs.rmSync(reqFile, { force: true });
      if (code === 0 && result) resolve(result);
      else reject(new Error(`Modal ${cmd} failed (exit ${code}):\n${err.split("\n").filter((l) => l.trim()).slice(-25).join("\n")}`));
    });
  });
};
