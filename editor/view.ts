// Copied unchanged from ClipCrew (frontend/src/components/timeline/view.ts), the owner's own code.
// What part of a long video a zoomable timeline shows, and where things fall on it. Shared by
// the editor's studio timeline and the project page's whole-video timeline. Pure: no React.
//
// A view is "the time at the left edge" plus "how many milliseconds one pixel is"; the width is
// the timeline's on screen. Zooming keeps the time under the pointer where it is.

export interface TimelineView {
  /** Time at the left edge, in ms of the video. */
  startMs: number;
  /** Milliseconds per pixel: bigger is further out. */
  msPerPx: number;
  /** The timeline's width on screen, in px. */
  widthPx: number;
}

/** Closest in: 1 px is 2 ms (a frame at 30 fps is about 17 px). */
export const MIN_MS_PER_PX = 2;

/** How far out a view may go: the whole video fits, and never further. */
export function maxMsPerPx(durationMs: number, widthPx: number): number {
  return Math.max(MIN_MS_PER_PX, durationMs / Math.max(1, widthPx));
}

/** The view kept inside the video: zoom within its limits, the left edge not past either end. */
export function clampView(view: TimelineView, durationMs: number): TimelineView {
  const msPerPx = Math.min(
    maxMsPerPx(durationMs, view.widthPx),
    Math.max(MIN_MS_PER_PX, view.msPerPx),
  );
  const span = msPerPx * view.widthPx;
  const startMs = Math.max(0, Math.min(view.startMs, Math.max(0, durationMs - span)));
  return { startMs, msPerPx, widthPx: view.widthPx };
}

/** Where a time sits, in px from the left edge (may be outside 0..width). */
export function pxOf(view: TimelineView, ms: number): number {
  return (ms - view.startMs) / view.msPerPx;
}

/** The time at a point, in px from the left edge. */
export function msOf(view: TimelineView, px: number): number {
  return view.startMs + px * view.msPerPx;
}

/** The stretch of time on screen. */
export function visibleRange(view: TimelineView): { startMs: number; endMs: number } {
  return { startMs: view.startMs, endMs: view.startMs + view.msPerPx * view.widthPx };
}

/** A view showing `startMs..endMs` with `padPx` of room on each side. */
export function fitView(
  startMs: number,
  endMs: number,
  widthPx: number,
  durationMs: number,
  padPx = 24,
): TimelineView {
  const inner = Math.max(1, widthPx - 2 * padPx);
  const msPerPx = Math.max(1, endMs - startMs) / inner;
  return clampView({ startMs: startMs - padPx * msPerPx, msPerPx, widthPx }, durationMs);
}

/** Zoomed by `factor` (above 1 goes in) keeping the time at `anchorPx` under the pointer. */
export function zoomAround(
  view: TimelineView,
  factor: number,
  anchorPx: number,
  durationMs: number,
): TimelineView {
  const anchorMs = msOf(view, anchorPx);
  const msPerPx = view.msPerPx / factor;
  return clampView({ startMs: anchorMs - anchorPx * msPerPx, msPerPx, widthPx: view.widthPx }, durationMs);
}

/** Moved sideways by `dPx` (positive shows later times). */
export function panBy(view: TimelineView, dPx: number, durationMs: number): TimelineView {
  return clampView({ ...view, startMs: view.startMs + dPx * view.msPerPx }, durationMs);
}

/** Steps between ruler marks, in ms; the first that leaves at least `MIN_TICK_PX` between marks. */
const TICK_STEPS = [
  100, 250, 500, 1000, 2000, 5000, 10_000, 15_000, 30_000, 60_000, 120_000, 300_000, 600_000,
  900_000, 1_800_000, 3_600_000,
];
export const MIN_TICK_PX = 64;

export interface RulerTick {
  ms: number;
  /** A labelled mark (every one of these), or a small one between them. */
  major: boolean;
  label: string | null;
}

/** "1:05:03", "4:07", "0:12", "0:12.5" for times under a minute shown closer than a second. */
export function clockLabel(ms: number, withTenths = false): string {
  const total = Math.max(0, ms) / 1000;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = Math.floor(total % 60);
  const tenths = Math.floor((total * 10) % 10);
  const ss = String(s).padStart(2, "0");
  const base = h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
  return withTenths ? `${base}.${tenths}` : base;
}

/** The ruler's marks on screen: labelled ones, with four small ones between each two. */
export function rulerTicks(view: TimelineView): RulerTick[] {
  const step = TICK_STEPS.find((s) => s / view.msPerPx >= MIN_TICK_PX) ?? TICK_STEPS.at(-1)!;
  const minor = step / 5;
  const { startMs, endMs } = visibleRange(view);
  const ticks: RulerTick[] = [];
  for (let ms = Math.floor(startMs / minor) * minor; ms <= endMs; ms += minor) {
    const at = Math.round(ms);
    if (at < 0) continue;
    const major = Math.round(at / minor) % 5 === 0;
    ticks.push({ ms: at, major, label: major ? clockLabel(at, step < 1000) : null });
  }
  return ticks;
}

/**
 * How far in a view is, from 0 (the whole video fits) to 1 (closest in), on a log scale: what a
 * zoom slider shows. Each step of the slider then zooms by the same factor.
 */
export function zoomLevel(view: TimelineView, durationMs: number): number {
  const most = maxMsPerPx(durationMs, view.widthPx);
  if (most <= MIN_MS_PER_PX) return 1;
  const level = Math.log(most / view.msPerPx) / Math.log(most / MIN_MS_PER_PX);
  return Math.min(1, Math.max(0, level));
}

/** The milliseconds per pixel at a zoom `level` (see `zoomLevel`). */
export function msPerPxAtLevel(level: number, durationMs: number, widthPx: number): number {
  const most = maxMsPerPx(durationMs, widthPx);
  const at = Math.min(1, Math.max(0, level));
  return most * Math.pow(MIN_MS_PER_PX / most, at);
}

/**
 * The view that keeps a moving playhead on screen: unchanged while `ms` is inside it; once it
 * leaves, a page further on (or back), with `ms` a tenth of the way in from the left.
 */
export function followView(view: TimelineView, ms: number, durationMs: number): TimelineView | null {
  const { startMs, endMs } = visibleRange(view);
  if (ms >= startMs && ms <= endMs) return null;
  const span = endMs - startMs;
  const next = clampView({ ...view, startMs: ms - span * 0.1 }, durationMs);
  return next.startMs === view.startMs ? null : next;
}
