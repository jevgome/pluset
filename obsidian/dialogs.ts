// prompt() and confirm() as Obsidian dialogs (Obsidian's window doesn't support prompt()).

import { Modal, Setting, type App } from 'obsidian';

export function askText(app: App, message: string, value: string): Promise<string | null> {
  return new Promise((resolve) => {
    let answer: string | null = null;
    const modal = new Modal(app);
    modal.setTitle(message);
    let input!: HTMLInputElement;
    new Setting(modal.contentEl).addText((t) => {
      t.setValue(value);
      input = t.inputEl;
      input.style.width = '100%';
      input.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          answer = input.value;
          modal.close();
        }
      });
    });
    new Setting(modal.contentEl)
      .addButton((b) => b.setButtonText('Cancel').onClick(() => modal.close()))
      .addButton((b) =>
        b
          .setButtonText('Save')
          .setCta()
          .onClick(() => {
            answer = input.value;
            modal.close();
          }),
      );
    modal.onClose = () => resolve(answer);
    modal.open();
    input.select();
  });
}

export function askYesNo(app: App, message: string): Promise<boolean> {
  return new Promise((resolve) => {
    let yes = false;
    const modal = new Modal(app);
    modal.contentEl.createEl('p', { text: message });
    new Setting(modal.contentEl)
      .addButton((b) => b.setButtonText('Cancel').onClick(() => modal.close()))
      .addButton((b) =>
        b
          .setButtonText('OK')
          .setWarning()
          .onClick(() => {
            yes = true;
            modal.close();
          }),
      );
    modal.onClose = () => resolve(yes);
    modal.open();
  });
}
