// AI settings, kept on this computer only (prefs: the extension's chrome.storage.local, or
// Obsidian's per-device storage), never in the vault that syncs. API keys never leave this
// computer except in requests to the provider they belong to.

import { claudeProvider, CLAUDE_MODELS } from './anthropic';
import { claudeCodeProvider, CLAUDE_CODE_MODELS, DEFAULT_HELPER_URL } from './claudeCode';
import { SETTINGS_KEY } from './enabled';
import { prefs } from '../core/prefs';
import { helperAccess } from './helperLink';
import type { AiProvider, ModelInfo } from './provider';

/** 'none': no AI; every AI feature is hidden. */
export type ProviderId = 'anthropic' | 'claude-code' | 'none';

export interface AiSettings {
  provider: ProviderId;
  /** API key per provider (for Claude Code: the helper token). */
  apiKeys: Partial<Record<ProviderId, string>>;
  /** Address of the local Pluset helper (Claude Code provider). */
  helperUrl: string;
  generatorModel: string;
  reviewerModel: string;
  /** The assistant's model: it takes several quick steps per message, so a fast one by default. */
  assistantModel: string;
  /** Attach the book's figure images so the AI can see them (costs more tokens). */
  sendImages: boolean;
  /** Claude: if a request is declined, automatically retry on a fallback model. */
  fallbacks: boolean;
  /** How hard the model thinks: 'default' uses each task's own level (high for writing, medium for reviewing). */
  effort: EffortSetting;
  /** How many independent requests (e.g. section summaries) run at the same time. */
  parallel: number;
}

export type EffortSetting = 'default' | 'high' | 'medium' | 'low';
export const MAX_PARALLEL = 3;

export const DEFAULT_SETTINGS: AiSettings = {
  provider: 'claude-code',
  apiKeys: {},
  helperUrl: DEFAULT_HELPER_URL,
  generatorModel: 'claude-opus-5-5',
  reviewerModel: 'claude-opus-5-5',
  assistantModel: 'claude-sonnet-5-5',
  sendImages: true,
  fallbacks: true,
  effort: 'default',
  parallel: 1,
};

export interface ProviderMeta {
  id: ProviderId;
  label: string;
  models: ModelInfo[];
  keyLabel: string;
  keyHint: string;
  help: string;
  helpUrl: string | null;
}

export const PROVIDERS: ProviderMeta[] = [
  {
    id: 'claude-code',
    label: 'Claude Code (your Claude plan)',
    models: CLAUDE_CODE_MODELS,
    keyLabel: 'Helper token (only for a helper you start yourself)',
    keyHint: 'leave empty: Pluset starts the helper',
    help: 'Uses your Claude subscription through Claude Code, no API key needed. Run "npm run helper:install" in the project folder once; Pluset then starts the helper whenever it needs it (in Chrome and in Obsidian).',
    helpUrl: null,
  },
  {
    id: 'anthropic',
    label: 'Claude API (API key)',
    models: CLAUDE_MODELS,
    keyLabel: 'API key',
    keyHint: 'sk-ant-…',
    help: 'Pay-as-you-go API access, billed separately from Claude subscriptions.',
    helpUrl: 'https://platform.claude.com/settings/keys',
  },
  {
    id: 'none',
    label: 'None (no AI features)',
    models: [],
    keyLabel: '',
    keyHint: '',
    help: 'AI features are turned off and hidden: generated problems, summaries, cheat sheets and Ask. Everything else works as usual. Choose a provider here to turn them back on.',
    helpUrl: null,
  },
];

const KEY = SETTINGS_KEY;

export async function loadSettings(): Promise<AiSettings> {
  const saved = (await prefs().get<Partial<AiSettings>>(KEY)) ?? {};
  // Settings saved before the Claude Code provider existed had an API key: keep using the API then.
  const provider = saved.provider ?? (saved.apiKeys?.anthropic ? 'anthropic' : DEFAULT_SETTINGS.provider);
  const parallel = Math.min(MAX_PARALLEL, Math.max(1, Math.round(Number(saved.parallel) || 1)));
  const effort = (['default', 'high', 'medium', 'low'] as const).find((e) => e === saved.effort) ?? 'default';
  return { ...DEFAULT_SETTINGS, ...saved, provider, effort, parallel, apiKeys: { ...(saved.apiKeys ?? {}) } };
}

export async function saveSettings(s: AiSettings): Promise<void> {
  await prefs().set(KEY, s);
}

export function providerMeta(id: ProviderId): ProviderMeta {
  return PROVIDERS.find((p) => p.id === id) ?? PROVIDERS[0]!;
}

export function modelInfo(s: AiSettings, id: string): ModelInfo | undefined {
  return providerMeta(s.provider).models.find((m) => m.id === id);
}

/** Builds the configured provider, or explains what's missing. */
export function createProvider(s: AiSettings): AiProvider {
  if (s.provider === 'none') throw new Error('AI features are turned off. Choose a provider in AI settings to use them.');
  const key = s.apiKeys[s.provider]?.trim();
  // The helper: the one Chrome starts, or a hand-started one whose token is in the settings.
  if (s.provider === 'claude-code') return withEffort(claudeCodeProvider(() => helperAccess({ helperUrl: s.helperUrl, token: key })), s.effort);
  if (!key) throw new Error(`Add your ${providerMeta(s.provider).keyLabel.toLowerCase()} in AI settings first.`);
  const provider = claudeProvider({ apiKey: key, fallbacks: s.fallbacks });
  return withEffort(provider, s.effort);
}

/** Applies the effort setting to every request, unless it is 'default'. */
export function withEffort(provider: AiProvider, effort: EffortSetting): AiProvider {
  if (effort === 'default') return provider;
  return { ...provider, requestJson: (req) => provider.requestJson({ ...req, effort }), streamText: (req) => provider.streamText({ ...req, effort }) };
}
