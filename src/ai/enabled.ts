// Whether AI features are on ("None" in AI settings turns them all off). Its own small module so
// the content scripts on zyBooks and HuskyCT can check it without the providers' code.

/** Where AI settings are kept (chrome.storage.local). */
export const SETTINGS_KEY = 'ai:settings';

const isOn = (saved: unknown) => (saved as { provider?: string } | undefined)?.provider !== 'none';

export async function aiEnabled(): Promise<boolean> {
  const got = await chrome.storage.local.get(SETTINGS_KEY);
  return isOn(got[SETTINGS_KEY]);
}

/** Calls `onChange` now and whenever AI is turned on or off. */
export function watchAiEnabled(onChange: (on: boolean) => void): void {
  void aiEnabled().then(onChange, () => {});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && SETTINGS_KEY in changes) {
      const was = isOn(changes[SETTINGS_KEY]!.oldValue);
      const now = isOn(changes[SETTINGS_KEY]!.newValue);
      if (was !== now) onChange(now);
    }
  });
}
