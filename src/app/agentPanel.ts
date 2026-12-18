// The assistant's chat, docked over Pluset's main screen: the student asks in their own words, and
// the assistant (agent/agent.ts) looks things up and works the screen, showing what it does as it goes.

import { assistantModel, runAgent, type ChatTurn } from '../agent/agent';
import type { AgentHost } from '../agent/tools';
import { AiError } from '../ai/provider';
import { createProvider, loadSettings, modelInfo } from '../ai/settings';
import { renderAnswer, type FigureRenderer } from '../ask/dom';
import { pendingScene, renderScene, SCENE_CSS } from '../scene/view';
import { h } from './dom';
import { iconButton, iconSvg, setTip } from './icons';

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

let cssAdded = false;
function addSceneCss() {
  if (cssAdded) return;
  cssAdded = true;
  document.head.append(h('style', {}, SCENE_CSS));
}

const SUGGESTIONS = ['What’s my grade, and what do I need on the final?', 'Compare the two items I have ticked', 'Make a 1-page cheat sheet of chapter 4', 'Explain the open item with a figure'];

export interface AgentPanel {
  focus(): void;
}

export function mountAgentPanel(dock: HTMLElement, host: AgentHost, close: () => void): AgentPanel {
  addSceneCss();
  const history: ChatTurn[] = [];
  let running: AbortController | null = null;

  const log = h('div', { class: 'agent__log', 'aria-live': 'polite' });
  const input = h('textarea', { class: 'agent__input', rows: '1', placeholder: 'Ask, or tell Pluset what to do…', spellcheck: 'true' }) as HTMLTextAreaElement;
  const sendBtn = iconButton('send', 'Send (Enter)', 'icon-btn--primary agent__send');
  const newBtn = iconButton('plus', 'New chat');
  const closeBtn = iconButton('x', 'Close');
  const modelNote = h('p', { class: 'agent__model' });

  dock.replaceChildren(
    h('header', { class: 'agent__head' }, h('span', { class: 'agent__title' }, 'Assistant'), h('span', { class: 'icon-row' }, newBtn, closeBtn)),
    log,
    h('form', { class: 'agent__form' }, input, sendBtn),
    modelNote,
  );

  const refreshModel = async () => {
    const s = await loadSettings();
    const id = assistantModel(s);
    modelNote.textContent = `${modelInfo(s, id)?.label ?? id} · change it in AI settings`;
  };

  function showWelcome() {
    const chips = SUGGESTIONS.map((text) => {
      const b = h('button', { type: 'button', class: 'agent__chip secondary' }, text) as HTMLButtonElement;
      b.addEventListener('click', () => {
        input.value = text;
        input.focus();
        fitInput();
      });
      return b;
    });
    log.replaceChildren(
      h(
        'div',
        { class: 'agent__welcome' },
        h('p', {}, 'Ask about your material, or have Pluset do things for you: open and compare items, play animations, check your grades, make cheat sheets, summaries and practice problems.'),
        h('div', { class: 'agent__chips' }, ...chips),
      ),
    );
  }

  const fitInput = () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 160)}px`;
  };
  const scrollDown = () => (log.scrollTop = log.scrollHeight);

  function setRunning(controller: AbortController | null) {
    running = controller;
    sendBtn.innerHTML = iconSvg(controller ? 'stop' : 'send'); // fixed markup
    setTip(sendBtn, controller ? 'Stop' : 'Send (Enter)');
    sendBtn.classList.toggle('icon-btn--primary', !controller);
  }

  async function send() {
    const text = input.value.trim();
    if (!text || running) return;
    if (!history.length) log.replaceChildren();
    input.value = '';
    fitInput();
    history.push({ role: 'student', text });
    log.append(h('div', { class: 'agent__msg agent__msg--student' }, text));
    const steps = h('ol', { class: 'agent__steps zy-gen__steps' });
    const working = h('li', { 'data-active': 'true' }, 'Thinking');
    steps.append(working);
    const answer = h('div', { class: 'agent__answer' });
    const bubble = h('div', { class: 'agent__msg agent__msg--assistant' }, steps, answer);
    log.append(bubble);
    scrollDown();

    const controller = new AbortController();
    setRunning(controller);
    const started = performance.now();
    try {
      const settings = await loadSettings();
      const provider = createProvider(settings);
      const res = await runAgent({
        host,
        history,
        settings,
        provider,
        signal: controller.signal,
        onStep: (s) => {
          const line = s.activity ?? s.note;
          if (!line) return;
          working.before(h('li', s.note ? { class: 'agent__note' } : {}, line));
          scrollDown();
        },
      });
      working.remove();
      if (!steps.children.length) steps.remove();
      const figures = new Map<string, Node>();
      const figure: FigureRenderer = (src) => {
        if (src === null) return pendingScene();
        let f = figures.get(src);
        if (!f) figures.set(src, (f = renderScene(src)));
        return f;
      };
      answer.replaceChildren(res.answer ? renderAnswer(res.answer, figure) : h('p', { class: 'zy-muted' }, 'Done.'));
      bubble.append(h('p', { class: 'agent__meta' }, `${Math.round((performance.now() - started) / 100) / 10} s · ${res.steps} step${res.steps === 1 ? '' : 's'}`));
      history.push({ role: 'assistant', text: res.answer || 'Done.', did: res.did });
    } catch (e) {
      working.remove();
      const cancelled = e instanceof AiError && e.kind === 'cancelled';
      answer.replaceChildren(h('p', { class: 'status', 'data-tone': cancelled ? 'info' : 'error' }, cancelled ? 'Stopped.' : errorMessage(e)));
      // Left out of the chat, so asking again starts clean.
      history.pop();
    } finally {
      setRunning(null);
      scrollDown();
    }
  }

  dock.querySelector('form')!.addEventListener('submit', (e) => {
    e.preventDefault();
    void send();
  });
  sendBtn.type = 'submit';
  sendBtn.addEventListener('click', (e) => {
    if (!running) return;
    e.preventDefault();
    running.abort();
  });
  input.addEventListener('input', fitInput);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void send();
    }
    if (e.key === 'Escape') close();
    e.stopPropagation(); // Obsidian's own shortcuts stay out of the chat
  });
  newBtn.addEventListener('click', () => {
    running?.abort();
    history.length = 0;
    showWelcome();
    input.focus();
  });
  closeBtn.addEventListener('click', close);

  showWelcome();
  void refreshModel();
  return {
    focus() {
      void refreshModel();
      input.focus();
    },
  };
}
