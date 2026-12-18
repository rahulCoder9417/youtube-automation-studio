/* The editor page (studio edit <film>). Preview: a Remotion Player drawing the film's own shot designs, half size,
   with the part's mixed sound playing alongside. Every change is written into the film's shot list files. */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Player, type PlayerRef } from "@remotion/player";
import { Sequence } from "remotion";
import { SHOTS } from "@film";
import { Strip } from "../remotion/Root";
import { Fonts } from "../remotion/Piece";
import { type History, record, redo, startHistory, undo } from "./history";
import { type Op, type Part, type State, type TlShot, api, clock, cost, parseClock } from "./lib";
import { ShotPanel } from "./ShotPanel";
import { Timeline } from "./Timeline";

/** The part without the film's grade, grain and flicker: lighter for a weak laptop. */
const StripLite: React.FC<{ tl: { shots: (TlShot & { start: number })[] } | null }> = ({ tl }) => (
  <Fonts>{(tl?.shots ?? []).map((s) => {
    const C = SHOTS[s.shot];
    return <Sequence key={s.key} from={s.start} durationInFrames={s.dur}><Sequence from={0} durationInFrames={s.dur}>
      {C ? <C cues={s.cues} text={s.text} clip={s.clip} img={s.img} words={s.words} dur={s.dur} /> : null}
    </Sequence></Sequence>;
  })}</Fonts>
);

type Texts = Record<number, string>;

const App: React.FC = () => {
  const [st, setSt] = useState<State | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [frame, setFrame] = useState(0);                 // film frame of the playhead
  const [playing, setPlaying] = useState(false);
  const [sel, setSel] = useState<{ part: number; key: string } | null>(null);
  const [music, setMusic] = useState<{ part: number; index: number } | null>(null);
  const [waves, setWaves] = useState<Record<number, number[]>>({});
  const [hist, setHist] = useState<History<Texts> | null>(null);
  const [look, setLook] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [real, setReal] = useState<{ url: string; part: number | null } | null>(null);
  const [lastRender, setLastRender] = useState<{ url: string; part: number | null } | null>(null);
  const [scope, setScope] = useState<"part" | "film">("part");
  const [timeBox, setTimeBox] = useState("");
  const player = useRef<PlayerRef>(null), audio = useRef<HTMLAudioElement>(null), video = useRef<HTMLVideoElement>(null), logBox = useRef<HTMLDivElement>(null);
  useEffect(() => { logBox.current?.scrollTo(0, logBox.current.scrollHeight); }, [log]);
  const pendingSeek = useRef<number | null>(null);
  const histRef = useRef(hist); histRef.current = hist;

  const say = (s: string) => setLog((l) => [...l.slice(-200), s]);
  const load = useCallback(async () => {
    const s = await api<State>("/api/state");
    setSt(s);
    setHist((h) => h ?? startHistory(Object.fromEntries(s.parts.map((p) => [p.n, p.text]))));
    return s;
  }, []);
  useEffect(() => { load().catch((e) => setErr(String(e))); }, []);

  const fps = st?.film.fps ?? 30;
  const part: Part | null = useMemo(() => st?.parts.find((p) => frame >= p.filmStart && frame < p.filmStart + p.frames) ?? st?.parts.at(-1) ?? null, [st, frame]);
  const partFrame = part ? frame - part.filmStart : 0;
  const shot = useMemo(() => {
    if (!st || !sel) return null;
    const p = st.parts.find((x) => x.n === sel.part);
    return p?.timeline.shots.find((s) => s.key === sel.key) ?? null;
  }, [st, sel]);
  const selPart = st?.parts.find((p) => p.n === sel?.part) ?? null;

  useEffect(() => {   // the voice waveform of each part, once
    if (!st) return;
    for (const p of st.parts) if (!waves[p.n]) api<number[]>(`/api/wave/${p.n}`).then((w) => setWaves((x) => ({ ...x, [p.n]: w })));
  }, [st]);

  const setPart = (p: Part) => setSt((s) => {
    if (!s) return s;
    const parts = s.parts.map((x) => (x.n === p.n ? p : x));
    let at = 0;
    for (const x of parts) { x.filmStart = at; at += x.frames; }
    return { ...s, parts, totalFrames: at };
  });

  // ---------------------------------------------------------------- live updates from the server
  useEffect(() => {
    const es = new EventSource("/events");
    es.onmessage = async (m) => {
      const e = JSON.parse(m.data);
      if (e.type === "reload") location.reload();
      if (e.type === "changed") {
        const p = await api<Part>(`/api/state/part?n=${e.part}`);
        setPart(p);
        if (e.outside) { say(`part ${e.part} was changed outside the editor (reloaded)`); setHist((h) => h && record(h, { ...h.present, [p.n]: p.text }, Date.now())); }
      }
      if (e.type === "sound") setSt((s) => s && ({ ...s, parts: s.parts.map((p) => (p.n === e.part ? { ...p, sound: e.url } : p)) }));
      if (e.type === "stored") load();
      if (e.type === "error") say(`! ${e.message}`);
      if (e.type === "render") {
        if (e.phase === "start") { setBusy("rendering"); say(`--- render ${e.parts ? `part ${e.parts.join(", ")}` : "whole film"}`); }
        if (e.phase === "log") say(e.line);
        if (e.phase === "error") { setBusy(null); say(`! render failed: ${e.message}`); }
        if (e.phase === "done") {
          setBusy(null);
          const r = e.report;
          say(`done: ${r.rendered} rendered, ${r.reused} reused, ${r.fetched} downloaded; ${r.seconds.toFixed(0)} s; cloud about $${r.cost.toFixed(3)}`);
          if (e.url) setLastRender({ url: e.url, part: e.report.name.match(/-part-(\d+)$/) ? Number(e.report.name.match(/-part-(\d+)$/)[1]) : null });
          load();
        }
      }
    };
    return () => es.close();
  }, []);

  // ---------------------------------------------------------------- edits and undo
  const edit = async (n: number, ops: Op[], label: string, optimistic?: (s: TlShot) => void) => {
    if (optimistic && sel) {           // show a word change at once, before the file is rebuilt
      setSt((s) => s && ({ ...s, parts: s.parts.map((p) => p.n !== n ? p : { ...p, timeline: { ...p.timeline, shots: p.timeline.shots.map((x) => { if (x.key !== sel.key) return x; const c = { ...x }; optimistic(c); return c; }) } }) }));
    }
    try {
      const r = await api<{ part: Part }>("/api/edit", { part: n, ops });
      setPart(r.part);
      setHist((h) => h && record(h, { ...h.present, [n]: r.part.text }, Date.now()));
      say(`changed ${label} in part ${n}`);
    } catch (e) { say(`! ${(e as Error).message}`); load(); }
  };
  const travel = async (dir: "undo" | "redo") => {
    const h = histRef.current;
    if (!h) return;
    const next = dir === "undo" ? undo(h) : redo(h);
    if (next === h) return;
    for (const [k, text] of Object.entries(next.present)) {
      if (h.present[Number(k)] === text) continue;
      const r = await api<{ part: Part }>("/api/write", { part: Number(k), text });
      setPart(r.part);
    }
    setHist(next);
    say(dir === "undo" ? "undone" : "redone");
  };

  // ---------------------------------------------------------------- playback
  const seek = (f: number) => {
    if (!st) return;
    const target = Math.max(0, Math.min(st.totalFrames - 1, f));
    const p = st.parts.find((x) => target >= x.filmStart && target < x.filmStart + x.frames)!;
    setFrame(target);
    if (real && video.current) video.current.currentTime = (real.part ? target - p.filmStart : target) / fps;
    if (p.n === part?.n) { player.current?.seekTo(target - p.filmStart); if (audio.current) audio.current.currentTime = (target - p.filmStart) / fps; }
    else pendingSeek.current = target - p.filmStart;      // the player for that part mounts first
  };
  useEffect(() => {   // after switching part
    if (pendingSeek.current !== null && player.current) { player.current.seekTo(pendingSeek.current); if (audio.current) audio.current.currentTime = pendingSeek.current / fps; pendingSeek.current = null; }
  });
  useEffect(() => {
    const pl = player.current, au = audio.current;
    if (!pl || !au || !part) return;
    let lastSet = 0;
    const onFrame = (e: { detail: { frame: number } }) => {
      const now = performance.now();
      if (now - lastSet > 90) { lastSet = now; setFrame(part.filmStart + e.detail.frame); }
      if (!au.paused && Math.abs(au.currentTime - e.detail.frame / fps) > 0.15) au.currentTime = e.detail.frame / fps;
    };
    const onPlay = () => { au.currentTime = pl.getCurrentFrame() / fps; au.play().catch(() => {}); setPlaying(true); };
    const onPause = () => { au.pause(); setPlaying(false); setFrame(part.filmStart + pl.getCurrentFrame()); };
    const onSeeked = (e: { detail: { frame: number } }) => { au.currentTime = e.detail.frame / fps; };
    const onEnded = () => { au.pause(); const next = st?.parts.find((x) => x.n === part.n + 1); if (next) { pendingSeek.current = 0; setFrame(next.filmStart); setTimeout(() => player.current?.play(), 300); } else setPlaying(false); };
    pl.addEventListener("frameupdate", onFrame); pl.addEventListener("play", onPlay); pl.addEventListener("pause", onPause);
    pl.addEventListener("seeked", onSeeked); pl.addEventListener("ended", onEnded);
    return () => { pl.removeEventListener("frameupdate", onFrame); pl.removeEventListener("play", onPlay); pl.removeEventListener("pause", onPause); pl.removeEventListener("seeked", onSeeked); pl.removeEventListener("ended", onEnded); };
  }, [part?.n, part?.filmStart, look, real, st]);
  const toggle = () => {
    if (real && video.current) { video.current.paused ? video.current.play() : video.current.pause(); return; }
    const pl = player.current;
    if (pl) pl.isPlaying() ? pl.pause() : pl.play();
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).matches("input, textarea, select")) return;
      if (e.key === " ") { e.preventDefault(); toggle(); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); travel(e.shiftKey ? "redo" : "undo"); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") { e.preventDefault(); travel("redo"); }
      if (e.key === "ArrowRight") seek(frame + (e.shiftKey ? fps : 1));
      if (e.key === "ArrowLeft") seek(frame - (e.shiftKey ? fps : 1));
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  });

  if (err) return <div className="banner">{err}</div>;
  if (!st || !part) return <div className="top">loading the film…</div>;

  const scopeParts = scope === "part" ? st.parts.filter((p) => p.n === part.n) : st.parts;
  const todo = scopeParts.flatMap((p) => p.pieces.filter((x) => !x.stored));
  const todoFrames = todo.reduce((a, p) => a + p.frames, 0);
  const tl = part.timeline;
  const stripTl = { totalFrames: tl.totalFrames, shots: tl.shots };

  return (
    <>
      <div className="top">
        <h1>{st.film.title}</h1>
        <form onSubmit={(e) => { e.preventDefault(); try { seek(Math.round(parseClock(timeBox) * fps)); } catch { /* ignore */ } }}>
          <input type="text" placeholder="go to 3:20" value={timeBox} onChange={(e) => setTimeBox(e.target.value)} style={{ width: 90 }} />
        </form>
        <span className="dim">{clock(frame, fps)} / {clock(st.totalFrames, fps, false)} · part {part.n}: {part.title}</span>
        <button disabled={!hist?.past.length} onClick={() => travel("undo")} title="Ctrl+Z">Undo</button>
        <button disabled={!hist?.future.length} onClick={() => travel("redo")} title="Ctrl+Shift+Z">Redo</button>
        <span className="grow" />
        <select value={scope} onChange={(e) => setScope(e.target.value as "part" | "film")}>
          <option value="part">this part ({part.n})</option><option value="film">whole film</option>
        </select>
        <span className={todo.length ? "tag todo" : "tag ok"}>{todo.length ? `${todo.length} shot${todo.length > 1 ? "s" : ""} to render, about $${cost(todoFrames).toFixed(3)}` : "nothing to render"}</span>
        <button className="primary" disabled={!!busy} onClick={() => api("/api/render", scope === "part" ? { parts: [part.n] } : {}).catch((e) => say(`! ${e.message}`))}>
          {busy ? "Rendering…" : "Render changes"}</button>
        <span className="dim">spent ${st.spent.toFixed(2)}</span>
      </div>
      <div className="main">
        <div className="preview">
          <div className="stage">
            {real ? <video ref={video} src={real.url} controls onLoadedMetadata={(e) => { (e.target as HTMLVideoElement).currentTime = (real.part ? partFrame : frame) / fps; }} />
              : <Player key={`${part.n}-${look}`} ref={player} component={(look ? Strip : StripLite) as React.FC<any>} inputProps={{ tl: stripTl }}
                durationInFrames={Math.max(1, part.frames)} compositionWidth={st.film.width} compositionHeight={st.film.height} fps={fps}
                style={{ width: 960, height: 540 }} initialFrame={Math.min(partFrame, part.frames - 1)} clickToPlay={false} />}
          </div>
          <audio ref={audio} src={part.sound} preload="auto" />
          <div className="controls">
            <button onClick={toggle} style={{ width: 70 }}>{playing ? "Pause" : "Play"}</button>
            <button onClick={() => seek(frame - fps)}>−1 s</button><button onClick={() => seek(frame + fps)}>+1 s</button>
            <label className="dim"><input type="checkbox" checked={look} onChange={(e) => setLook(e.target.checked)} /> film look (grain, grade)</label>
            {lastRender ? <button onClick={() => setReal(real ? null : lastRender)}>{real ? "Back to live preview" : "Watch the real render"}</button> : null}
            <span className="dim">{real ? "real rendered file" : "live preview (half size)"}</span>
          </div>
        </div>
        {shot && selPart ? <ShotPanel part={selPart} shot={shot} fps={fps} designs={Object.keys(SHOTS)} library={st.library}
          playFrame={frame - selPart.filmStart} edit={edit} music={music} onSelectMusic={setMusic} />
          : <div className="panel"><h2>Click a shot on the timeline</h2><p className="dim">Change its words, its cut, its picture, its sounds or the music under it.
            Every change is saved into the film's shot list (<code>{`parts/part${part.n}.ts`}</code>) at once, so Claude and the editor change the same files.
            "Render changes" makes only the shots that changed.</p>
            <p className="dim">Keys: space play/pause, ←/→ one frame (shift: one second), Ctrl+Z undo, Ctrl+Shift+Z redo.</p></div>}
      </div>
      <Timeline parts={st.parts} fps={fps} totalFrames={st.totalFrames} frame={frame} playing={playing} selected={sel} selectedMusic={music} waves={waves}
        onSeek={seek} onSelect={(n, key) => { setSel({ part: n, key }); setMusic(null); }} onSelectMusic={(n, index) => setMusic({ part: n, index })}
        onMoveCut={(n, scene, shotIndex, anchor) => edit(n, [{ op: "at", scene, shot: shotIndex, value: anchor }], `cut to "${anchor}"`)} />
      <div className="log" ref={logBox}>{log.map((l, i) => <div key={i} className={l.startsWith("!") ? "err" : undefined}>{l}</div>)}</div>
    </>
  );
};

createRoot(document.getElementById("root")!).render(<App />);
