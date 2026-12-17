import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeEntities, looksAt, parseZyAnimation, stepLooks } from '../src/zyanim/model';

const XML = `<zyAnimator id="x" caption="Moving a value" height="200px" width="400px">
<zyObjects>
<zyObject objNum="1" objType="text" objName="eq" top="10px" left="20px" opacity="0" color="rgb(51, 51, 51)" font-size="12px"><text>&nbsp;\\(Q = VA\\) &amp; more</text></zyObject>
<zyObject objNum="2" objType="box" objName="hl" top="50px" left="20px" opacity="0" background-color="rgb(255, 211, 100)" width="40px"></zyObject>
<zyObject objNum="3" objType="image" objName="pic" top="0px" left="0px" googleDriveFileID="abc" width="100px" height="80px"></zyObject>
</zyObjects>
<zyInstructions>
<zyInstruction instrType="step1"><text>First the equation.</text></zyInstruction>
<zyInstruction instrType="fade" objNum="1" timeLabel="-" opacity="100"></zyInstruction>
<zyInstruction instrType="fade" objNum="2" timeLabel="-" opacity="54"></zyInstruction>
<zyInstruction instrType="step"><text>Then it moves.</text></zyInstruction>
<zyInstruction instrType="move" easing="swing" objNum="1" timeLabel="0" top="100" left="200"></zyInstruction>
<zyInstruction instrType="fade" objNum="1" timeLabel="0.5" opacity="0"></zyInstruction>
<zyInstruction instrType="rotate" easing="linear" objNum="2" timeLabel="-" transformDeg="90"></zyInstruction>
<zyInstruction instrType="background-color" objNum="2" timeLabel="0" background-color="zyAnimator-white"></zyInstruction>
<zyInstruction instrType="startStep"><text></text></zyInstruction>
</zyInstructions>
</zyAnimator>`;

describe('reading zyAnimator animations', () => {
  const anim = parseZyAnimation(XML);

  it('reads the objects, their looks and text (HTML entities included)', () => {
    expect(anim).toMatchObject({ caption: 'Moving a value', width: 400, height: 200 });
    expect(anim.objects.map((o) => [o.id, o.type])).toEqual([['1', 'text'], ['2', 'box'], ['3', 'image']]);
    expect(anim.objects[0]!.text).toBe('\u00a0\\(Q = VA\\) & more');
    expect(anim.objects[0]!.style['font-size']).toBe('12px');
    expect(anim.objects[1]!.start).toMatchObject({ opacity: 0, top: 50, left: 20, width: 40, height: 25 });
    expect(anim.objects[2]!.start.opacity).toBe(1); // no opacity: shown from the start
    expect(anim.objects[2]!.imageId).toBe('abc');
    expect(decodeEntities('&lt;b&gt; &#955; &#x3bb;')).toBe('<b> λ λ');
  });

  it('times instructions: "-" with the one before, a number that long after the ones before finish', () => {
    expect(anim.steps.map((s) => s.caption)).toEqual(['First the equation.', 'Then it moves.']);
    const [a, b] = anim.steps[0]!.instructions;
    expect([a!.start, b!.start]).toEqual([0, 0]);
    const [move, fade, rotate, color] = anim.steps[1]!.instructions;
    expect(move!.start).toBe(0);
    expect(fade!.start).toBeCloseTo(move!.end + 0.5);
    expect(rotate!.start).toBe(fade!.start);
    expect(color!.start).toBeCloseTo(Math.max(fade!.end, rotate!.end));
    expect(anim.steps[1]!.duration).toBeCloseTo(color!.end);
  });

  it('works out every object’s look at any moment, and at the end of each step', () => {
    const ends = stepLooks(anim);
    expect(ends[1]!.get('1')).toMatchObject({ opacity: 1, top: 10, left: 20 });
    expect(ends[1]!.get('2')!.opacity).toBeCloseTo(0.54);
    expect(ends[2]!.get('1')).toMatchObject({ opacity: 0, top: 100, left: 200 });
    expect(ends[2]!.get('2')).toMatchObject({ deg: 90, background: 'rgb(255, 255, 255)' });
    // Halfway through the move (swing easing: halfway there at half time), not yet faded.
    const mid = looksAt(anim, ends, 2, 0.5)!.get('1')!;
    expect(mid.top).toBeCloseTo(55);
    expect(mid.opacity).toBe(1);
    // Going back to step 1 is exactly step 1 again.
    expect(looksAt(anim, ends, 1, Infinity)).toBe(ends[1]);
  });
});

// The animations in a vault's captured books (not in the repository: copyrighted content). Set
// PLUSET_VAULT to the vault's Pluset folder to check them all.
const vault = process.env.PLUSET_VAULT ? join(process.env.PLUSET_VAULT, 'classes') : '';
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.json') ? [p] : [];
  });
const xmls = vault && existsSync(vault)
  ? files(vault).flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/"animXMLToLoad":\s*("(?:[^"\\]|\\.)*")/g)].map((m) => JSON.parse(m[1]!) as string))
  : [];

describe.skipIf(!xmls.length)('the animations in the vault', () => {
  it('all read, with steps whose instructions refer to their objects', () => {
    for (const xml of xmls) {
      const anim = parseZyAnimation(xml);
      expect(anim.steps.length).toBeGreaterThan(0);
      expect(anim.steps.every((s) => s.caption.length > 0)).toBe(true);
      const ends = stepLooks(anim);
      expect(ends).toHaveLength(anim.steps.length + 1);
      for (const look of ends.at(-1)!.values()) expect(Number.isFinite(look.top) && Number.isFinite(look.opacity)).toBe(true);
    }
  });
});
