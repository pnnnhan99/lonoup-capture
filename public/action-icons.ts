const paths = {
  capture: 'M8 4H4v4m12-4h4v4M4 16v4h4m12-4v4h-4M9 12a3 3 0 1 0 6 0 3 3 0 0 0-6 0',
  clipboard: 'M9 5H6a2 2 0 0 0-2 2v13h16V7a2 2 0 0 0-2-2h-3M9 3h6v4H9z',
  download: 'M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4',
  copy: 'M8 8h12v12H8zM16 4H4v12',
  refresh: 'M20 7v5h-5m5 0a8 8 0 1 0-2 5',
  edit: 'm14 7 3 3M4 20l4-1L20 7a2.1 2.1 0 0 0-3-3L5 16z',
  move: 'M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3m12-6 3 3-3 3',
  reset: 'M4 11h5m-5 0V6m0 5a8 8 0 1 1 2 6',
  save: 'M4 4h13l3 3v13H4zM8 4v5h8V4m-8 16v-7h8v7',
  add: 'M12 5v14M5 12h14',
  cancel: 'm6 6 12 12M18 6 6 18',
  delete: 'M4 6h16m-10 4v7m4-7v7M6 6l1 14h10l1-14M9 6V3h6v3',
  check: 'm5 12 5 5L19 8',
  open: 'M13 4h7v7m0-7-9 9m-3-9H4v16h16v-4',
  layers: 'm12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5',
  preview: 'M3 12s3-6 9-6 9 6 9 6-3 6-9 6-9-6-9-6Zm7 0a2 2 0 1 0 4 0 2 2 0 0 0-4 0',
};

export type ActionIcon = keyof typeof paths;

export function actionIcon(name: ActionIcon) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.classList.add('action-icon');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('viewBox', '0 0 24 24');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', paths[name]);
  svg.append(path);
  return svg;
}

export function mountActionIcons() {
  document.querySelectorAll<HTMLElement>('[data-icon]').forEach((target) => {
    target.prepend(actionIcon(target.dataset.icon as ActionIcon));
  });
}
