/* "@film" is written by src/bundle.ts for each film: it re-exports that film's shot designs, look and fonts. */
declare module "@film" {
  import type React from "react";
  export const SHOTS: Record<string, React.FC<any>>;
  export const Look: React.FC<{ children: React.ReactNode }>;
  export const loadFonts: () => Promise<void>;
  export const FPS: number;
  export const W: number;
  export const H: number;
}
