// Copied unchanged from ClipCrew (frontend/src/components/editor/draft-history.ts), the owner's own code.
// Undo and redo for what is being edited.
//
// Every change is one step back, except that changes with the same name made in quick
// succession (the letters of a word being typed, the moves of a drag) fold into one step.

export interface History<T> {
  /** Earlier states, the oldest first. */
  past: T[];
  present: T;
  /** States undone, the next one to redo first. */
  future: T[];
  /** The name of the last change and when it was made, while it can still take more. */
  last: { name: string; at: number } | null;
  /**
   * prompt-edit: a proposal shown but not yet kept (the AI editor's change). While `present` is
   * this state it is not saved; any other change, undo or redo makes a new history without it.
   */
  held?: T | null;
}

/** A change made within this long of the one before, with the same name, folds into it. */
export const COALESCE_MS = 1000;
/** How many steps back are kept. */
export const HISTORY_LIMIT = 200;

export function startHistory<T>(present: T): History<T> {
  return { past: [], present, future: [], last: null };
}

/**
 * The history after a change to `next`, made at `at` (milliseconds). `coalesce` names a change
 * that may fold into the one before.
 */
export function record<T>(history: History<T>, next: T, at: number, coalesce?: string): History<T> {
  if (Object.is(next, history.present)) return history;
  const folds =
    coalesce !== undefined &&
    history.last !== null &&
    history.last.name === coalesce &&
    at - history.last.at <= COALESCE_MS;
  return {
    past: folds ? history.past : [...history.past, history.present].slice(-HISTORY_LIMIT),
    present: next,
    future: [],
    last: coalesce === undefined ? null : { name: coalesce, at },
  };
}

export function undo<T>(history: History<T>): History<T> {
  const previous = history.past.at(-1);
  if (previous === undefined) return history;
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future],
    last: null,
  };
}

/** prompt-edit: the history after a change that is shown but held back from saving (`held`). */
export function propose<T>(history: History<T>, next: T, at: number): History<T> {
  const recorded = record(history, next, at);
  return recorded === history ? history : { ...recorded, held: recorded.present };
}

/** prompt-edit: the held proposal kept: saved like any change from now on. */
export function release<T>(history: History<T>): History<T> {
  return history.held ? { ...history, held: null } : history;
}

/** Whether the present state is a proposal held back from saving. */
export const isHeld = <T>(history: History<T>): boolean =>
  history.held !== undefined && history.held !== null && Object.is(history.held, history.present);

export function redo<T>(history: History<T>): History<T> {
  const [next, ...rest] = history.future;
  if (next === undefined) return history;
  return {
    past: [...history.past, history.present].slice(-HISTORY_LIMIT),
    present: next,
    future: rest,
    last: null,
  };
}
