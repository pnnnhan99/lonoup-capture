export type EditorTool = 'crop' | 'background' | 'frame' | 'logo' | 'export';

export function createEditorTabs(onChange: (tool: EditorTool) => void) {
  const tabs = Array.from(
    document.querySelectorAll<HTMLButtonElement>('.editor-tabs [role="tab"]')
  );
  function activate(tab: HTMLButtonElement) {
    for (const item of tabs) {
      const selected = item === tab;
      item.setAttribute('aria-selected', String(selected));
      item.tabIndex = selected ? 0 : -1;
      document.getElementById(item.getAttribute('aria-controls')!)!.hidden = !selected;
    }
    document.querySelector('.editor-scroll')!.scrollTop = 0;
    onChange(tab.id.slice('editor-tab-'.length) as EditorTool);
  }
  for (const [index, tab] of tabs.entries()) {
    tab.addEventListener('click', () => activate(tab));
    tab.addEventListener('keydown', (event) => {
      const keys: Record<string, number> = {
        ArrowLeft: (index + tabs.length - 1) % tabs.length,
        ArrowRight: (index + 1) % tabs.length,
        ArrowUp: (index + tabs.length - 1) % tabs.length,
        ArrowDown: (index + 1) % tabs.length,
        Home: 0,
        End: tabs.length - 1,
      };
      const destination = keys[event.key];
      if (destination === undefined) return;
      event.preventDefault();
      const next = tabs[destination]!;
      activate(next);
      next.focus();
    });
  }
}

export function mountRatios(select: HTMLSelectElement, container: HTMLElement, label: HTMLElement) {
  container.setAttribute('role', 'radiogroup');
  container.setAttribute('aria-labelledby', label.id);
  const inputs = Array.from(select.options).map((option) => {
    const item = document.createElement('label');
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = select.id + '-choice';
    radio.value = option.value;
    const title = document.createElement('span');
    item.append(radio, title);
    container.append(item);
    radio.addEventListener('input', (event) => {
      event.stopPropagation();
      select.value = radio.value;
      select.dispatchEvent(new Event('input', { bubbles: true }));
    });
    return { radio, title };
  });
  function sync() {
    for (const { radio, title } of inputs) {
      radio.checked = radio.value === select.value;
      title.textContent =
        Array.from(select.options).find((option) => option.value === radio.value)?.textContent ??
        radio.value;
    }
  }
  select.addEventListener('input', sync);
  sync();
  return sync;
}
