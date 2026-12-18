/* The film's footage: every clip and picture with its licence and how often it is used; put one into the selected
   shot; add a new clip from a link (cut on the VPS, licence written into the film's ASSETS file). */
import React, { useEffect, useMemo, useState } from "react";
import { type TlShot, api } from "./lib";

export type Item = { file: string; kind: "clip" | "img"; licence: string | null; from: string | null; used: number };

type Props = {
  shot: TlShot | null; part: number; parts: number[]; log: (s: string) => void; version: number;
  use: (kind: "clip" | "img", slot: string, file: string) => void;
};

export const Footage: React.FC<Props> = ({ shot, part, parts, log, version, use }) => {
  const [items, setItems] = useState<Item[]>([]);
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<"all" | "clip" | "img">("all");
  const [form, setForm] = useState({ link: "", name: "", start: "0", seconds: "4", look: "HD", licence: "", part: String(part) });
  useEffect(() => { api<Item[]>("/api/library").then(setItems).catch((e) => log(`! ${e.message}`)); }, [version]);
  useEffect(() => setForm((f) => ({ ...f, part: String(part) })), [part]);
  const shown = useMemo(() => items.filter((x) => (kind === "all" || x.kind === kind) && (!q || (x.file + " " + (x.licence ?? "")).toLowerCase().includes(q.toLowerCase()))), [items, q, kind]);
  const slots = (k: "clip" | "img") => (shot ? Object.keys(shot[k]) : []);
  const missing = items.filter((x) => !x.licence);

  const add = () => {
    api("/api/footage", { ...form, start: Number(form.start), seconds: Number(form.seconds), part: Number(form.part) })
      .then(() => log(`adding ${form.name}...`)).catch((e) => log(`! ${e.message}`));
  };
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm({ ...form, [k]: e.target.value });

  return (
    <div>
      <div className="row">
        <input type="text" placeholder="search names and licences" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: 1 }} />
        <select value={kind} onChange={(e) => setKind(e.target.value as "all")}><option value="all">all</option><option value="clip">clips</option><option value="img">pictures</option></select>
      </div>
      <div className="dim" style={{ fontSize: 11, margin: "4px 0" }}>
        {items.length} files · {missing.length ? <span className="err">{missing.length} without a licence line: {missing.map((x) => x.file.split("/").pop()).join(", ")}</span> : "all have a licence line"}
      </div>
      <div className="grid">
        {shown.map((x) => (
          <div className="item" key={x.file} title={x.licence ? `${x.licence}\n(${x.from})` : "no licence line found in the ASSETS files"}>
            <img loading="lazy" src={`/libthumb/${x.file}.jpg`} alt="" />
            <div className="name">{x.file.split("/").pop()} {x.used ? <span className="dim">· used {x.used}×</span> : <span className="dim">· not used</span>}</div>
            <div className={x.licence ? "lic" : "lic err"}>{x.licence ?? "no licence found"}</div>
            {slots(x.kind).map((s) => <button key={s} onClick={() => use(x.kind, s, x.file)}>use as {s}</button>)}
          </div>
        ))}
      </div>

      <h3>Add a clip from a link</h3>
      <div className="dim" style={{ fontSize: 11 }}>archive.org item page, Wikimedia Commons file page, or a direct .mp4/.webm link. Only the piece is cut, on the VPS. Free licences only (public domain, CC0, CC BY, CC BY-SA, or a stock licence).</div>
      <div className="row"><label>link</label><input type="text" value={form.link} onChange={set("link")} placeholder="https://archive.org/details/..." /></div>
      <div className="row"><label>name</label><input type="text" value={form.name} onChange={set("name")} placeholder="small letters and -" />
        <label>part</label><select value={form.part} onChange={set("part")}>{parts.map((n) => <option key={n}>{n}</option>)}</select></div>
      <div className="row"><label>from</label><input type="number" value={form.start} onChange={set("start")} /><span className="dim">s, for</span><input type="number" value={form.seconds} onChange={set("seconds")} /><span className="dim">s</span>
        <select value={form.look} onChange={set("look")}><option value="HD">colour, 16:9</option><option value="OLD">old film, 4:3</option></select></div>
      <div className="row"><label>licence</label><input type="text" value={form.licence} onChange={set("licence")} placeholder="e.g. Public domain (1924 US film), archive.org" /></div>
      <button className="primary" disabled={!form.link || !form.name || !form.licence} onClick={add}>Add clip</button>
    </div>
  );
};
