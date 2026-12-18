// Sidebar form for AI settings: provider, key or helper token, models and options.
// Saves on every change and re-renders when the provider changes.

import { checkHelper, DEFAULT_HELPER_URL } from '../ai/claudeCode';
import { HELPER_RESTART, helperAccess, nativeHelper } from '../ai/helperLink';
import { loadSettings, MAX_PARALLEL, PROVIDERS, providerMeta, saveSettings, type AiSettings, type EffortSetting, type ProviderId } from '../ai/settings';
import { h } from './dom';

export async function mountAiSettings(container: HTMLElement): Promise<void> {
  let s = await loadSettings();
  const status = h('p', { class: 'status', role: 'status' });
  const setStatus = (text: string, tone: 'ok' | 'error' | 'info' = 'ok') => {
    status.textContent = text;
    status.dataset.tone = tone;
  };
  const update = async (patch: Partial<AiSettings>, rerender = false) => {
    s = { ...s, ...patch };
    await saveSettings(s);
    if (rerender) render();
    setStatus('Saved.');
  };

  function render() {
    const meta = providerMeta(s.provider);

    const providerSelect = h('select', { id: 'ai-provider' }) as HTMLSelectElement;
    for (const p of PROVIDERS) providerSelect.append(h('option', { value: p.id }, p.label));
    providerSelect.value = s.provider;
    providerSelect.addEventListener('change', () => {
      const id = providerSelect.value as ProviderId;
      const models = providerMeta(id).models;
      // "None" has no models: keep the chosen ones for when AI is turned back on.
      const keep = (m: string) => (!models.length || models.some((x) => x.id === m) ? m : models[0]!.id);
      void update({ provider: id, generatorModel: keep(s.generatorModel), reviewerModel: keep(s.reviewerModel), assistantModel: keep(s.assistantModel) }, true);
    });

    if (s.provider === 'none') {
      container.replaceChildren(h('label', { class: 'field' }, h('span', {}, 'Provider'), providerSelect), h('p', { class: 'hint' }, meta.help), status);
      return;
    }

    const keyInput = h('input', { id: 'ai-key', type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: meta.keyHint }) as HTMLInputElement;
    keyInput.value = s.apiKeys[s.provider] ?? '';
    keyInput.addEventListener('change', () => void update({ apiKeys: { ...s.apiKeys, [s.provider]: keyInput.value.trim() } }));

    const modelSelect = (id: string, value: string, field: 'generatorModel' | 'reviewerModel' | 'assistantModel') => {
      const sel = h('select', { id }) as HTMLSelectElement;
      for (const m of meta.models) sel.append(h('option', { value: m.id }, m.label));
      sel.value = meta.models.some((m) => m.id === value) ? value : meta.models[0]!.id;
      sel.addEventListener('change', () => void update({ [field]: sel.value }));
      return sel;
    };

    const checkbox = (label: string, checked: boolean, onChange: (v: boolean) => void) => {
      const c = h('input', { type: 'checkbox' }) as HTMLInputElement;
      c.checked = checked;
      c.addEventListener('change', () => onChange(c.checked));
      return h('label', { class: 'check' }, c, h('span', {}, label));
    };

    const effortSelect = h(
      'select',
      { id: 'ai-effort' },
      h('option', { value: 'default' }, 'Default (high for writing, medium for reviewing)'),
      h('option', { value: 'high' }, 'High (most thorough, slowest)'),
      h('option', { value: 'medium' }, 'Medium (faster)'),
      h('option', { value: 'low' }, 'Low (fastest, least thorough)'),
    ) as HTMLSelectElement;
    effortSelect.value = s.effort;
    effortSelect.addEventListener('change', () => void update({ effort: effortSelect.value as EffortSetting }));

    const parallelSelect = h('select', { id: 'ai-parallel' }) as HTMLSelectElement;
    for (let n = 1; n <= MAX_PARALLEL; n++) parallelSelect.append(h('option', { value: String(n) }, n === 1 ? '1 (one after another)' : String(n)));
    parallelSelect.value = String(s.parallel);
    parallelSelect.addEventListener('change', () => void update({ parallel: Number(parallelSelect.value) }));

    const providerFields: HTMLElement[] = [];
    if (s.provider === 'claude-code') {
      const urlInput = h('input', { type: 'url', spellcheck: 'false', placeholder: DEFAULT_HELPER_URL }) as HTMLInputElement;
      urlInput.value = s.helperUrl;
      urlInput.addEventListener('change', () => void update({ helperUrl: urlInput.value.trim() || DEFAULT_HELPER_URL }));
      const test = h('button', { type: 'button', class: 'secondary' }, 'Test connection') as HTMLButtonElement;
      test.addEventListener('click', async () => {
        setStatus('Checking…', 'info');
        try {
          const manual = (s.apiKeys['claude-code'] ?? '').trim();
          const native = manual ? null : await nativeHelper();
          const health = await checkHelper(await helperAccess({ helperUrl: s.helperUrl, token: manual }));
          if (health.claude === false) {
            setStatus(
              'Connected to the helper, but Claude Code isn’t installed on this computer (or the helper can’t find it). Install it from claude.com/claude-code and sign in by running "claude" once, or choose "Claude API" or "None" above.',
              'error',
            );
          } else setStatus(native && 'url' in native ? 'Connected to the helper (Pluset starts it when it needs it).' : 'Connected to the helper.');
        } catch (e) {
          setStatus(e instanceof Error ? e.message : String(e), 'error');
        }
      });
      providerFields.push(
        h('label', { class: 'field' }, h('span', {}, 'Helper address (only for a helper you start yourself)'), urlInput),
        test,
        checkbox('Send figure images and PDFs (better results, uses more of your limits)', s.sendImages, (v) => void update({ sendImages: v })),
      );
    } else {
      providerFields.push(
        checkbox('Send figure images and PDFs (better results, costs more)', s.sendImages, (v) => void update({ sendImages: v })),
        checkbox('If Claude declines a request, retry on a fallback model', s.fallbacks, (v) => void update({ fallbacks: v })),
      );
    }

    container.replaceChildren(
      h('label', { class: 'field' }, h('span', {}, 'Provider'), providerSelect),
      h(
        'p',
        { class: 'hint' },
        meta.help,
        meta.helpUrl ? ' ' : '',
        meta.helpUrl ? h('a', { href: meta.helpUrl, target: '_blank', rel: 'noopener noreferrer' }, 'Get an API key') : '',
      ),
      h('label', { class: 'field' }, h('span', {}, meta.keyLabel), keyInput),
      h('p', { class: 'hint' }, 'Stored only on this computer.'),
      ...providerFields,
      h('label', { class: 'field' }, h('span', {}, 'Model that writes (problems, summaries, cheat sheets)'), modelSelect('ai-gen-model', s.generatorModel, 'generatorModel')),
      h('label', { class: 'field' }, h('span', {}, 'Model that reviews problems'), modelSelect('ai-rev-model', s.reviewerModel, 'reviewerModel')),
      h('label', { class: 'field' }, h('span', {}, 'Model for the assistant (chat)'), modelSelect('ai-agent-model', s.assistantModel, 'assistantModel')),
      h('label', { class: 'field' }, h('span', {}, 'Effort'), effortSelect),
      h('p', { class: 'hint' }, 'How long the model thinks before answering. Lower is faster and uses less of your plan or budget, but may miss details.'),
      h('label', { class: 'field' }, h('span', {}, 'Sections at once'), parallelSelect),
      h(
        'p',
        { class: 'hint' },
        'For summaries: how many sections are written at the same time. Same total usage, finishes sooner, but more likely to hit a rate limit.',
        s.provider === 'claude-code' ? ` Needs the helper from this version or later (to restart it, ${HELPER_RESTART}).` : '',
      ),
      status,
    );
  }

  render();
}
