// The assistant: a chat that can use all of Pluset. Each step is one request to the AI model chosen
// for it, which answers with a message and the tool calls to make next (as structured JSON, so it
// works with every provider, Claude Code included); the calls run here and their results go into
// the next step. It ends when a step makes no calls: that step's message is the answer.

import { fetchImage } from '../ai/generate';
import { AiError, type AiProvider, type ContentPart, type Usage } from '../ai/provider';
import { DEFAULT_SETTINGS, modelInfo, type AiSettings } from '../ai/settings';
import { scenePrompt } from '../scene/prompt';
import { runTool, screenState, TOOL_DOCS, TOOL_NAMES, type AgentHost, type ToolCall } from './tools';

/** A finished turn of the chat. */
export interface ChatTurn {
  role: 'student' | 'assistant';
  text: string;
  /** Assistant turns: what it did ("Read 4.3, 4.5"), so a follow-up knows. */
  did?: string[];
}

export const MAX_STEPS = 10;
/** Pictures from read items sent with each later step. */
const MAX_IMAGES = 8;

export const AGENT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['message', 'calls'],
  properties: {
    message: { type: 'string' },
    calls: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['tool', 'class', 'items', 'text', 'number'],
        properties: {
          tool: { type: 'string', enum: [...TOOL_NAMES] },
          class: { type: 'string' },
          items: { type: 'array', items: { type: 'string' } },
          text: { type: 'string' },
          number: { type: 'integer' },
        },
      },
    },
  },
} as const;

export const AGENT_SYSTEM = `You are Pluset's study assistant. Pluset holds a student's classes: each class has items (zyBooks sections, lecture slides, notes, files) collected from its sources, plus practice problems, summaries, cheat sheets and a grade calculator. The student is looking at Pluset as you work: you can look things up and act on their screen with tools.

Each reply is one JSON object: "message" and "calls".
- To use tools, list the calls; they run (several at once, in order) and you see their results in the next step. "message" may then be "" or a very short note.
- To finish, make no calls: "message" is then your answer to the student.
Use as few steps as you can: make every call you already know you need in the same step (e.g. read three items at once; open items and make a cheat sheet together). Don't read items you don't need. Don't check on what a tool already confirmed.

Tools (each call has tool, class, items, text, number; fill unused ones with "", [] or 0; class "" means the class shown now):
${TOOL_DOCS}

Items are named by their label as list_items shows it (e.g. "8.5", "Lecture 3"); a title works too. When the student says "this" or "the open item", they mean the item open in the viewer. When they name items loosely ("the pump lecture", "chapter 4"), find them with list_items or search before acting.

Answering:
- Answer from the student's own material: read the items it's in, and use their notation and terms. You may add general knowledge to explain, but don't contradict the material; say briefly when you go beyond it.
- When you changed what's on screen, say so in a few words; don't repeat what the screen now shows.
- Be as short as a good answer allows; no preamble, no closing offer.
- If something can't be done with these tools, say so plainly.

Format "message" with short paragraphs, using only the HTML tags <p>, <b>, <i>, <ul>, <ol>, <li>, <sub>, <sup>, and <scene> for a figure (below). Math in LaTeX: \\( ... \\) inline and \\[ ... \\] for display. No Markdown.

${scenePrompt()}`;

export interface AgentStep {
  /** A line for the student about what was just done. */
  activity?: string;
  /** A note from the model while it works. */
  note?: string;
}

export interface AgentRun {
  answer: string;
  did: string[];
  model: string;
  usage: Usage;
  steps: number;
}

function cleanCalls(data: unknown): { message: string; calls: ToolCall[] } {
  const d = (data ?? {}) as { message?: unknown; calls?: unknown };
  const calls = (Array.isArray(d.calls) ? d.calls : [])
    .map((c) => (c ?? {}) as Record<string, unknown>)
    .filter((c) => TOOL_NAMES.includes(c.tool as never))
    .map((c) => ({
      tool: c.tool as ToolCall['tool'],
      class: typeof c.class === 'string' ? c.class : '',
      items: Array.isArray(c.items) ? c.items.filter((i): i is string => typeof i === 'string') : [],
      text: typeof c.text === 'string' ? c.text : '',
      number: typeof c.number === 'number' && Number.isFinite(c.number) ? Math.round(c.number) : 0,
    }));
  return { message: typeof d.message === 'string' ? d.message : '', calls };
}

const describe = (c: ToolCall) =>
  `${c.tool}(${[c.class && `class: ${JSON.stringify(c.class)}`, c.items.length && `items: ${JSON.stringify(c.items)}`, c.text && `text: ${JSON.stringify(c.text)}`, c.number && `number: ${c.number}`].filter(Boolean).join(', ')})`;

function chatText(history: ChatTurn[]): string {
  return history
    .map((t) => (t.role === 'student' ? `Student: ${t.text}` : `You${t.did?.length ? ` (after: ${t.did.join('; ')})` : ''}: ${t.text}`))
    .join('\n\n');
}

/**
 * Answers the student's latest message (the last turn of `history`), using tools as it goes.
 * `onStep` hears what's done along the way.
 */
export async function runAgent(opts: {
  host: AgentHost;
  history: ChatTurn[];
  settings: AiSettings;
  provider: AiProvider;
  onStep: (s: AgentStep) => void;
  signal: AbortSignal;
}): Promise<AgentRun> {
  const { host, history, settings, provider, onStep, signal } = opts;
  const model = assistantModel(settings);
  const vision = settings.sendImages && (modelInfo(settings, model)?.vision ?? false);
  const earlier = history.slice(0, -1);
  const request = history[history.length - 1]?.text ?? '';
  // Fixed for the whole request (so it's cached between steps): the chat so far and the student's message.
  const head = [earlier.length ? `The chat so far:\n\n${chatText(earlier)}` : '', `The student's message:\n${request}`].filter(Boolean).join('\n\n');
  const work: string[] = [];
  const images: ContentPart[] = [];
  const seen = new Set<string>();
  const did: string[] = [];
  const usage: Usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  let answeredBy = model;

  for (let step = 1; step <= MAX_STEPS; step++) {
    if (signal.aborted) throw new AiError('cancelled', 'Cancelled.');
    const last = step === MAX_STEPS;
    const state = await screenState(host);
    const content: ContentPart[] = [
      { type: 'text', text: head, cacheable: true },
      ...(images.length ? [{ type: 'text' as const, text: 'Pictures from the items you read (slides, figures, handwritten notes), in order:' }, ...images] : []),
      {
        type: 'text',
        text: [
          work.length ? `What you've done so far for this message:\n\n${work.join('\n\n')}` : '',
          `The screen now:\n${state}`,
          last ? 'This is your last step: make no calls, and answer with what you have.' : 'Your next step:',
        ]
          .filter(Boolean)
          .join('\n\n'),
      },
    ];
    const res = await provider.requestJson({ model, system: AGENT_SYSTEM, content, schema: AGENT_SCHEMA, maxTokens: 16_000, effort: 'medium', signal });
    answeredBy = res.model || model;
    for (const k of Object.keys(usage) as (keyof Usage)[]) usage[k] += res.usage?.[k] ?? 0;
    const { message, calls } = cleanCalls(res.data);
    if (!calls.length || last) return { answer: message.trim(), did, model: answeredBy, usage, steps: step };
    if (message.trim()) onStep({ note: message.trim() });

    const results: string[] = [];
    for (const call of calls) {
      if (signal.aborted) throw new AiError('cancelled', 'Cancelled.');
      try {
        const r = await runTool(host, call);
        did.push(r.activity);
        onStep({ activity: r.activity });
        results.push(`${describe(call)} →\n${r.text}`);
        if (vision) {
          for (const img of r.images ?? []) {
            if (images.length / 2 >= MAX_IMAGES || seen.has(img.url)) continue;
            seen.add(img.url);
            const part = await fetchImage(img, signal);
            if (part) images.push({ type: 'text', text: `${img.label}${img.caption ? `: ${img.caption}` : ''} (in ${img.section})` }, part);
          }
        }
      } catch (e) {
        results.push(`${describe(call)} → failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    work.push(`Step ${step}${message.trim() ? ` (you noted: ${message.trim()})` : ''}:\n${results.join('\n\n')}`);
  }
  throw new AiError('other', 'The assistant ran out of steps.');
}

/** The model the assistant uses: its own setting, if the provider has it; else the provider's middle one. */
export function assistantModel(s: AiSettings): string {
  if (modelInfo(s, s.assistantModel)) return s.assistantModel;
  return modelInfo(s, DEFAULT_SETTINGS.assistantModel) ? DEFAULT_SETTINGS.assistantModel : s.generatorModel;
}
