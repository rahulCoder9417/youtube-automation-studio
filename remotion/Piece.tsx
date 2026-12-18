/* How ONE shot is drawn. This file is part of every piece's label: changing it re-renders every film, so change it
   only on purpose. Everything a shot shows depends only on the frame inside the shot, so a shot that only moves
   earlier or later in the film looks exactly the same and keeps its stored piece. "@film" is a small file the studio
   writes for each film (src/bundle.ts): that film's shot designs, look and fonts. */
import React, { useEffect, useState } from "react";
import { Sequence } from "remotion";
import { Look, SHOTS, loadFonts } from "@film";

export type PieceShot = {
  shot: string; dur: number;
  cues: Record<string, number>; text: Record<string, string>; clip: Record<string, string>; img: Record<string, string>;
  words: { w: string; f: number; e: number }[];
};

export const Fonts: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [ok, setOk] = useState(false);
  useEffect(() => { loadFonts().then(() => setOk(true)); }, []);
  return ok ? <>{children}</> : null;
};

const One: React.FC<{ s: PieceShot }> = ({ s }) => {
  const Comp = SHOTS[s.shot];
  if (!Comp) throw new Error(`No shot design called ${s.shot}`);
  return <Comp cues={s.cues} text={s.text} clip={s.clip} img={s.img} words={s.words} dur={s.dur} />;
};

/** One shot inside the film's Look, laid out exactly like the film's own Part composition. */
export const ShotInLook: React.FC<{ s: PieceShot }> = ({ s }) => (
  <Look><Sequence from={0} durationInFrames={s.dur} name={s.shot}><One s={s} /></Sequence></Look>
);

export const Piece: React.FC<{ shot: PieceShot }> = ({ shot }) => <Fonts><ShotInLook s={shot} /></Fonts>;
