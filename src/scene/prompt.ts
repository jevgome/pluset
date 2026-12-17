// What the model is told about figures: when one helps, and how to write one. The list of
// objects comes from the object table, so a new kind of object is described here by itself.

import { FUNCTION_NAMES } from './expr';
import { COLORS, COMMON_DOC, OBJECT_TYPES } from './objects';

const EXAMPLE = `<scene>
{"title": "Moment of a force about a hinge",
 "view": {"x": [-1, 7], "y": [-1, 4]},
 "params": {"F": {"value": 40, "min": 0, "max": 100, "label": "\\\\(F\\\\)", "unit": "N"}, "d": {"value": 3, "min": 1, "max": 6, "label": "\\\\(d\\\\)", "unit": "m"}},
 "let": {"M": "F*d"},
 "objects": [
  {"id": "bar", "type": "line", "from": [0, 1], "to": ["d + 0.5", 1], "width": 5, "color": "gray"},
  {"id": "hinge", "type": "point", "at": [0, 1], "size": 6, "label": "hinge", "labelPos": "above"},
  {"id": "force", "type": "arrow", "from": ["d", "1 + F/30"], "to": ["d", 1.05], "color": "red", "label": "\\\\(F = [[F]]\\\\,\\\\text{N}\\\\)", "labelPos": "right"},
  {"id": "arm", "type": "brace", "from": ["d", 0.6], "to": [0, 0.6], "label": "\\\\(d = [[d]]\\\\,\\\\text{m}\\\\)"},
  {"id": "eq", "type": "text", "at": [3, 3.4], "text": "\\\\(M = F d = [[M:0]]\\\\,\\\\text{N·m}\\\\)", "size": 17}
 ],
 "steps": [
  {"caption": "A bar turns about the hinge on the left.", "actions": [{"show": ["bar", "hinge"]}]},
  {"caption": "A force \\\\(F\\\\) pushes down on it, a distance \\\\(d\\\\) from the hinge.", "actions": [{"show": ["force", "arm"]}]},
  {"caption": "Its turning effect is the moment \\\\(M = F d\\\\).", "actions": [{"show": ["eq"]}, {"highlight": ["arm", "force"]}]},
  {"caption": "Twice as far out, the same force turns it twice as hard.", "actions": [{"param": "d", "to": 6}, {"highlight": ["eq"]}]}
 ]}
</scene>`;

export function scenePrompt(): string {
  const objects = Object.entries(OBJECT_TYPES)
    .map(([name, t]) => `- ${name}: ${t.doc}`)
    .join('\n');
  return `FIGURES

A figure can make an answer much clearer, but only some answers need one. Decide each time:
- No figure when words and the material's own formulas or figures already make it clear (a definition, a short fact, a step of algebra). Most answers need none.
- A still figure (no steps) when the idea is about how things are arranged or related: a graph, a geometry or free-body diagram, a circuit, a data structure, the layout of something.
- An animation (steps) only when the idea is a process that unfolds — an algorithm running, a derivation built up a term at a time, a quantity changing, something moving through a system — so seeing it happen in order is what makes it click. If one picture would say it, don't animate.
- Sliders (params with min and max) when the student would understand by changing a quantity and watching what follows.
At most one figure per answer unless two are really needed. Put it where it belongs in the answer, and keep explaining in words around it: the figure supports the answer, it doesn't replace it. Draw what the question is about, true to the material's notation and setup; when a figure is a simplification (not to scale, an idealised flow), say so in its title or a caption.

How to write one: a <scene> element holding one JSON object (strict JSON; inside its strings, TeX backslashes are doubled: "\\\\(F\\\\)"). Fields:
- title (optional): a short title.
- view: {"x": [min, max], "y": [min, max]} — the part of the plane shown, y pointing up. One unit is as tall as it is wide unless you add "aspect": height÷width (use that for graphs whose axes have different scales). Leave a margin for labels. If left out, it fits what is drawn.
- params (optional): named numbers, as 2.5 or {"value": 2.5, "min": 0, "max": 5, "step": 0.1, "label": "\\\\(h\\\\)", "unit": "m"} (min and max give it a slider).
- let (optional): named values worked out from params and earlier lets, e.g. {"A": "w*h", "F": "rho*g*A*h/2"}.
- objects: what is drawn, in order (later ones on top). Each has a unique "id" and a "type".
- steps (optional): each {"caption": "…", "actions": [ … ], "duration": seconds (default 1)}. The student steps through them, back and forward, so each step should change one thing and its caption should say what to notice (1–2 sentences).

Numbers: any number can instead be an expression in quotes using params and lets: "h/2", "sqrt(2*g*h)", "if(x > 0, 1, -1)" (+ - * / ^, comparisons, pi, e, and ${FUNCTION_NAMES.join(', ')}; log is base 10, ln is natural). Let the figure compute: put the quantities in params and lets, and use expressions for positions and sizes, so lengths, labels and values always agree, and move with sliders and steps. In any text (labels, captions, cell values), [[expr]] shows a value and [[expr:2]] shows it with 2 decimals.

Text anywhere may hold \\\\( TeX \\\\). Colours: ${COLORS.join(', ')}, or "#rrggbb"; use the named ones (they suit light and dark themes): fg is the normal ink, muted is grey, and use a colour consistently for one idea (e.g. the same quantity in the figure and in the caption's TeX via \\\\color).

Objects:
${objects}
${COMMON_DOC}

Actions (in steps; objects first shown by a step start hidden):
- {"show": ["id", …]} — appear (lines draw on, the rest fades in). {"hide": [ … ]} — fade out.
- {"set": "id", "to": {field: value, …}} — change fields; positions, sizes, points and colours change smoothly.
- {"param": "name", "to": value} — change a param smoothly; everything computed from it follows.
- {"transform": "a", "into": "b"} — a turns into b (shape morphs into shape, text into text): for rewriting an equation, or one form becoming another.
- {"highlight": ["id", …], "color": "orange"} — draws attention, for that step only. For cells: {"highlight": [{"id": "mem", "cells": [[0, 2]]}]}.
- {"move": "id", "along": "pathId"} — the object travels along another object's line and stays at its end.

Example:
${EXAMPLE}`;
}
