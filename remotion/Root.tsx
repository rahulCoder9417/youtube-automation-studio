/* The studio's Remotion compositions (not part of any label; see Piece.tsx for what is).
   Piece: one shot, starting at frame 0: what the cloud renders and stores.
   Strip: a whole part, every shot in its own Sequence with its own Look. Frame f of a shot here is the same picture as
          frame f of its Piece. Used by the editor preview and to check that joined pieces match a direct render. */
import React from "react";
import { Composition, Sequence } from "remotion";
import { FPS, H, W } from "@film";
import { Fonts, Piece, type PieceShot, ShotInLook } from "./Piece";

export type StripTimeline = { totalFrames: number; shots: (PieceShot & { key: string; start: number })[] };

export const Strip: React.FC<{ tl: StripTimeline | null }> = ({ tl }) => (
  <Fonts>{(tl?.shots ?? []).map((s) => (
    <Sequence key={s.key} from={s.start} durationInFrames={s.dur} name={s.key}><ShotInLook s={s} /></Sequence>
  ))}</Fonts>
);

const EMPTY: PieceShot = { shot: "", dur: 1, cues: {}, text: {}, clip: {}, img: {}, words: [] };

export const Root: React.FC = () => (
  <>
    <Composition id="Piece" component={Piece} width={W} height={H} fps={FPS} durationInFrames={1}
      defaultProps={{ shot: EMPTY }}
      calculateMetadata={({ props }) => ({ durationInFrames: Math.max(1, props.shot.dur) })} />
    <Composition id="Strip" component={Strip} width={W} height={H} fps={FPS} durationInFrames={1}
      defaultProps={{ tl: null as StripTimeline | null }}
      calculateMetadata={({ props }) => ({ durationInFrames: Math.max(1, props.tl?.totalFrames ?? 1) })} />
  </>
);
