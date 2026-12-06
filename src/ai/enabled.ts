// Whether AI features are on ("None" in AI settings turns them all off). Its own small module so
// the content scripts on zyBooks and HuskyCT can check it without the providers' code.

import { prefs } from '../core/prefs';

/** Where AI settings are kept (this computer's prefs). */
export const SETTINGS_KEY = 'ai:settings';

const isOn = (saved: unknown) => (saved as { provider?: string } | undefined)?.provider !== 'none';

export async function aiEnabled(): Promise<boolean> {
  return isOn(await prefs().get(SETTINGS_KEY));
}

/** Calls `onChange` now and whenever AI is turned on or off. */
export function watchAiEnabled(onChange: (on: boolean) => void): void {
  void aiEnabled().then(onChange, () => {});
  prefs().watch(SETTINGS_KEY, (value, old) => {
    if (isOn(value) !== isOn(old)) onChange(isOn(value));
  });
}
