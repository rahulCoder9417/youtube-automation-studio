/* The whole film on one zoomable strip: parts, shots (with a picture from the stored piece when the laptop has it),
   the voice with its words, music and sound effects. Click to jump, wheel to zoom (shift + wheel to scroll),
   drag a shot's left edge to move its cut: it snaps to a word (0.1 s before it); hold Alt to place it freely. */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { type Part, type TlShot, anchorFor, clock } from "./lib";
import { type TimelineView, clampView, followView, msOf, pxOf, rulerTicks, zoomAround } from "./view";

type Props = {
  parts: Part[]; fps: number; totalFrames: number; frame: number; playing: boolean;
  selected: { part: number; key: string } | null; selectedMusic: { part: number; index: number } | null;
  waves: Record<number, number[]>;
  onSeek: (filmFrame: number) => void;
  onSelect: (part: number, key: string) => void;
  onSelectMusic: (part: number, index: number) => void;
  onMoveCut: (part: number, scene: string, shotIndex: number, anchor: string) => void;
};

const ROWS = { ruler: [0, 20], parts: [20, 38], shots: [38, 100], voice: [100, 150], music: [150, 174], sfx: [174, 196] } as const;
const H = 196;
const COLORS = ["#3b5a7a", "#5a3b7a", "#7a5a3b", "#3b7a5a", "#7a3b4a", "#4a7a3b", "#3b6a7a", "#6a7a3b"];

const shotIndex = (s: TlShot) => Number(s.key.slice(s.scene.length + 1)) - 1;

export const Timeline: React.FC<Props> = (p) => {
  const wrap = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(1200);
  const durMs = (p.totalFrames / p.fps) * 1000;
  const [view, setView] = useState<TimelineView>(() => ({ startMs: 0, msPerPx: durMs / 1200, widthPx: 1200 }));
  const [drag, setDrag] = useState<{ part: Part; shot: TlShot; prev: TlShot; next: TlShot | null; x: number; anchor: string; frame: number } | null>(null);
  const thumbs = useRef(new Map<string, HTMLImageElement | "loading" | "none">());
  const [, bump] = useState(0);
  const msOfFrame = (f: number) => (f / p.fps) * 1000;
  const frameOfMs = (ms: number) => Math.round((ms / 1000) * p.fps);

  useEffect(() => {
    const ro = new ResizeObserver(() => {
      const w = wrap.current!.clientWidth;
      setWidth(w);
      setView((v) => clampView({ ...v, widthPx: w, msPerPx: v.widthPx === 1200 && v.startMs === 0 ? durMs / w : v.msPerPx }, durMs));
    });
    ro.observe(wrap.current!);
    return () => ro.disconnect();
  }, [durMs]);

  useEffect(() => {   // keep the playhead on screen while playing
    if (!p.playing) return;
    const next = followView(view, msOfFrame(p.frame), durMs);
    if (next) setView(next);
  }, [p.frame, p.playing]);

  const shotsAt = useMemo(() => p.parts.flatMap((part) => part.timeline.shots.map((s) => ({ part, s }))), [p.parts]);

  // ---------------------------------------------------------------- draw
  useEffect(() => {
    const c = canvas.current!, dpr = window.devicePixelRatio || 1;
    c.width = width * dpr; c.height = H * dpr; c.style.height = `${H}px`;
    const g = c.getContext("2d")!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, width, H);
    g.font = "11px Inter, system-ui, sans-serif";
    const X = (filmFrame: number) => pxOf(view, msOfFrame(filmFrame));
    const pxPerSec = 1000 / view.msPerPx;
    // ruler
    g.fillStyle = "#9a968e";
    for (const t of rulerTicks(view)) {
      const x = pxOf(view, t.ms);
      g.fillRect(x, t.major ? 10 : 15, 1, t.major ? 10 : 5);
      if (t.label) g.fillText(t.label, x + 3, 10);
    }
    for (const part of p.parts) {
      const x0 = X(part.filmStart), x1 = X(part.filmStart + part.frames);
      if (x1 < 0 || x0 > width) continue;
      const col = COLORS[(part.n - 1) % COLORS.length];
      // part band
      g.fillStyle = col; g.fillRect(x0, ROWS.parts[0], x1 - x0 - 1, ROWS.parts[1] - ROWS.parts[0] - 2);
      g.fillStyle = "#fff"; g.save(); g.beginPath(); g.rect(x0, ROWS.parts[0], x1 - x0, 18); g.clip();
      g.fillText(`${part.n}. ${part.title}`, Math.max(x0, 0) + 4, ROWS.parts[0] + 12); g.restore();
      // shots
      const byKey = new Map(part.pieces.map((pc) => [pc.key, pc]));
      for (const s of part.timeline.shots) {
        const a = X(part.filmStart + s.start), b = X(part.filmStart + s.start + s.dur);
        if (b < 0 || a > width) continue;
        const [y0, y1] = ROWS.shots, sel = p.selected?.part === part.n && p.selected.key === s.key;
        const pc = byKey.get(s.key);
        g.fillStyle = sel ? "#d2a04e" : pc && !pc.stored ? "#6b4a1e" : "#2c3138";
        g.fillRect(a, y0, Math.max(1, b - a - 1), y1 - y0);
        if (pc?.local && b - a > 36) {
          let im = thumbs.current.get(pc.label);
          if (!im) {
            const img = new Image(); thumbs.current.set(pc.label, "loading");
            img.onload = () => { thumbs.current.set(pc.label, img); bump((n) => n + 1); };
            img.onerror = () => thumbs.current.set(pc.label, "none");
            img.src = `/thumb/${pc.label}.jpg`;
          } else if (im !== "loading" && im !== "none") {
            const w = Math.min(b - a - 3, ((y1 - y0 - 4) * 16) / 9);
            g.globalAlpha = sel ? 0.55 : 0.9; g.drawImage(im, a + 1, y0 + 2, w, y1 - y0 - 4); g.globalAlpha = 1;
          }
        }
        if (b - a > 30) {
          g.save(); g.beginPath(); g.rect(a, y0, b - a - 2, y1 - y0); g.clip();
          g.fillStyle = sel ? "#1a1a1a" : "#e6e2da";
          g.fillText(s.shot, a + 3, y1 - 6);
          g.restore();
        }
      }
      // voice wave and words
      const wave = p.waves[part.n];
      const [vy0, vy1] = ROWS.voice, mid = (vy0 + vy1) / 2 + 6;
      if (wave) {
        g.fillStyle = "#4f6f62";
        const i0 = Math.max(0, Math.floor(((view.startMs - msOfFrame(part.filmStart)) / 1000) * 100));
        const i1 = Math.min(wave.length, Math.ceil(((view.startMs + view.msPerPx * width - msOfFrame(part.filmStart)) / 1000) * 100));
        const step = Math.max(1, Math.floor(i1 - i0) / width);
        for (let i = i0; i < i1; i += step) {
          let m = 0; for (let j = Math.floor(i); j < Math.min(wave.length, Math.floor(i + step)); j++) m = Math.max(m, wave[j]);
          const x = pxOf(view, msOfFrame(part.filmStart) + i * 10), h = (m / 255) * 20;
          g.fillRect(x, mid - h, Math.max(1, step / (view.msPerPx / 10)), 2 * h);
        }
      }
      if (pxPerSec > 45) {
        g.fillStyle = "#cfcac0";
        let lastX = -1e9;
        for (const s of part.timeline.shots) {
          if (shotIndex(s) !== 0) continue;        // a scene's words, once
          for (const w of s.words) {
            const x = X(part.filmStart + s.start + w.f);
            if (x < -50 || x > width || x < lastX + 4) continue;
            g.fillRect(x, vy0 + 1, 1, 6); g.fillText(w.w, x + 2, vy0 + 10); lastX = x + g.measureText(w.w).width;
          }
        }
      }
      // music
      part.timeline.music.forEach((m, i) => {
        const a = X(part.filmStart + m.from), b = X(part.filmStart + m.to);
        if (b < 0 || a > width) return;
        const sel = p.selectedMusic?.part === part.n && p.selectedMusic.index === i;
        g.fillStyle = sel ? "#d2a04e" : "#3d4c6b";
        g.fillRect(a, ROWS.music[0] + 3, Math.max(1, b - a - 1), 16);
        if (b - a > 60) { g.fillStyle = sel ? "#1a1a1a" : "#dfe6f5"; g.fillText(`♪ ${m.file.split("/").pop()} ${m.db} dB`, a + 4, ROWS.music[0] + 15); }
      });
      // sound effects
      for (const s of part.timeline.sfx) {
        const x = X(part.filmStart + s.frame);
        if (x < 0 || x > width) continue;
        g.fillStyle = "#b07a4a"; g.fillRect(x, ROWS.sfx[0] + 2, 2, 12);
        if (pxPerSec > 80) { g.fillStyle = "#9a968e"; g.fillText(s.name, x + 4, ROWS.sfx[0] + 13); }
      }
    }
    // drag ghost
    if (drag) {
      g.fillStyle = "#ff5a5a"; g.fillRect(X(drag.part.filmStart + drag.frame), ROWS.shots[0], 2, H - ROWS.shots[0]);
      g.fillStyle = "#ffb3b3"; g.fillText(`cut at "${drag.anchor}"`, X(drag.part.filmStart + drag.frame) + 5, ROWS.shots[0] + 12);
    }
    // playhead
    const px = X(p.frame);
    g.fillStyle = "#ffffff"; g.fillRect(px, 0, 1.5, H);
    // row names
    g.fillStyle = "rgba(21,23,26,0.75)"; g.fillRect(0, ROWS.voice[0], 40, 12); g.fillRect(0, ROWS.music[0], 40, 12); g.fillRect(0, ROWS.sfx[0], 40, 12);
    g.fillStyle = "#9a968e"; g.fillText("voice", 3, ROWS.voice[0] + 10); g.fillText("music", 3, ROWS.music[0] + 10); g.fillText("sfx", 3, ROWS.sfx[0] + 10);
  });

  // ---------------------------------------------------------------- input
  const hit = (e: React.MouseEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    return { x, y, frame: Math.max(0, Math.min(p.totalFrames - 1, frameOfMs(msOf(view, x)))) };
  };
  const findShot = (filmFrame: number) => shotsAt.find(({ part, s }) => filmFrame >= part.filmStart + s.start && filmFrame < part.filmStart + s.start + s.dur);

  const snap = (part: Part, prev: TlShot, next: TlShot | null, shot: TlShot, partFrame: number, free: boolean) => {
    const words = prev.words.map((w) => ({ ...w, at: prev.start + w.f }));      // the scene's words, in part frames
    const lo = prev.start + 1, hi = (next ? next.start : shot.start + shot.dur) - 1;
    let best = -1, bestD = 1e9;
    words.forEach((w, i) => { const d = Math.abs(w.at - 3 - partFrame); if (d < bestD) { bestD = d; best = i; } });
    if (best < 0) return null;
    const offset = free ? (partFrame - words[best].at) / p.fps : -0.1;
    const frame = Math.max(lo, Math.min(hi, free ? partFrame : words[best].at - 3));
    return { anchor: anchorFor(prev.words, best, offset), frame };
  };

  const onDown = (e: React.MouseEvent) => {
    const h = hit(e);
    if (h.y >= ROWS.shots[0] && h.y < ROWS.shots[1]) {
      const f = findShot(h.frame);
      if (f) {
        const { part, s } = f;
        const edge = pxOf(view, msOfFrame(part.filmStart + s.start));
        const list = part.timeline.shots, i = list.indexOf(s);
        if (Math.abs(h.x - edge) < 6 && shotIndex(s) > 0) {
          setDrag({ part, shot: s, prev: list[i - 1], next: list[i + 1]?.scene === s.scene ? list[i + 1] : null, x: h.x, anchor: "", frame: s.start });
          return;
        }
        p.onSelect(part.n, s.key);
      }
    }
    if (h.y >= ROWS.music[0] && h.y < ROWS.music[1]) {
      for (const part of p.parts) part.timeline.music.forEach((m, i) => {
        if (h.frame >= part.filmStart + m.from && h.frame < part.filmStart + m.to) p.onSelectMusic(part.n, i);
      });
    }
    p.onSeek(h.frame);
  };
  const onMove = (e: React.MouseEvent) => {
    if (!drag) {
      const h = hit(e);
      const f = h.y >= ROWS.shots[0] && h.y < ROWS.shots[1] ? findShot(h.frame) : null;
      canvas.current!.style.cursor = f && shotIndex(f.s) > 0 && Math.abs(h.x - pxOf(view, msOfFrame(f.part.filmStart + f.s.start))) < 6 ? "ew-resize" : "crosshair";
      return;
    }
    const h = hit(e);
    const r = snap(drag.part, drag.prev, drag.next, drag.shot, h.frame - drag.part.filmStart, e.altKey);
    if (r) setDrag({ ...drag, ...r });
  };
  const onUp = () => {
    if (!drag) return;
    if (drag.anchor && drag.frame !== drag.shot.start) p.onMoveCut(drag.part.n, drag.shot.scene, shotIndex(drag.shot), drag.anchor);
    setDrag(null);
  };
  useEffect(() => {
    const c = canvas.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = c.getBoundingClientRect();
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        setView((v) => clampView({ ...v, startMs: v.startMs + (e.deltaX || e.deltaY) * v.msPerPx }, durMs));
      } else setView((v) => zoomAround(v, Math.exp(-e.deltaY * 0.002), e.clientX - r.left, durMs));
    };
    c.addEventListener("wheel", onWheel, { passive: false });
    return () => c.removeEventListener("wheel", onWheel);
  }, [durMs]);

  return (
    <div className="timeline" ref={wrap}>
      <canvas ref={canvas} onMouseDown={onDown} onMouseMove={onMove} onMouseUp={onUp} onMouseLeave={() => setDrag(null)} />
      <div style={{ position: "absolute", right: 6, top: 2, display: "flex", gap: 4 }}>
        <button title="Zoom out" onClick={() => setView((v) => zoomAround(v, 1 / 1.6, width / 2, durMs))}>−</button>
        <button title="Zoom in" onClick={() => setView((v) => zoomAround(v, 1.6, pxOf(v, msOfFrame(p.frame)), durMs))}>+</button>
        <button title="Whole film" onClick={() => setView(clampView({ startMs: 0, msPerPx: durMs / width, widthPx: width }, durMs))}>all</button>
        <span className="dim" style={{ alignSelf: "center" }}>{clock(p.frame, p.fps)}</span>
      </div>
    </div>
  );
};
