const palette = ['#043c29', '#007e42', '#02ac3e', '#121212', '#f4f4f5'];

export function createColorPicker(t: (key: string) => string) {
  const dialog = document.getElementById('editor-color-picker')!;
  const heading = document.getElementById('color-picker-title')!;
  const hex = document.querySelector<HTMLInputElement>('#color-hex')!;
  const native = document.querySelector<HTMLInputElement>('#color-native')!;
  const error = document.getElementById('color-error')!;
  let current: { input: HTMLInputElement; button: HTMLButtonElement; label: string } | undefined;
  const swatches = new Map<HTMLInputElement, HTMLButtonElement>();
  const opened = () => dialog.matches(':popover-open');

  function sync(input: HTMLInputElement) {
    const swatch = swatches.get(input);
    if (!swatch) return;
    swatch.style.setProperty('--swatch', input.value);
    swatch.querySelector('span')!.textContent = input.value.toUpperCase();
  }

  function setColor(value: string) {
    if (!current) return;
    native.value = value;
    if (current.input.value !== value) {
      current.input.value = value;
      sync(current.input);
      current.input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    error.hidden = true;
    hex.removeAttribute('aria-invalid');
    hex.removeAttribute('aria-describedby');
  }

  function readHex() {
    const value = hex.value.trim();
    return /^#?[a-f0-9]{6}$/i.test(value) ? '#' + value.replace(/^#/, '').toLowerCase() : null;
  }

  hex.addEventListener('input', () => {
    const value = readHex();
    if (value) setColor(value);
  });
  hex.addEventListener('change', () => {
    const value = readHex();
    if (value) hex.value = value.toUpperCase();
    else {
      error.hidden = false;
      hex.setAttribute('aria-invalid', 'true');
      hex.setAttribute('aria-describedby', error.id);
    }
  });
  hex.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const value = readHex();
    if (!value) return hex.dispatchEvent(new Event('change'));
    setColor(value);
    dialog.hidePopover();
    current?.button.focus();
  });
  native.addEventListener('input', () => {
    hex.value = native.value.toUpperCase();
    setColor(native.value);
  });
  for (const value of palette) {
    const button = document.createElement('button');
    button.type = 'button';
    button.style.setProperty('--swatch', value);
    button.setAttribute('aria-label', value.toUpperCase());
    button.addEventListener('click', () => {
      hex.value = value.toUpperCase();
      setColor(value);
    });
    document.getElementById('color-presets')!.append(button);
  }
  document.getElementById('color-picker-done')!.addEventListener('click', () => {
    if (opened()) dialog.hidePopover();
    current?.button.focus();
  });

  function position() {
    if (!current || !opened()) return;
    const anchor = current.button.getBoundingClientRect();
    const viewport = window.visualViewport;
    const left = viewport?.offsetLeft ?? 0;
    const top = viewport?.offsetTop ?? 0;
    const right = left + (viewport?.width ?? window.innerWidth);
    const bottom = top + (viewport?.height ?? window.innerHeight);
    dialog.style.maxHeight = Math.max(1, bottom - top - 16) + 'px';
    const below = anchor.bottom + 8;
    const preferred =
      below + dialog.offsetHeight <= bottom - 8 ? below : anchor.top - dialog.offsetHeight - 8;
    dialog.style.left =
      Math.max(left + 8, Math.min(anchor.left, right - dialog.offsetWidth - 8)) + 'px';
    dialog.style.top =
      Math.max(top + 8, Math.min(preferred, bottom - dialog.offsetHeight - 8)) + 'px';
  }
  window.addEventListener('resize', position);
  window.visualViewport?.addEventListener('resize', position);
  window.visualViewport?.addEventListener('scroll', position);
  window.addEventListener('scroll', position, true);
  dialog.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    dialog.hidePopover();
    current?.button.focus();
  });
  dialog.addEventListener('toggle', () => {
    if (!opened()) current?.button.setAttribute('aria-expanded', 'false');
  });

  function mount(input: HTMLInputElement, label: string, title: HTMLElement) {
    const button = document.createElement('button');
    const value = document.createElement('span');
    value.id = input.id + '-hex';
    title.id = input.id + '-label';
    button.type = 'button';
    button.className = 'color-swatch';
    button.setAttribute('aria-labelledby', title.id + ' ' + value.id);
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-controls', dialog.id);
    button.setAttribute('aria-expanded', 'false');
    button.append(value);
    input.hidden = true;
    swatches.set(input, button);
    button.addEventListener('click', () => {
      if (opened() && current?.button === button) {
        dialog.hidePopover();
        return;
      }
      if (opened()) dialog.hidePopover();
      current?.button.setAttribute('aria-expanded', 'false');
      current = { input, button, label };
      heading.textContent = t(current.label);
      hex.value = input.value.toUpperCase();
      native.value = input.value;
      error.hidden = true;
      hex.removeAttribute('aria-invalid');
      hex.removeAttribute('aria-describedby');
      dialog.showPopover();
      button.setAttribute('aria-expanded', 'true');
      position();
      hex.focus({ preventScroll: true });
      hex.select();
    });
    sync(input);
    return button;
  }

  return {
    mount,
    sync,
    close: () => {
      if (opened()) dialog.hidePopover();
    },
  };
}
