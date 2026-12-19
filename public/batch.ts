import type { BatchRecord } from '../src/capture/batch';
import type { CaptureStore } from '../src/capture/store';
import { actionIcon, type ActionIcon } from './action-icons';

type Capture = ReturnType<CaptureStore['capture']>;
type Dependencies = {
  request: (path: string, method?: string, data?: object) => Promise<Response>;
  readmeOptions: () => object;
  download: (blob: Blob, name: string) => void;
  exportImage: (capture: Capture) => Promise<void>;
  open: (capture: Capture) => void;
  translate: (key: string) => string;
  error: (error: unknown) => void;
};

export function createBatchView({
  request,
  readmeOptions,
  download,
  exportImage,
  open,
  translate: t,
  error,
}: Dependencies) {
  const node = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const start = node<HTMLButtonElement>('batch-start');
  const cancel = node<HTMLButtonElement>('batch-cancel');
  const zip = node<HTMLButtonElement>('batch-zip');
  const list = node('batch-list');
  const states = {
    pending: 'batchPending',
    running: 'batchRunning',
    complete: 'batchComplete',
    failed: 'batchFailed',
    invalid: 'batchInvalid',
    cancelled: 'batchCancelled',
  };
  let record: BatchRecord | null = null;
  let poll: ReturnType<typeof setTimeout>;
  let version = 0;
  let busy = false;
  let zipping = false;

  function action(label: string, icon: ActionIcon, run: () => void | Promise<void>, index: number) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.action = label;
    button.dataset.index = String(index);
    button.append(actionIcon(icon), t(label));
    button.addEventListener('click', () => {
      if (button.disabled) return;
      button.disabled = true;
      void Promise.resolve()
        .then(run)
        .catch(error)
        .finally(() => {
          button.disabled = false;
        });
    });
    return button;
  }

  function syncButtons() {
    start.disabled = busy || !!record?.active;
    cancel.disabled = busy || !record?.items.some((item) => item.state === 'pending');
    zip.disabled = zipping || !!record?.active || !record?.items.some((item) => item.capture);
  }

  function render() {
    syncButtons();
    node('batch-results').hidden = !record;
    if (!record) return;
    const { id, items, duplicates } = record;
    const count = items.filter(
      (item) => item.state !== 'pending' && item.state !== 'running'
    ).length;
    const progress = node<HTMLProgressElement>('batch-progress');
    progress.max = items.length;
    progress.value = count;
    const summary =
      (record.active && Number(document.documentElement.dataset.retryAt) > Date.now()
        ? t('cloud_wait') + ' · '
        : '') +
      t('batchProgress').replace('{done}', String(count)).replace('{total}', String(items.length)) +
      (duplicates ? ' · ' + t('batchDuplicates').replace('{count}', String(duplicates)) : '');
    const status = node('batch-summary');
    if (status.textContent !== summary) status.textContent = summary;
    const focused = document.activeElement as HTMLElement | null;
    const focusedAction = list.contains(focused) ? focused?.dataset.action : undefined;
    const focusedIndex = focused?.dataset.index;
    list.replaceChildren(
      ...items.map((item, index) => {
        const row = document.createElement('article');
        row.className = 'item';
        row.dataset.state = item.state;
        const identity = document.createElement('div');
        identity.className = 'identity';
        const title = document.createElement('h3');
        title.textContent = item.url;
        const message = document.createElement('p');
        message.textContent = t(states[item.state]) + (item.error ? ' · ' + t(item.error) : '');
        identity.append(title, message);
        const actions = document.createElement('div');
        actions.className = 'item-actions';
        if (item.capture) {
          const capture = item.capture;
          actions.append(
            action('preview', 'preview', () => open(capture), index),
            action('download', 'download', () => exportImage(capture), index)
          );
        } else if (item.state === 'failed') {
          actions.append(
            action(
              'batchRetry',
              'refresh',
              () => update('batches/' + id + '/retry', { index }),
              index
            )
          );
        }
        row.append(identity, actions);
        return row;
      })
    );
    if (focusedAction && focusedIndex) {
      list
        .querySelector<HTMLButtonElement>(
          '[data-action="' + focusedAction + '"][data-index="' + focusedIndex + '"]'
        )
        ?.focus({ preventScroll: true });
    }
  }

  async function update(path = 'batches', data?: object) {
    if (busy) return;
    const serial = ++version;
    clearTimeout(poll);
    busy = !!data;
    syncButtons();
    try {
      const next = (await (
        await request(path, data ? 'POST' : 'GET', data)
      ).json()) as BatchRecord | null;
      if (serial !== version) return;
      if (
        (next?.active && document.documentElement.dataset.retryAt) ||
        JSON.stringify(next) !== JSON.stringify(record)
      ) {
        record = next;
        render();
      }
    } catch (problem) {
      if (serial === version) error(problem);
    } finally {
      if (serial === version) {
        busy = false;
        syncButtons();
        if (record?.active) poll = setTimeout(() => void update(), 650);
      }
    }
  }

  node('batch-form').addEventListener('submit', (event) => {
    event.preventDefault();
    if (start.disabled) return;
    const urls = node<HTMLTextAreaElement>('batch-urls')
      .value.split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    void update('batches', {
      urls,
      mode: 'auto',
      theme: node<HTMLSelectElement>('batch-theme').value,
      brandId: node<HTMLSelectElement>('batch-brand').value || null,
      presetId: node<HTMLSelectElement>('batch-preset').value || null,
      readme: readmeOptions(),
    });
  });
  cancel.addEventListener('click', () => {
    if (record) void update('batches/' + record.id + '/cancel', {});
  });
  zip.addEventListener('click', async () => {
    if (!record || zip.disabled) return;
    const id = record.id;
    zipping = true;
    syncButtons();
    try {
      const response = await request('batches/' + id + '/zip');
      download(await response.blob(), 'lonoup-batch-' + id.slice(0, 8) + '.zip');
    } catch (problem) {
      error(problem);
    } finally {
      zipping = false;
      syncButtons();
    }
  });
  return { refresh: () => update(), render };
}
