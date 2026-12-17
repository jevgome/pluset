import { describe, expect, it } from 'vitest';
import { answerSoFar } from '../src/ask/dom';
import { compile, evaluate, fillText, formatNumber } from '../src/scene/expr';
import { frame, layoutFor, viewFor } from '../src/scene/frame';
import { computeStates, parseScene, type Scene } from '../src/scene/model';
import { scenePrompt } from '../src/scene/prompt';
import type { PathPrim, Prim, TextPrim } from '../src/scene/shapes';

const scene = (json: object) => parseScene(JSON.stringify(json));
const layout = layoutFor({ x: [0, 10], y: [0, 6] });
const at = (s: Scene, k: number, overrides: Record<string, number> = {}) => frame(s, computeStates(s), k, k, 1, overrides, layout);
const find = (prims: Prim[], key: string) => prims.find((p) => p.key === key);
const ids = (prims: Prim[]) => [...new Set(prims.map((p) => p.key.split('/')[0]))];

describe('expressions', () => {
  it('works out arithmetic, functions, constants and named values', () => {
    expect(evaluate('1 + 2*3^2', {})).toBe(19);
    expect(evaluate('-2^2', {})).toBe(-4);
    expect(evaluate('2^-1', {})).toBe(0.5);
    expect(evaluate('sqrt(2*g*h)', { g: 9.81, h: 2 })).toBeCloseTo(6.264, 3);
    expect(evaluate('2pi r', { r: 1 })).toBeCloseTo(2 * Math.PI);
    expect(evaluate('if(x > 0, 1, -1)', { x: -3 })).toBe(-1);
    expect(evaluate('rho·g×h', { rho: 1000, g: 10, h: 2 })).toBe(20000);
    expect(evaluate('log(1000) + ln(e)', {})).toBeCloseTo(4);
  });

  it('reports the names it uses, and refuses what it can’t read rather than running it', () => {
    expect([...compile('a*sin(x) + b').names].sort()).toEqual(['a', 'b', 'x']);
    expect(() => compile('alert("hi")')).toThrow();
    expect(() => compile('1 +')).toThrow();
    expect(evaluate('constructor', {})).toBeNaN();
  });

  it('fills values into text, leaving TeX braces alone', () => {
    expect(fillText('\\(F = [[F]]\\,\\text{N}\\) at [[d:2]] m', { F: 1234.5678, d: 3 })).toBe('\\(F = 1235\\,\\text{N}\\) at 3.00 m');
    expect(formatNumber(0.000012)).toBe('1.2e-5');
  });
});

describe('reading a scene', () => {
  it('reads the example the model is shown', () => {
    const json = /<scene>\n([\s\S]*?)<\/scene>/.exec(scenePrompt())![1]!;
    const { scene: s, problems } = parseScene(json);
    expect(problems).toEqual([]);
    expect(s.objects.map((o) => o.id)).toEqual(['bar', 'hinge', 'force', 'arm', 'eq']);
    expect(s.steps).toHaveLength(4);
    // The last step doubles d, and the moment shown follows.
    const last = at(s, 4);
    expect((find(last, 'eq/text') as TextPrim).text).toContain('M = F d = 240');
    expect((find(at(s, 3), 'eq/text') as TextPrim).text).toContain('= 120');
  });

  it('leaves out what can’t be used, says why, and draws the rest', () => {
    const { scene: s, problems } = scene({
      params: { h: 2 },
      objects: [
        { id: 'a', type: 'point', at: [1, 'h'] },
        { id: 'b', type: 'hexagon', at: [0, 0] },
        { id: 'c', type: 'line', from: 'a', to: 'nowhere' },
        { id: 'd', type: 'circle', at: [0, 'k'], r: 1 },
        { id: 'e', type: 'rect', at: [1, 1], size: [1, 1], color: 'chartreuse', wobble: 3 },
      ],
      steps: [{ caption: 'x', actions: [{ show: ['a', 'zz'] }, { fly: 'a' }] }],
    });
    expect(s.objects.map((o) => o.id)).toEqual(['a', 'e']);
    expect(problems.join('\n')).toMatch(/hexagon/);
    expect(problems.join('\n')).toMatch(/no object “nowhere”/);
    expect(problems.join('\n')).toMatch(/unknown name “k”/);
    expect(problems.join('\n')).toMatch(/colour/);
    expect(problems.join('\n')).toMatch(/wobble/);
    expect(problems.join('\n')).toMatch(/step 1: no object “zz”/);
  });

  it('accepts JSON with trailing commas, and refuses what has nothing to draw', () => {
    expect(parseScene('{"objects": [{"id": "p", "type": "point", "at": [1, 1]},],}').scene.objects).toHaveLength(1);
    expect(() => parseScene('{"objects": []}')).toThrow(/nothing that can be drawn/);
    expect(() => parseScene('not json')).toThrow(/JSON/);
  });
});

describe('steps', () => {
  const { scene: s } = scene({
    view: { x: [0, 10], y: [0, 6] },
    params: { x: { value: 1, min: 0, max: 8 } },
    objects: [
      { id: 'base', type: 'line', from: [0, 0], to: [10, 0] },
      { id: 'p', type: 'point', at: ['x', 1] },
      { id: 'q', type: 'rect', at: [5, 3], size: [2, 1], label: 'Q' },
      { id: 'r', type: 'circle', at: [8, 3], r: 1 },
      { id: 'path', type: 'polyline', points: [[0, 5], [10, 5]] },
      { id: 'token', type: 'circle', at: [0, 5], r: 0.2, hidden: true },
    ],
    steps: [
      { caption: 'Q appears', actions: [{ show: ['q'] }] },
      { caption: 'p moves to [[x]]', actions: [{ param: 'x', to: 5 }, { highlight: ['p'] }] },
      { caption: 'Q becomes a circle', actions: [{ transform: 'q', into: 'r' }] },
      { caption: 'the token travels', actions: [{ move: 'token', along: 'path' }] },
      { caption: 'and stays', actions: [{ hide: ['base'] }] },
    ],
  });
  const states = computeStates(s);

  it('starts with what isn’t shown by a later step, and each step changes only what it says', () => {
    expect(ids(at(s, 0))).toEqual(['base', 'p', 'path']);
    expect(ids(at(s, 1))).toEqual(['base', 'p', 'q', 'path']);
    expect(ids(at(s, 3))).toEqual(['base', 'p', 'r', 'path']);
    expect(ids(at(s, 5))).toEqual(['p', 'r', 'path', 'token']);
  });

  it('shows exactly the same picture on going back to a step', () => {
    expect(at(s, 1)).toEqual(at(s, 1));
    expect(frame(s, states, 2, 2, 1, {}, layout)).toEqual(at(s, 2));
  });

  it('changes params smoothly, and a slider’s value is used until a step sets it', () => {
    const half = frame(s, states, 1, 2, 0.5, {}, layout);
    expect((find(half, 'p/shape') as { at: number[] }).at[0]).toBeCloseTo(3);
    expect((find(at(s, 1, { x: 7 }), 'p/shape') as { at: number[] }).at[0]).toBe(7);
    expect(states[2]!.setParams.has('x')).toBe(true);
  });

  it('highlights only during its step', () => {
    expect(find(at(s, 2), 'p/shape')!.hl).toBe(1);
    expect(find(at(s, 3), 'p/shape')!.hl).toBe(0);
    expect(find(frame(s, states, 2, 3, 0.5, {}, layout), 'p/shape')!.hl).toBeCloseTo(0.5);
  });

  it('morphs one object into another', () => {
    const mid = frame(s, states, 2, 3, 0.5, {}, layout);
    const shape = find(mid, 'r/shape') as PathPrim;
    expect(shape.kind).toBe('path');
    // Halfway between the rectangle at x = 5 and the circle at x = 8.
    const xs = shape.pts.map((p) => p[0]);
    expect((Math.min(...xs) + Math.max(...xs)) / 2).toBeCloseTo(6.5, 1);
    expect(find(mid, 'q/shape')).toBeUndefined();
  });

  it('moves an object along a path, and it stays at the end', () => {
    const mid = frame(s, states, 3, 4, 0.5, {}, layout);
    const ring = (p: Prim | undefined) => (p as PathPrim).pts;
    const cx = (pts: number[][]) => pts.reduce((a, p) => a + p[0]!, 0) / pts.length;
    expect(cx(ring(find(mid, 'token/shape')))).toBeCloseTo(5, 1);
    expect(cx(ring(find(at(s, 5), 'token/shape')))).toBeCloseTo(10, 1);
  });
});

describe('objects', () => {
  it('stops lines at the edge of the objects they join', () => {
    const { scene: s } = scene({
      view: { x: [0, 10], y: [0, 6] },
      objects: [
        { id: 'a', type: 'rect', at: [2, 3], size: [2, 2] },
        { id: 'b', type: 'circle', at: [8, 3], r: 1 },
        { id: 'ab', type: 'arrow', from: 'a', to: 'b' },
      ],
    });
    const pts = (find(at(s, 0), 'ab/shape') as PathPrim).pts;
    expect(pts[0]![0]).toBeCloseTo(3, 1);
    expect(pts[1]![0]).toBeCloseTo(7, 1);
  });

  it('draws cells with values, and highlights single cells', () => {
    const { scene: s } = scene({
      objects: [{ id: 'm', type: 'cells', at: [5, 3], values: [['a', 'b'], ['c', '[[1+1]]']], rowLabels: ['0', '1'] }],
      steps: [{ caption: '', actions: [{ highlight: [{ id: 'm', cells: [[1, 1]] }] }] }],
    });
    const p = at(s, 1);
    expect((find(p, 'm/val:1,1') as TextPrim).text).toBe('2');
    expect(find(p, 'm/cell:1,1')!.hl).toBe(1);
    expect(find(p, 'm/cell:0,0')!.hl).toBe(0);
  });

  it('breaks a graph where it is undefined, and fits a view around what is drawn', () => {
    const { scene: s } = scene({ view: { x: [-5, 5], y: [-5, 5] }, objects: [{ id: 'f', type: 'plot', fn: '1/x', domain: [-5, 5], samples: 100 }] });
    const l = layoutFor(s.view!);
    const parts = frame(s, computeStates(s), 0, 0, 1, {}, l).filter((p) => p.key.startsWith('f/shape'));
    expect(parts.length).toBe(2);

    const { scene: free } = scene({ objects: [{ id: 'r', type: 'rect', at: [100, 50], size: [20, 10] }] });
    const v = viewFor(free, computeStates(free));
    expect(v.x[0]).toBeLessThan(90);
    expect(v.x[1]).toBeGreaterThan(110);
  });
});

describe('figures in answers', () => {
  it('shows a placeholder for a figure still being written, and keeps finished ones', () => {
    expect(answerSoFar('<p>Look:</p><scene>{"objects": [{"id"')).toBe('<p>Look:</p><scene pending></scene>');
    const done = '<p>A</p><scene>{"x": "\\\\(a\\\\)"}</scene><p>So \\(V^';
    expect(answerSoFar(done)).toBe('<p>A</p><scene>{"x": "\\\\(a\\\\)"}</scene><p>So ');
    expect(answerSoFar('<p>Hi</p><sce')).toBe('<p>Hi</p>');
  });

  it('tells the model about every kind of object', () => {
    const prompt = scenePrompt();
    for (const t of ['point', 'arrow', 'axes', 'plot', 'cells', 'flow', 'brace']) expect(prompt).toContain(`- ${t}:`);
  });
});

describe('names that belong to JavaScript itself', () => {
  it('are treated as unknown, not looked up', () => {
    const { scene: s, problems } = scene({ objects: [{ id: 'a', type: 'point', at: [1, 1], constructor: 1 }, { id: 'b', type: 'toString' }] });
    expect(s.objects.map((o) => o.id)).toEqual(['a']);
    expect(problems.join('\n')).toMatch(/unknown field “constructor”/);
    expect(problems.join('\n')).toMatch(/unknown type "toString"/);
  });
});
