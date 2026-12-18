/* The selected shot: what it is, its words on screen, where it starts, its picture, its sounds, the music under it.
   Each change goes straight into the film's shot list file (one undo step each). */
import React, { useEffect, useState } from "react";
import { type Op, type Part, type TlShot, anchorFor, clock, cost } from "./lib";

type Props = {
  part: Part; shot: TlShot; fps: number; designs: string[]; library: { clips: string[]; images: string[] };
  playFrame: number;            // the playhead, in part frames
  edit: (part: number, ops: Op[], label: string, optimistic?: (s: TlShot) => void) => void;
  music: { part: number; index: number } | null; onSelectMusic: (m: { part: number; index: number } | null) => void;
};

/** A text box that saves when you leave it or press Enter (not on every key). */
const Field: React.FC<{ value: string; onSave: (v: string) => void; wide?: boolean; placeholder?: string; onLive?: (v: string) => void }> = ({ value, onSave, wide, placeholder, onLive }) => {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const save = () => { if (v !== value) onSave(v); };
  return <input type="text" value={v} placeholder={placeholder} style={wide ? { flex: 1 } : undefined}
    onChange={(e) => { setV(e.target.value); onLive?.(e.target.value); }} onBlur={save} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setV(value); }} />;
};
const Num: React.FC<{ value: number | undefined; onSave: (v: number | null) => void; step?: number }> = ({ value, onSave, step = 0.5 }) => {
  const [v, setV] = useState(value === undefined ? "" : String(value));
  useEffect(() => setV(value === undefined ? "" : String(value)), [value]);
  const save = () => { const n = v.trim() === "" ? null : Number(v); if (n !== (value ?? null) && (n === null || !Number.isNaN(n))) onSave(n); };
  return <input type="number" step={step} value={v} onChange={(e) => setV(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />;
};

export const ShotPanel: React.FC<Props> = ({ part, shot, fps, designs, library, playFrame, edit, music, onSelectMusic }) => {
  const scene = part.source?.scenes.find((s) => s.id === shot.scene);
  const i = Number(shot.key.slice(shot.scene.length + 1)) - 1;
  const src = scene?.shots[i];
  const pieces = part.pieces.filter((p) => p.key === shot.key);
  const todo = pieces.filter((p) => !p.stored);
  const at = { scene: shot.scene, shot: i };
  const n = part.n;
  const musicHere = part.timeline.music.map((m, k) => ({ m, k })).filter(({ m }) => m.from < shot.start + shot.dur && m.to > shot.start);
  const sel = music && music.part === n ? part.timeline.music[music.index] : null;
  const isLast = i === (scene?.shots.length ?? 1) - 1;

  if (!src) return <div className="panel"><h2>{shot.key}</h2><p className="err">{part.sourceError ?? "This shot is not written out in the shot list; change it in the file."}</p></div>;

  const splitAnchor = () => {           // the word nearest the playhead, inside this shot
    const words = shot.words.map((w, k) => ({ w, k, at: shot.start + w.f })).filter((x) => x.at > shot.start + 3 && x.at < shot.start + shot.dur - 3);
    if (!words.length) return null;
    const best = words.reduce((a, b) => (Math.abs(b.at - playFrame) < Math.abs(a.at - playFrame) ? b : a));
    return anchorFor(shot.words, best.k, -0.1);
  };
  const sfxRows: any[] = Array.isArray(src.sfx) ? src.sfx : [];
  const setSfx = (rows: any[], label: string) => edit(n, [{ op: "sfx", ...at, value: rows }], label);

  return (
    <div className="panel">
      <h2>Part {n} · {shot.key} <span className="dim">{clock(part.filmStart + shot.start, fps)} · {(shot.dur / fps).toFixed(2)} s</span></h2>
      <div>{todo.length ? <span className="tag todo">changed: renders {todo.length} piece{todo.length > 1 ? "s" : ""} (about ${cost(todo.reduce((a, p) => a + p.frames, 0)).toFixed(3)})</span>
        : <span className="tag ok">stored: nothing to render</span>}</div>

      <h3>Shot</h3>
      <div className="row"><label>design</label>
        <select value={shot.shot} onChange={(e) => edit(n, [{ op: "type", ...at, value: e.target.value }], "design")}>
          {designs.includes(shot.shot) ? null : <option>{shot.shot}</option>}
          {designs.map((d) => <option key={d}>{d}</option>)}
        </select></div>
      <div className="row"><label title="the spoken word this shot starts on">starts at</label>
        {i === 0 ? <span className="dim">start of the scene</span> : <Field value={String(src.at)} onSave={(v) => edit(n, [{ op: "at", ...at, value: v }], "cut")} wide />}</div>
      <div className="row dim" style={{ fontSize: 11 }}>Cuts sit about 0.1 s before a word: "jester-0.1", "jester#2-0.1". Or drag the shot's left edge on the timeline.</div>

      <h3>Words on screen</h3>
      {Object.entries(src.text).map(([k, v]) => (
        <div className="row" key={k}><label title={k}>{k}</label>
          {typeof v === "string" ? <Field value={v} wide onSave={(nv) => edit(n, [{ op: "text", ...at, key: k, value: nv }], `text ${k}`, (s) => { s.text = { ...s.text, [k]: nv }; })} />
            : <span className="dim">{JSON.stringify(v)}</span>}
        </div>
      ))}
      {Object.keys(src.text).length === 0 ? <div className="dim">none</div> : null}

      {Object.keys(src.cues).length ? <h3>Timing of things inside the shot</h3> : null}
      {Object.entries(src.cues).map(([k, v]) => (
        <div className="row" key={k}><label title={k}>{k}</label>
          {typeof v === "string" ? <Field value={v} wide onSave={(nv) => edit(n, [{ op: "cue", ...at, key: k, value: nv }], `cue ${k}`)} /> : <span className="dim">{JSON.stringify(v)}</span>}</div>
      ))}

      {(["clip", "img"] as const).map((kind) => Object.keys(shot[kind]).length ? (
        <React.Fragment key={kind}>
          <h3>{kind === "clip" ? "Clip" : "Picture"}</h3>
          {Object.entries(shot[kind]).map(([slot, file]) => (
            <div className="row" key={slot}><label>{slot}</label>
              <select value={file} onChange={(e) => edit(n, [{ op: "media", ...at, kind, slots: { ...shot[kind], [slot]: e.target.value } }], `${kind} ${slot}`)}>
                {(kind === "clip" ? library.clips : library.images).map((f) => <option key={f} value={f}>{f.split("/").pop()}</option>)}
              </select></div>
          ))}
        </React.Fragment>
      ) : null)}

      <h3>Sound effects</h3>
      {sfxRows.map((r, k) => (
        <div className="row" key={k}>
          <select value={r[0]} onChange={(e) => setSfx(sfxRows.map((x, j) => (j === k ? [e.target.value, ...x.slice(1)] : x)), "sfx")}>
            {(part.source?.sounds ?? []).map((s) => <option key={s}>{s}</option>)}
          </select>
          <Field value={String(r[1])} onSave={(v) => setSfx(sfxRows.map((x, j) => (j === k ? [x[0], v, ...x.slice(2)] : x)), "sfx")} />
          <Num value={r[2]} step={1} onSave={(v) => setSfx(sfxRows.map((x, j) => (j === k ? [x[0], x[1], v ?? 0, ...x.slice(3)] : x)), "sfx")} />
          <span className="dim">dB</span>
          <button title="remove" onClick={() => setSfx(sfxRows.filter((_, j) => j !== k), "sfx")}>×</button>
        </div>
      ))}
      <button onClick={() => setSfx([...sfxRows, [part.source?.sounds[0] ?? "pop", String(src.at === "start" ? "start" : src.at), -6]], "sfx")}>+ sound effect</button>

      <h3>Music under this shot</h3>
      {musicHere.length ? musicHere.map(({ m, k }) => (
        <div className="row" key={k}>
          <label title={m.file}>{m.file.split("/").pop()}</label>
          <Num value={m.db} step={1} onSave={(v) => v !== null && edit(n, [{ op: "music", index: k, key: "db", value: v }], "music")} />
          <span className="dim">dB under the voice</span>
          <button onClick={() => onSelectMusic({ part: n, index: k })}>select</button>
        </div>
      )) : <div className="dim">no music here</div>}
      {sel ? (
        <div style={{ marginTop: 6 }}>
          <div className="row"><label>fade in</label><Num value={sel.fadeIn} step={0.1} onSave={(v) => v !== null && edit(n, [{ op: "music", index: music!.index, key: "fadeIn", value: v }], "music")} /><span className="dim">s</span>
            <label>fade out</label><Num value={sel.fadeOut} step={0.1} onSave={(v) => v !== null && edit(n, [{ op: "music", index: music!.index, key: "fadeOut", value: v }], "music")} /><span className="dim">s</span></div>
        </div>
      ) : null}

      <h3>Scene {shot.scene}</h3>
      <div className="row"><label title="silence after the last word">pause</label><Num value={scene?.pad} step={0.05} onSave={(v) => edit(n, [{ op: "scene", scene: shot.scene, key: "pad", value: v }], "pause")} /><span className="dim">s after the voice</span></div>
      {scene?.hold !== undefined || !part.timeline.scenes.find((s) => s.id === shot.scene)?.voice
        ? <div className="row"><label title="length of a scene with no voice">hold</label><Num value={scene?.hold} step={0.1} onSave={(v) => edit(n, [{ op: "scene", scene: shot.scene, key: "hold", value: v }], "hold")} /><span className="dim">s</span></div> : null}

      <h3>Change the shot list</h3>
      <div className="row">
        <button disabled={!splitAnchor()} title="a copy of this shot starts at the word nearest the playhead" onClick={() => { const a = splitAnchor(); if (a) edit(n, [{ op: "split", ...at, at: a }], "split"); }}>Split at playhead</button>
        <button disabled={isLast} onClick={() => edit(n, [{ op: "merge", ...at }], "merge")}>Merge with next</button>
        <button disabled={(scene?.shots.length ?? 1) < 2} onClick={() => edit(n, [{ op: "delete", ...at }], "delete")}>Delete</button>
      </div>
      <div className="dim" style={{ fontSize: 11, marginTop: 8 }}>Design code: {pieces[0]?.design ?? "?"}</div>
    </div>
  );
};
