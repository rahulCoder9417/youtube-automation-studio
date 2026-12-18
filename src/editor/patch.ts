/* Edits to a film's shot list (parts/partN.ts), made the way a person would: only the changed values are
   rewritten, so comments, layout and helper names (K("..."), I("...")) elsewhere stay as they are.
   The editor and Claude therefore change the very same file. */
import ts from "typescript";

export type Op =
  | { op: "text"; scene: string; shot: number; key: string; value: string | null }     // null removes it
  | { op: "cue"; scene: string; shot: number; key: string; value: string | null }
  | { op: "at"; scene: string; shot: number; value: string }
  | { op: "type"; scene: string; shot: number; value: string }
  | { op: "media"; scene: string; shot: number; kind: "clip" | "img"; slots: Record<string, string> }
  | { op: "sfx"; scene: string; shot: number; value: [string, string, number?, number?][] }
  | { op: "scene"; scene: string; key: "pad" | "hold"; value: number | null }
  | { op: "music"; index: number; key: "db" | "fadeIn" | "fadeOut" | "skip" | "from" | "to"; value: number | string }
  | { op: "delete"; scene: string; shot: number }
  | { op: "split"; scene: string; shot: number; at: string }       // a copy of the shot, starting at `at`
  | { op: "merge"; scene: string; shot: number };                  // the shot absorbs the next one

type Edit = { start: number; end: number; text: string };

const lit = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(lit).join(", ")}]`;
  if (v && typeof v === "object") return `{ ${Object.entries(v).map(([k, x]) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}: ${lit(x)}`).join(", ")} }`;
  return JSON.stringify(v);
};

const propName = (p: ts.ObjectLiteralElementLike) =>
  (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : null;

const prop = (o: ts.ObjectLiteralExpression, name: string) => o.properties.find((p) => propName(p) === name) as ts.PropertyAssignment | undefined;

const unwrap = (e: ts.Expression): ts.Expression => (ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isParenthesizedExpression(e) ? unwrap(e.expression) : e);

export class ShotList {
  readonly sf: ts.SourceFile;
  readonly part: ts.ObjectLiteralExpression;
  private edits: Edit[] = [];

  constructor(readonly text: string, readonly file = "part.ts") {
    this.sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    let found: ts.ObjectLiteralExpression | undefined;
    const visit = (n: ts.Node) => {
      if (!found && ts.isVariableDeclaration(n) && n.name.getText(this.sf) === "part" && n.initializer && ts.isObjectLiteralExpression(unwrap(n.initializer))) {
        found = unwrap(n.initializer) as ts.ObjectLiteralExpression;
      }
      ts.forEachChild(n, visit);
    };
    visit(this.sf);
    if (!found) throw new Error(`${file}: no "export const part = { ... }" found`);
    this.part = found;
  }

  private array(o: ts.ObjectLiteralExpression, name: string) {
    const p = prop(o, name);
    if (!p || !ts.isArrayLiteralExpression(unwrap(p.initializer))) throw new Error(`no ${name} list`);
    return unwrap(p.initializer) as ts.ArrayLiteralExpression;
  }

  scene(id: string) {
    for (const el of this.array(this.part, "scenes").elements) {
      if (!ts.isObjectLiteralExpression(el)) continue;
      const p = prop(el, "id");
      if (p && ts.isStringLiteral(p.initializer) && p.initializer.text === id) return el;
    }
    throw new Error(`no scene ${id}`);
  }

  shots(scene: string) { return this.array(this.scene(scene), "shots"); }

  shot(scene: string, i: number) {
    const el = this.shots(scene).elements[i];
    if (!el || !ts.isObjectLiteralExpression(el)) throw new Error(`no shot ${i + 1} in ${scene}`);
    return el;
  }

  private replace(node: ts.Node, text: string) { this.edits.push({ start: node.getStart(this.sf), end: node.getEnd(), text }); }
  private insertAt(pos: number, text: string) { this.edits.push({ start: pos, end: pos, text }); }

  /** Remove an element of a list (object literal property or array element) with its comma. */
  private removeListItem(list: ts.NodeArray<ts.Node>, i: number) {
    const el = list[i];
    let start = el.getFullStart(), end = el.getEnd();
    const rest = this.text.slice(end);
    const m = rest.match(/^\s*,/);
    if (m) end += m[0].length;
    else if (i > 0) start = list[i - 1].getEnd();     // last item: take the comma before it
    // keep a removed line's own line break tidy
    this.edits.push({ start, end, text: "" });
  }

  /** Set key = value inside the object property `obj` of a shot (text, cues), creating it if needed. */
  private setIn(shot: ts.ObjectLiteralExpression, obj: string, key: string, value: unknown) {
    const p = prop(shot, obj);
    if (!p) {
      if (value === null) return;
      const last = shot.properties[shot.properties.length - 1];
      this.insertAt(last.getEnd(), `, ${obj}: ${lit({ [key]: value })}`);
      return;
    }
    const o = unwrap(p.initializer);
    if (!ts.isObjectLiteralExpression(o)) throw new Error(`${obj} is not written out here; change it in the file`);
    const idx = o.properties.findIndex((x) => propName(x) === key);
    if (idx >= 0) {
      const q = o.properties[idx];
      if (value === null) this.removeListItem(o.properties, idx);
      else if (ts.isPropertyAssignment(q)) this.replace(q.initializer, lit(value));
      else this.replace(q, `${key}: ${lit(value)}`);
    } else if (value !== null) {
      if (o.properties.length) this.insertAt(o.properties[o.properties.length - 1].getEnd(), `, ${lit({ [key]: value }).slice(2, -2)}`);
      else this.replace(o, lit({ [key]: value }));
    }
  }

  /** Set a direct property of an object literal, creating it after the last property if missing. */
  private setProp(o: ts.ObjectLiteralExpression, key: string, value: unknown, after?: string) {
    const p = prop(o, key);
    const idx = o.properties.findIndex((x) => propName(x) === key);
    if (p && value === null) { this.removeListItem(o.properties, idx); return; }
    if (p) { this.replace(p.initializer, lit(value)); return; }
    if (value === null) return;
    const anchor = (after && prop(o, after)) || o.properties[o.properties.length - 1];
    this.insertAt(anchor.getEnd(), `, ${key}: ${lit(value)}`);
  }

  apply(op: Op) {
    switch (op.op) {
      case "text": return this.setIn(this.shot(op.scene, op.shot), "text", op.key, op.value);
      case "cue": return this.setIn(this.shot(op.scene, op.shot), "cues", op.key, op.value);
      case "at": return this.setProp(this.shot(op.scene, op.shot), "at", op.value);
      case "type": return this.setProp(this.shot(op.scene, op.shot), "shot", op.value);
      case "media": {
        const s = this.shot(op.scene, op.shot), p = prop(s, op.kind);
        const o = p && unwrap(p.initializer);
        if (o && ts.isObjectLiteralExpression(o)) {
          for (const [k, v] of Object.entries(op.slots)) this.setIn(s, op.kind, k, v);
        } else this.setProp(s, op.kind, op.slots, "at");    // shared constant or missing: write the whole map out
        return;
      }
      case "sfx": return this.setProp(this.shot(op.scene, op.shot), "sfx", op.value.length ? op.value.map((x) => x.filter((v) => v !== undefined && v !== null)) : null);
      case "scene": return this.setProp(this.scene(op.scene), op.key, op.value, "id");
      case "music": {
        const el = this.array(this.part, "music").elements[op.index];
        if (!el || !ts.isObjectLiteralExpression(el)) throw new Error(`no music cue ${op.index + 1}`);
        return this.setProp(el, op.key, op.value);
      }
      case "delete": {
        const list = this.shots(op.scene).elements;
        if (list.length === 1) throw new Error("a scene needs at least one shot");
        if (op.shot === 0) {   // the next shot becomes the first: it must start at the scene start
          const next = list[1] as ts.ObjectLiteralExpression;
          this.setProp(next, "at", "start");
        }
        return this.removeListItem(list, op.shot);
      }
      case "split": {
        const s = this.shot(op.scene, op.shot);
        let copy = this.text.slice(s.getStart(this.sf), s.getEnd());
        const at = prop(s, "at")!;
        const a0 = at.initializer.getStart(this.sf) - s.getStart(this.sf), a1 = at.initializer.getEnd() - s.getStart(this.sf);
        copy = copy.slice(0, a0) + lit(op.at) + copy.slice(a1);
        copy = copy.replace(/,?\s*sfx:\s*\[[\s\S]*?\]\s*\]/, "");    // sound effects stay with the first half
        const indent = this.text.slice(this.text.lastIndexOf("\n", s.getStart(this.sf)) + 1, s.getStart(this.sf));
        return this.insertAt(s.getEnd(), `,\n${indent}${copy}`);
      }
      case "merge": {
        const list = this.shots(op.scene).elements;
        if (op.shot + 1 >= list.length) throw new Error("this is the scene's last shot; nothing to merge with");
        return this.removeListItem(list, op.shot + 1);
      }
    }
  }

  /** The new text after all edits (they must not overlap). */
  result() {
    const es = [...this.edits].sort((a, b) => b.start - a.start);
    for (let i = 1; i < es.length; i++) if (es[i].end > es[i - 1].start) throw new Error("two changes touch the same place; make them one at a time");
    let t = this.text;
    for (const e of es) t = t.slice(0, e.start) + e.text + t.slice(e.end);
    return t;
  }
}

/** Apply ops to a shot list's text; returns the new text (nothing is written). */
export const patch = (text: string, ops: Op[]) => {
  let t = text;
  for (const op of ops) {      // one by one, so each op sees the result of the one before
    const s = new ShotList(t);
    s.apply(op);
    t = s.result();
  }
  return t;
};

/** Read a literal value (string, number, array, object of literals); anything else comes back as its source text. */
const value = (e: ts.Expression, sf: ts.SourceFile): unknown => {
  e = unwrap(e);
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
  if (ts.isNumericLiteral(e)) return Number(e.text);
  if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(e.operand)) return -Number(e.operand.text);
  if (ts.isArrayLiteralExpression(e)) return e.elements.map((x) => value(x, sf));
  if (ts.isObjectLiteralExpression(e)) {
    const o: Record<string, unknown> = {};
    for (const p of e.properties) { const k = propName(p); if (k && ts.isPropertyAssignment(p)) o[k] = value(p.initializer, sf); }
    return o;
  }
  if (e.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (e.kind === ts.SyntaxKind.FalseKeyword) return false;
  return { code: e.getText(sf) };
};

export type SourceShot = { shot: string; at: string; cues: Record<string, string>; text: Record<string, string>; sfx: unknown[]; clip: unknown; img: unknown };
export type SourceScene = { id: string; pad?: number; hold?: number; shots: SourceShot[] };

/** The shot list as written (anchors such as "jester-0.1", not frames): what the editor shows and edits. */
export const describe = (text: string) => {
  const s = new ShotList(text);
  const scenesNode = prop(s.part, "scenes")!;
  const scenes = (value(scenesNode.initializer, s.sf) as any[]).map((sc) => ({
    id: sc.id, pad: sc.pad, hold: sc.hold,
    shots: (sc.shots ?? []).map((x: any) => ({ shot: x.shot, at: x.at, cues: x.cues ?? {}, text: x.text ?? {}, sfx: x.sfx ?? [], clip: x.clip ?? {}, img: x.img ?? {} })),
  })) as SourceScene[];
  const soundsNode = prop(s.part, "sounds");
  const sounds = soundsNode && ts.isObjectLiteralExpression(unwrap(soundsNode.initializer))
    ? (unwrap(soundsNode.initializer) as ts.ObjectLiteralExpression).properties.map(propName).filter(Boolean) as string[] : [];
  const musicNode = prop(s.part, "music");
  const music = musicNode ? (value(musicNode.initializer, s.sf) as any[]) : [];
  return { scenes, sounds, music };
};
