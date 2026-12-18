// The AI features of Pluset's main screen (generated problems, summaries, cheat sheets and their
// settings), for the extension's app page and the Obsidian plugin alike.

import { aiEnabled, watchAiEnabled } from '../ai/enabled';
import { listAiProblems } from '../ai/store';
import { runGeneration } from './aiGenerate';
import { mountAgentPanel } from './agentPanel';
import { aiSectionPanel } from './aiSectionPanel';
import { mountAiSettings } from './aiSettingsPanel';
import { mountCheatSheet } from './cheatSheetPanel';
import type { AiFeature } from './shell';
import { runSummaries } from './summaryPanel';

export const aiFeature: AiFeature = {
  mountSettings: mountAiSettings,
  enabled: aiEnabled,
  watchEnabled: watchAiEnabled,
  listProblems: (space) => listAiProblems(space),
  sectionPanel: aiSectionPanel,
  runGeneration,
  runSummaries,
  mountCheatSheet,
  mountAgent: mountAgentPanel,
};
