// A scene as the model writes it (JSON): its values, its objects and the steps that change them.
// Read leniently: what can't be used is left out and listed, and the rest is still drawn. Every
// step's state is worked out in advance, so going back to a step shows exactly what was there.

import { compile, CONSTANTS, evaluate, textExpressions, type Env } from './expr';
import { COMMON_FIELDS, gridRows, isColor, OBJECT_TYPES, type FieldKind, type Obj } from './objects';

export interface Param {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  label?: string;
  unit?: string;
}

export interface View {
  x: [number, number];
  y: [number, number];
  /** Height ÷ width. Set: the axes may be scaled differently (graphs). Not set: one unit is as tall as it is wide. */
  aspect?: number;
}

export type Action =
  | { kind: 'show' | 'hide'; ids: string[] }
  | { kind: 'set'; id: string; to: Record<string, unknown> }
  | { kind: 'param'; name: string; to: unknown }
  | { kind: 'transform'; from: string; into: string }
  | { kind: 'highlight'; items: { id: string; cells: string[] | null }[]; color: string }
  | { kind: 'move'; id: string; along: string };

export interface Step {
  caption: string;
  actions: Action[];
  /** Seconds the change takes. */
  duration: number;
}

export interface Scene {
  title: string;
  /** null: fitted to what is drawn. */
  view: View | null;
  params: Record<string, Param>;
  /** Values worked out from the params, in order. */
  lets: [string, string][];
  /** In drawing order (later on top). */
  objects: Obj[];
  steps: Step[];
}

export interface ObjState {
  props: Obj;
  visible: boolean;
}

export interface State {
  params: Record<string, number>;
  objects: Map<string, ObjState>;
  /** Highlights during this step only. */
  highlights: Map<string, { color: string; cells: Set<string> | null }>;
  /** Made in the step that led here: new id → the id it grew out of. */
  transforms: Map<string, string>;
  /** Made in the step that led here: id → the object whose path it travels along. */
  moves: Map<string, string>;
  /** Objects that moved along a path and stay at its end: id → that path's object. */
  placed: Map<string, string>;
  /** Params this step set. */
  setParams: Set<string>;
}

/** A reference to one cell of a grid: "id[row,col]", or "id[col]" for a single row. */
export const CELL_REF = /^(.+)\[\s*(\d+)\s*(?:,\s*(\d+)\s*)?\]$/;

const LIMITS = { objects: 300, steps: 80, cells: 600 };

/** JSON as models write it, forgiving comments and trailing commas. */
function parseJson(src: string): unknown {
  const body = src.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try {
    return JSON.parse(body);
  } catch (first) {
    const relaxed = body.replace(/^\s*\/\/.*$/gm, '').replace(/,\s*([}\]])/g, '$1');
    try {
      return JSON.parse(relaxed);
    } catch {
      throw first;
    }
  }
}

const isNum = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const toList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : typeof v === 'string' ? [v] : []);

/** Checks values against field kinds, against the names a scene defines. */
class Checker {
  constructor(
    private names: Set<string>,
    private ids: Set<string>,
  ) {}

  expr(v: string, locals: string[] = []): string | null {
    try {
      const { names } = compile(v);
      for (const n of names) if (!this.names.has(n) && !Object.hasOwn(CONSTANTS, n) && !locals.includes(n)) return `unknown name “${n}” in “${v}”`;
      return null;
    } catch (e) {
      return `can't read “${v}”: ${(e as Error).message}`;
    }
  }

  num = (v: unknown): string | null => (isNum(v) ? null : typeof v === 'string' ? this.expr(v) : 'should be a number');

  pt = (v: unknown): string | null => (Array.isArray(v) && v.length === 2 ? (this.num(v[0]) ?? this.num(v[1])) : 'should be [x, y]');

  text = (v: unknown): string | null => {
    if (isNum(v)) return null;
    if (typeof v !== 'string') return 'should be text';
    for (const e of textExpressions(v)) {
      const err = this.expr(e);
      if (err) return err;
    }
    return null;
  };

  field(kind: FieldKind, v: unknown, self: string): string | null {
    switch (kind) {
      case 'num':
        return this.num(v);
      case 'pt':
      case 'range':
        return this.pt(v);
      case 'ptref':
        if (typeof v === 'string') {
          const id = CELL_REF.exec(v)?.[1] ?? v;
          return id === self ? 'refers to itself' : this.ids.has(id) ? null : `no object “${id}”`;
        }
        return this.pt(v);
      case 'pts':
        if (!Array.isArray(v) || v.length < 2) return 'should be a list of at least 2 points';
        for (const p of v) {
          const err = this.pt(p);
          if (err) return err;
        }
        return null;
      case 'along':
        if (typeof v === 'string') return v === self ? 'refers to itself' : this.ids.has(v) ? null : `no object “${v}”`;
        return this.field('pts', v, self);
      case 'text':
        return this.text(v);
      case 'texts':
        if (!Array.isArray(v)) return 'should be a list';
        for (const t of v) {
          const err = this.text(t);
          if (err) return err;
        }
        return null;
      case 'color':
        return isColor(v) ? null : `unknown colour ${JSON.stringify(v)}`;
      case 'colors':
        return Array.isArray(v) && gridRows(v).flat().every((c) => c === null || isColor(c)) ? null : 'should be a list of colours';
      case 'bool':
        return typeof v === 'boolean' ? null : 'should be true or false';
      case 'nums':
        if (!Array.isArray(v)) return 'should be a list of numbers';
        for (const n of v) {
          const err = this.num(n);
          if (err) return err;
        }
        return null;
      case 'grid': {
        if (!Array.isArray(v)) return 'should be a list';
        const cells = gridRows(v).flat();
        if (cells.length > LIMITS.cells) return 'has too many cells';
        for (const t of cells) {
          if (t === null || t === '') continue;
          const err = this.text(t);
          if (err) return err;
        }
        return null;
      }
      case 'fn:x':
      case 'fn:t':
        return typeof v === 'string' ? this.expr(v, [kind.slice(3)]) : isNum(v) ? null : 'should be an expression';
      default:
        return kind.startsWith('enum:') ? (kind.slice(5).split('|').includes(String(v)) ? null : `should be one of ${kind.slice(5).replace(/\|/g, ', ')}`) : null;
    }
  }
}

/** A scene read from the model's JSON, with what had to be left out. Throws only if there's nothing usable. */
export function parseScene(src: string): { scene: Scene; problems: string[] } {
  let raw: unknown;
  try {
    raw = parseJson(src);
  } catch (e) {
    throw new Error(`The figure's description isn't valid JSON (${(e as Error).message}).`);
  }
  if (!isObj(raw)) throw new Error('The figure\'s description should be a JSON object.');
  const problems: string[] = [];

  // Values: params (numbers, perhaps with a slider range) and lets (worked out from them).
  const params: Record<string, Param> = {};
  if (isObj(raw.params)) {
    for (const [name, v] of Object.entries(raw.params)) {
      if (!/^[A-Za-z_]\w*$/.test(name)) {
        problems.push(`value “${name}”: names are letters, digits and _`);
        continue;
      }
      if (isNum(v)) params[name] = { value: v as number };
      else if (isObj(v) && isNum(v.value)) {
        const p: Param = { value: v.value as number };
        if (isNum(v.min) && isNum(v.max) && (v.max as number) > (v.min as number)) {
          p.min = v.min as number;
          p.max = v.max as number;
          if (isNum(v.step) && (v.step as number) > 0) p.step = v.step as number;
        }
        if (typeof v.label === 'string') p.label = v.label;
        if (typeof v.unit === 'string') p.unit = v.unit;
        params[name] = p;
      } else problems.push(`value “${name}” should be a number or {"value": …}`);
    }
  }
  const names = new Set(Object.keys(params));
  const lets: [string, string][] = [];
  const rawLets = isObj(raw.let) ? raw.let : isObj(raw.lets) ? raw.lets : {};
  for (const [name, v] of Object.entries(rawLets)) {
    const expr = isNum(v) ? String(v) : typeof v === 'string' ? v : null;
    const err = expr === null ? 'should be an expression' : new Checker(names, new Set()).expr(expr);
    if (!/^[A-Za-z_]\w*$/.test(name) || err) {
      problems.push(`value “${name}”: ${err ?? 'names are letters, digits and _'}`);
      continue;
    }
    lets.push([name, expr!]);
    names.add(name);
  }

  // Objects: known types, unique ids, fields that make sense.
  const rawObjects = Array.isArray(raw.objects) ? raw.objects.slice(0, LIMITS.objects) : [];
  const ids = new Set<string>();
  rawObjects.forEach((o, i) => {
    if (isObj(o)) {
      if (typeof o.id !== 'string' || !o.id) o.id = `_${i}`;
      ids.add(o.id as string);
    }
  });
  const check = new Checker(names, ids);
  const objects: Obj[] = [];
  const seen = new Set<string>();
  for (const o of rawObjects) {
    if (!isObj(o)) continue;
    const id = o.id as string;
    const type = typeof o.type === 'string' && Object.hasOwn(OBJECT_TYPES, o.type) ? OBJECT_TYPES[o.type] : undefined;
    if (!type) {
      problems.push(`“${id}”: unknown type ${JSON.stringify(o.type)}`);
      ids.delete(id);
      continue;
    }
    if (seen.has(id)) {
      problems.push(`“${id}”: a second object with this id`);
      continue;
    }
    const clean = cleanFields(o, type.fields, check, problems);
    const missing = type.required.filter((f) => clean[f] === undefined);
    if (o.type === 'plot' && clean.fn === undefined && (clean.xt === undefined || clean.yt === undefined)) missing.push('fn (or xt and yt)');
    if (missing.length) {
      problems.push(`“${id}”: needs ${missing.join(', ')}`);
      ids.delete(id);
      continue;
    }
    seen.add(id);
    objects.push(clean);
  }

  // Steps: each action checked against what exists.
  const steps: Step[] = [];
  const byId = new Map(objects.map((o) => [o.id, o]));
  const rawSteps = Array.isArray(raw.steps) ? raw.steps.slice(0, LIMITS.steps) : [];
  rawSteps.forEach((s, i) => {
    if (!isObj(s)) return;
    const actions: Action[] = [];
    for (const a of Array.isArray(s.actions) ? s.actions : []) {
      const act = readAction(a, byId, params, check, (why) => problems.push(`step ${i + 1}: ${why}`));
      if (act) actions.push(act);
    }
    const caption = typeof s.caption === 'string' ? s.caption : '';
    const capErr = caption ? check.text(caption) : null;
    if (capErr) problems.push(`step ${i + 1} caption: ${capErr}`);
    steps.push({ caption: capErr ? caption.replace(/\[\[[^\]]*\]\]/g, '?') : caption, actions, duration: isNum(s.duration) ? Math.max(0, Math.min(10, s.duration as number)) : 1 });
  });

  if (!objects.length) throw new Error(`The figure has nothing that can be drawn${problems.length ? `: ${problems.slice(0, 3).join('; ')}` : ''}.`);
  return { scene: { title: typeof raw.title === 'string' ? raw.title : '', view: readView(raw.view), params, lets, objects, steps }, problems };
}

function cleanFields(o: Record<string, unknown>, fields: Record<string, FieldKind>, check: Checker, problems: string[]): Obj {
  const clean: Obj = { id: o.id as string, type: o.type as string };
  for (const [k, v] of Object.entries(o)) {
    if (k === 'id' || k === 'type' || v === undefined || v === null) continue;
    const kind = Object.hasOwn(fields, k) ? fields[k] : Object.hasOwn(COMMON_FIELDS, k) ? COMMON_FIELDS[k] : undefined;
    if (!kind) {
      problems.push(`“${clean.id}”: unknown field “${k}”`);
      continue;
    }
    const err = check.field(kind, v, clean.id);
    if (err) problems.push(`“${clean.id}”.${k}: ${err}`);
    else clean[k] = v;
  }
  return clean;
}

function readAction(a: unknown, byId: Map<string, Obj>, params: Record<string, Param>, check: Checker, problem: (why: string) => void): Action | null {
  if (!isObj(a)) return null;
  // {"show": ["a"]} or {"do": "show", "ids": ["a"]}
  const verb = typeof a.do === 'string' ? a.do : ['show', 'hide', 'set', 'param', 'transform', 'highlight', 'move'].find((v) => v in a);
  const target = typeof a.do === 'string' ? (a.ids ?? a.id ?? a.target) : verb ? a[verb] : undefined;
  const known = (id: string) => {
    if (byId.has(id)) return true;
    problem(`no object “${id}”`);
    return false;
  };
  switch (verb) {
    case 'show':
    case 'hide': {
      const ids = toList(target).filter(known);
      return ids.length ? { kind: verb, ids } : null;
    }
    case 'set': {
      const id = typeof target === 'string' ? target : '';
      const o = byId.get(id);
      if (!o) return (problem(`set: no object “${id}”`), null);
      if (!isObj(a.to)) return (problem(`set “${id}”: needs "to": {…}`), null);
      const type = OBJECT_TYPES[o.type]!;
      const problems: string[] = [];
      const to = cleanFields({ ...a.to, id, type: o.type }, type.fields, check, problems);
      delete (to as Partial<Obj>).id;
      delete (to as Partial<Obj>).type;
      problems.forEach((p) => problem(`set ${p}`));
      return Object.keys(to).length ? { kind: 'set', id, to } : null;
    }
    case 'param': {
      const name = typeof target === 'string' ? target : '';
      if (!params[name]) return (problem(`param: no value “${name}” in params`), null);
      const err = check.num(a.to);
      if (err) return (problem(`param “${name}”: ${err}`), null);
      return { kind: 'param', name, to: a.to };
    }
    case 'transform': {
      const from = typeof target === 'string' ? target : '';
      const into = typeof a.into === 'string' ? a.into : '';
      if (!known(from) || !known(into)) return null;
      return { kind: 'transform', from, into };
    }
    case 'highlight': {
      const items: { id: string; cells: string[] | null }[] = [];
      for (const t of Array.isArray(target) ? target : [target]) {
        if (typeof t === 'string' && known(t)) items.push({ id: t, cells: null });
        else if (isObj(t) && typeof t.id === 'string' && known(t.id)) {
          const cells = Array.isArray(t.cells) ? t.cells.map((c) => (Array.isArray(c) ? `${c[0]},${c[1]}` : `0,${c}`)) : null;
          items.push({ id: t.id, cells });
        }
      }
      const color = isColor(a.color) && a.color !== 'none' ? (a.color as string) : 'orange';
      return items.length ? { kind: 'highlight', items, color } : null;
    }
    case 'move': {
      const id = typeof target === 'string' ? target : '';
      const along = typeof a.along === 'string' ? a.along : '';
      if (!known(id) || !known(along)) return null;
      return { kind: 'move', id, along };
    }
    default:
      problem(`unknown action ${JSON.stringify(a).slice(0, 60)}`);
      return null;
  }
}

function readView(v: unknown): View | null {
  let x: unknown;
  let y: unknown;
  let aspect: unknown;
  if (Array.isArray(v) && v.length === 4) {
    x = [v[0], v[2]];
    y = [v[1], v[3]];
  } else if (isObj(v)) {
    ({ x, y, aspect } = v);
  } else return null;
  const range = (r: unknown) => Array.isArray(r) && r.length === 2 && isNum(r[0]) && isNum(r[1]) && (r[1] as number) > (r[0] as number);
  if (!range(x) || !range(y)) return null;
  return { x: x as [number, number], y: y as [number, number], ...(isNum(aspect) && (aspect as number) > 0 ? { aspect: Math.min(2, Math.max(0.2, aspect as number)) } : {}) };
}

/** The params' and lets' values. */
export function envFor(scene: Scene, params: Record<string, number>): Env {
  const env: Env = { ...params };
  for (const [name, expr] of scene.lets) env[name] = evaluate(expr, env);
  return env;
}

/** The scene before any step (index 0) and after each step (index k). */
export function computeStates(scene: Scene): State[] {
  // An object starts hidden if asked, or if a step's first mention of it shows it.
  const first = new Map<string, 'show' | 'other'>();
  for (const s of scene.steps) {
    for (const a of s.actions) {
      const mention = (id: string, what: 'show' | 'other') => {
        if (!first.has(id)) first.set(id, what);
      };
      if (a.kind === 'show') a.ids.forEach((id) => mention(id, 'show'));
      else if (a.kind === 'hide') a.ids.forEach((id) => mention(id, 'other'));
      else if (a.kind === 'transform') {
        mention(a.from, 'other');
        mention(a.into, 'show');
      } else if (a.kind === 'set' || a.kind === 'move') mention(a.id, 'other');
      else if (a.kind === 'highlight') a.items.forEach((it) => mention(it.id, 'other'));
    }
  }
  const objects = new Map<string, ObjState>();
  for (const o of scene.objects) objects.set(o.id, { props: o, visible: o.hidden !== true && first.get(o.id) !== 'show' });
  const params = Object.fromEntries(Object.entries(scene.params).map(([k, p]) => [k, p.value]));
  const states: State[] = [{ params, objects, highlights: new Map(), transforms: new Map(), moves: new Map(), placed: new Map(), setParams: new Set() }];

  for (const step of scene.steps) {
    const prev = states.at(-1)!;
    const s: State = { params: { ...prev.params }, objects: new Map(prev.objects), highlights: new Map(), transforms: new Map(), moves: new Map(), placed: new Map(prev.placed), setParams: new Set() };
    const env = envFor(scene, prev.params);
    const put = (id: string, change: Partial<ObjState>) => {
      const cur = s.objects.get(id);
      if (cur) s.objects.set(id, { ...cur, ...change });
    };
    for (const a of step.actions) {
      if (a.kind === 'show' || a.kind === 'hide') a.ids.forEach((id) => put(id, { visible: a.kind === 'show' }));
      else if (a.kind === 'set') {
        const cur = s.objects.get(a.id);
        if (cur) put(a.id, { props: { ...cur.props, ...a.to } as Obj });
        if ('at' in a.to) s.placed.delete(a.id);
      } else if (a.kind === 'param') {
        s.params[a.name] = evaluate(a.to, env);
        s.setParams.add(a.name);
      } else if (a.kind === 'transform') {
        put(a.from, { visible: false });
        put(a.into, { visible: true });
        s.transforms.set(a.into, a.from);
      } else if (a.kind === 'highlight') {
        for (const it of a.items) {
          const had = s.highlights.get(it.id);
          const cells = it.cells && (!had || had.cells) ? new Set([...(had?.cells ?? []), ...it.cells]) : null;
          s.highlights.set(it.id, { color: a.color, cells });
        }
      } else if (a.kind === 'move') {
        put(a.id, { visible: true });
        s.moves.set(a.id, a.along);
        s.placed.set(a.id, a.along);
      }
    }
    states.push(s);
  }
  return states;
}
