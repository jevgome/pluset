// Arithmetic in scenes: numbers, named values, + - * / ^ %, comparisons, parentheses and a few
// functions. Parsed by hand into closures: there is no eval (extension pages forbid it, and text
// a model wrote must never run as code).

export type Env = Record<string, number>;
export type Compiled = { run: (env: Env) => number; names: Set<string> };

const FUNCS: Record<string, (...a: number[]) => number> = {
  sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan, atan2: Math.atan2,
  sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh, sqrt: Math.sqrt, cbrt: Math.cbrt, abs: Math.abs, exp: Math.exp,
  ln: Math.log, log: Math.log10, log2: Math.log2, log10: Math.log10, min: Math.min, max: Math.max, floor: Math.floor,
  ceil: Math.ceil, round: Math.round, sign: Math.sign, hypot: Math.hypot,
  deg: (r) => (r * 180) / Math.PI, rad: (d) => (d * Math.PI) / 180,
  clamp: (x, a, b) => Math.min(Math.max(x, a), b),
  if: (c, a, b) => (c ? a : b),
  mod: (a, b) => ((a % b) + b) % b,
};

/** Names every expression can use (a scene's own values of the same name take precedence). */
export const CONSTANTS: Env = { pi: Math.PI, e: Math.E, tau: 2 * Math.PI };

export const FUNCTION_NAMES = Object.keys(FUNCS);

type Tok = { t: 'num'; v: number } | { t: 'id'; v: string } | { t: 'op'; v: string };

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  const re = /\s*(?:(\d+\.?\d*(?:[eE][-+]?\d+)?|\.\d+(?:[eE][-+]?\d+)?)|([A-Za-z_][A-Za-z0-9_]*)|(\*\*|<=|>=|==|!=|&&|\|\||[-+*/^%(),<>·×−]))/y;
  let i = 0;
  while (i < src.length) {
    if (/^\s*$/.test(src.slice(i))) break;
    re.lastIndex = i;
    const m = re.exec(src);
    if (!m) throw new Error(`can't read “${src.slice(i).trim().slice(0, 12)}”`);
    i = re.lastIndex;
    if (m[1] !== undefined) out.push({ t: 'num', v: Number(m[1]) });
    else if (m[2] !== undefined) out.push({ t: 'id', v: m[2] });
    else {
      const op = m[3]!;
      out.push({ t: 'op', v: op === '**' ? '^' : op === '·' || op === '×' ? '*' : op === '−' ? '-' : op });
    }
  }
  return out;
}

type Run = (env: Env) => number;

const BIN: Record<string, (a: number, b: number) => number> = {
  '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => a / b, '%': (a, b) => a % b,
  '^': (a, b) => a ** b, '<': (a, b) => +(a < b), '>': (a, b) => +(a > b), '<=': (a, b) => +(a <= b),
  '>=': (a, b) => +(a >= b), '==': (a, b) => +(a === b), '!=': (a, b) => +(a !== b),
  '&&': (a, b) => +(!!a && !!b), '||': (a, b) => +(!!a || !!b),
};

function parse(toks: Tok[], names: Set<string>): Run {
  let i = 0;
  const peek = () => toks[i];
  const isOp = (v: string) => toks[i]?.t === 'op' && toks[i]!.v === v;
  const expect = (v: string) => {
    if (!isOp(v)) throw new Error(`expected “${v}”`);
    i++;
  };
  const bin = (next: () => Run, ops: string[]): (() => Run) => () => {
    let a = next();
    for (let tk = toks[i]; tk?.t === 'op' && ops.includes(tk.v); tk = toks[i]) {
      i++;
      const f = BIN[tk.v]!;
      const l = a;
      const r = next();
      a = (env) => f(l(env), r(env));
    }
    return a;
  };
  // Lowest to highest: || && comparison + - (incl. implicit) * / % unary ^
  const unary = (): Run => {
    if (isOp('-')) {
      i++;
      const a = unary();
      return (env) => -a(env);
    }
    if (isOp('+')) {
      i++;
      return unary();
    }
    return power();
  };
  const power = (): Run => {
    const base = primary();
    if (isOp('^')) {
      i++;
      const ex = unary(); // right-associative, and 2^-x works
      return (env) => base(env) ** ex(env);
    }
    return base;
  };
  // Implicit multiplication: 2x, 2(x+1), (a)(b), 3 pi.
  const product = (): Run => {
    let a = unary();
    for (;;) {
      const tk = peek();
      if (tk?.t === 'op' && (tk.v === '*' || tk.v === '/' || tk.v === '%')) {
        const f = BIN[tk.v]!;
        i++;
        const l = a;
        const r = unary();
        a = (env) => f(l(env), r(env));
      } else if (tk && (tk.t === 'num' || tk.t === 'id' || (tk.t === 'op' && tk.v === '('))) {
        const l = a;
        const r = power();
        a = (env) => l(env) * r(env);
      } else return a;
    }
  };
  const sum = bin(product, ['+', '-']);
  const compare = bin(sum, ['<', '>', '<=', '>=', '==', '!=']);
  const and = bin(compare, ['&&']);
  const or = bin(and, ['||']);
  function primary(): Run {
    const tk = toks[i++];
    if (!tk) throw new Error('ends too soon');
    if (tk.t === 'num') return () => tk.v;
    if (tk.t === 'op') {
      if (tk.v !== '(') throw new Error(`unexpected “${tk.v}”`);
      const a = or();
      expect(')');
      return a;
    }
    const name = tk.v;
    if (isOp('(') && Object.hasOwn(FUNCS, name)) {
      i++;
      const args: Run[] = [];
      if (!isOp(')')) {
        args.push(or());
        while (isOp(',')) {
          i++;
          args.push(or());
        }
      }
      expect(')');
      const f = FUNCS[name]!;
      if (args.length === 1) {
        const a = args[0]!;
        return (env) => f(a(env));
      }
      return (env) => f(...args.map((a) => a(env)));
    }
    if (Object.hasOwn(FUNCS, name) && !Object.hasOwn(CONSTANTS, name)) throw new Error(`${name} needs (…)`);
    names.add(name);
    const constant = Object.hasOwn(CONSTANTS, name) ? CONSTANTS[name]! : NaN;
    return (env) => (Object.hasOwn(env, name) ? env[name]! : constant);
  }
  const run = or();
  if (i < toks.length) throw new Error(`unexpected “${(toks[i] as { v: unknown }).v}”`);
  return run;
}

const cache = new Map<string, Compiled>();

/** Compiles `src` (throws with a short reason if it can't be read). */
export function compile(src: string): Compiled {
  let c = cache.get(src);
  if (!c) {
    const names = new Set<string>();
    const run = parse(tokenize(src), names);
    c = { run, names };
    if (cache.size > 2000) cache.clear();
    cache.set(src, c);
  }
  return c;
}

/** A number, or an expression's value in `env` (NaN if it can't be worked out). */
export function evaluate(v: unknown, env: Env): number {
  if (typeof v === 'number') return v;
  if (typeof v !== 'string') return NaN;
  try {
    return compile(v).run(env);
  } catch {
    return NaN;
  }
}

/** A number as it reads best in a label: `digits` decimals if given, else about 4 significant figures. */
export function formatNumber(v: number, digits?: number): string {
  if (!Number.isFinite(v)) return '?';
  if (digits !== undefined) return v.toFixed(Math.max(0, Math.min(10, digits)));
  if (v === 0) return '0';
  const a = Math.abs(v);
  if (a >= 1e6 || a < 1e-3) return v.toExponential(2).replace(/\.?0+e/, 'e');
  return String(Number(v.toPrecision(4)));
}

/** `[[expr]]` and `[[expr:2]]` in `text` replaced by their values. */
export function fillText(text: string, env: Env): string {
  return text.replace(/\[\[([^\]]+?)(?::(\d+))?\]\]/g, (_, expr: string, d?: string) => formatNumber(evaluate(expr, env), d === undefined ? undefined : Number(d)));
}

/** The expressions written inside `[[…]]` in `text`. */
export const textExpressions = (text: string): string[] => [...text.matchAll(/\[\[([^\]]+?)(?::\d+)?\]\]/g)].map((m) => m[1]!);
