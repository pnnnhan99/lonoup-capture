import { CaptureError, repositoryUrl, targetUrl, type Mode, type Theme } from './input';
import type { Edit, ReadmeOptions } from './schema';
import type { CaptureStore } from './store';

export const MAX_BATCH_ITEMS = 10;
export const MAX_ZIP_BYTES = 48 * 1024 * 1024;

type Capture = ReturnType<CaptureStore['capture']>;
type Item = {
  url: string;
  state: 'pending' | 'running' | 'complete' | 'failed' | 'invalid' | 'cancelled';
  error?: string;
  capture?: Capture;
};

export type BatchRecord = {
  id: string;
  items: Item[];
  duplicates: number;
  active: boolean;
};

export type Options = { mode: Mode; theme: Theme; readme: ReadmeOptions; edit: Edit };

export class BatchQueue {
  private current?: { record: BatchRecord; options: Options };
  private work?: Promise<void>;

  constructor(
    private readonly capture: (url: string, options: Options) => Promise<Capture>,
    private readonly checkpoint?: () => Promise<void>,
    private readonly pace?: () => Promise<void>
  ) {}

  get(id?: string) {
    const record = this.current?.record ?? null;
    if (id && record?.id !== id) throw new CaptureError('batch_missing', 404);
    return record;
  }

  start(urls: unknown, options: Options) {
    if (this.work) throw new CaptureError('batch_busy', 429);
    if (!Array.isArray(urls) || !urls.length) throw new CaptureError('batch_empty', 400);
    if (urls.length > MAX_BATCH_ITEMS) throw new CaptureError('batch_limit', 422);
    const seen = new Set<string>();
    const items: Item[] = [];
    let duplicates = 0;
    for (const value of urls) {
      if (typeof value !== 'string' || !value.trim() || value.length > 2048) {
        throw new CaptureError('invalid_fields', 400);
      }
      try {
        const input = targetUrl(value);
        const repository = repositoryUrl(input);
        const repoMode = options.mode === 'readme' || options.mode === 'overview';
        if (repoMode && !repository) throw new CaptureError('repository_required', 400);
        const url = repository && (repoMode || options.mode === 'auto') ? repository : input;
        const key = url === repository ? url.href.toLowerCase() : url.href;
        if (seen.has(key)) {
          duplicates++;
        } else {
          seen.add(key);
          items.push({ url: url.href, state: 'pending' });
        }
      } catch (error) {
        if (!(error instanceof CaptureError)) throw error;
        items.push({ url: value, state: 'invalid', error: error.code });
      }
    }
    const record: BatchRecord = { id: crypto.randomUUID(), items, duplicates, active: false };
    this.current = { record, options };
    this.run();
    return record;
  }

  cancel(id: string) {
    const record = this.get(id)!;
    for (const item of record.items) {
      if (item.state === 'pending') item.state = 'cancelled';
    }
    return record;
  }

  retry(id: string, index: unknown) {
    const record = this.get(id)!;
    if (
      typeof index !== 'number' ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= record.items.length
    ) {
      throw new CaptureError('invalid_fields', 400);
    }
    const item = record.items[index]!;
    if (item.state !== 'failed') throw new CaptureError('batch_retry_unavailable', 409);
    item.state = 'pending';
    delete item.error;
    this.run();
    return record;
  }

  snapshot() {
    return this.current;
  }
  restore(snapshot: NonNullable<BatchQueue['current']>) {
    this.current = snapshot;
    snapshot.record.active = false;
    for (const item of snapshot.record.items) {
      if (item.state === 'pending' || item.state === 'running') {
        item.state = 'failed';
        item.error = 'batch_interrupted';
      }
    }
  }
  private run() {
    const current = this.current;
    if (!current || this.work || !current.record.items.some((item) => item.state === 'pending')) {
      return;
    }
    current.record.active = true;
    this.work = this.drain(current).finally(() => {
      current.record.active = false;
      this.work = undefined;
    });
  }

  private async drain({ record, options }: NonNullable<BatchQueue['current']>) {
    let item = record.items.find((item) => item.state === 'pending');
    while (item) {
      if (this.pace) {
        await this.pace();
        if (item.state !== 'pending') {
          item = record.items.find((i) => i.state === 'pending');
          continue;
        }
      }
      item.state = 'running';
      try {
        item.capture = await this.capture(item.url, options);
        item.state = 'complete';
      } catch (error) {
        item.state = 'failed';
        item.error = error instanceof CaptureError ? error.code : 'internal_error';
        if (['cloud_quota', 'cloud_access', 'storage_failed'].includes(item.error)) {
          this.cancel(record.id);
        }
      }
      await this.checkpoint?.();
      item = record.items.find((item) => item.state === 'pending');
    }
  }

  async close() {
    if (this.current) this.cancel(this.current.record.id);
    await this.work;
  }
}
