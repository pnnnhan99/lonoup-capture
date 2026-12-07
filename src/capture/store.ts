import { Database } from 'bun:sqlite';
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { CaptureError, type Mode, type Theme } from './input';
import { defaultOverlay, edit, isId, type Edit, type Overlay } from './schema';

const MAX_CAPTURES = 60;
const MAX_CAPTURE_BYTES = 256 * 1024 * 1024;
const MAX_BRANDS = 25;

export const initialSettings = {
  language: 'en' as 'en' | 'vi',
  appearance: 'system' as 'system' | Theme,
  theme: 'light' as Theme,
  captureMode: 'auto' as Mode,
  defaultBrandId: null as string | null,
  defaultEdit: null as Edit | null,
};

type Settings = typeof initialSettings;
type BrandRow = { id: string; name: string; logo: string; rules: string };
type CaptureRow = {
  id: string;
  url: string;
  title: string;
  mode: Exclude<Mode, 'auto'>;
  theme: Theme;
  width: number;
  height: number;
  bytes: number;
  createdAt: string;
  editor: string;
};

export class CaptureStore {
  private db: Database;
  private assets: string;

  constructor(directory: string) {
    const root = resolve(directory);
    this.assets = join(root, 'assets');
    mkdirSync(this.assets, { recursive: true, mode: 0o700 });
    this.db = new Database(join(root, 'capture.sqlite'), { create: true, strict: true });
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=4000;');
    this.db
      .transaction(() => {
        const { user_version } = this.db
          .query<{ user_version: number }, []>('PRAGMA user_version')
          .get()!;
        if (user_version > 1) {
          throw new Error('This data directory requires a newer version of LonoUp Capture');
        }
        this.db.exec(
          'CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);' +
            'CREATE TABLE IF NOT EXISTS brands (id TEXT PRIMARY KEY, name TEXT NOT NULL, logo TEXT NOT NULL, rules TEXT NOT NULL);' +
            'CREATE TABLE IF NOT EXISTS captures (id TEXT PRIMARY KEY, url TEXT NOT NULL, title TEXT NOT NULL, mode TEXT NOT NULL, theme TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, bytes INTEGER NOT NULL, createdAt TEXT NOT NULL, editor TEXT NOT NULL);' +
            'CREATE INDEX IF NOT EXISTS capture_order ON captures(createdAt DESC);' +
            'PRAGMA user_version=1;'
        );
      })
      .immediate();
    this.collect();
  }

  close() {
    this.db.close();
  }

  settings(): Settings {
    const row = this.db.query<{ data: string }, []>('SELECT data FROM settings WHERE id=1').get();
    return { ...initialSettings, ...(row ? JSON.parse(row.data) : {}) };
  }

  updateSettings(values: Partial<Settings>) {
    return this.db
      .transaction(() => {
        const settings = { ...this.settings(), ...values };
        if (settings.defaultBrandId) this.brandRow(settings.defaultBrandId);
        this.db.run('INSERT OR REPLACE INTO settings VALUES (1, ?)', [JSON.stringify(settings)]);
        return settings;
      })
      .immediate();
  }

  private brandRow(id: string) {
    const row = this.db.query<BrandRow, [string]>('SELECT * FROM brands WHERE id=?').get(id);
    if (!row) throw new CaptureError('brand_missing', 404);
    return row;
  }

  private brandView(row: BrandRow) {
    return {
      id: row.id,
      name: row.name,
      overlay: JSON.parse(row.rules) as Overlay,
      logoUrl: '/api/v1/brands/' + row.id + '/logo?v=' + row.logo,
    };
  }

  brands() {
    return this.db
      .query<BrandRow, []>('SELECT * FROM brands ORDER BY name COLLATE NOCASE,id')
      .all()
      .map((row) => this.brandView(row));
  }

  brand(id: string) {
    return this.brandView(this.brandRow(id));
  }

  createBrand(name: string, logo: Buffer, rules: Overlay) {
    const id = randomUUID();
    this.db
      .transaction(() => {
        const count = this.db
          .query<{ count: number }, []>('SELECT COUNT(*) AS count FROM brands')
          .get()!.count;
        if (count >= MAX_BRANDS) throw new CaptureError('brand_limit', 422);
        const asset = randomUUID();
        this.write(asset, logo);
        this.db.run('INSERT INTO brands VALUES (?, ?, ?, ?)', [
          id,
          name,
          asset,
          JSON.stringify(rules),
        ]);
        if (count === 0 && !this.settings().defaultBrandId) {
          this.updateSettings({ defaultBrandId: id });
        }
      })
      .immediate();
    return this.brand(id);
  }

  updateBrand(id: string, changes: { name?: string; overlay?: Overlay; logo?: Buffer }) {
    this.db
      .transaction(() => {
        const row = this.brandRow(id);
        const asset = changes.logo ? randomUUID() : row.logo;
        if (changes.logo) this.write(asset, changes.logo);
        this.db.run('UPDATE brands SET name=?, logo=?, rules=? WHERE id=?', [
          changes.name ?? row.name,
          asset,
          changes.overlay ? JSON.stringify(changes.overlay) : row.rules,
          id,
        ]);
      })
      .immediate();
    if (changes.logo) this.collect();
    return this.brand(id);
  }

  deleteBrand(id: string) {
    this.db
      .transaction(() => {
        this.brandRow(id);
        if (this.settings().defaultBrandId === id) this.updateSettings({ defaultBrandId: null });
        this.db.run('DELETE FROM brands WHERE id=?', [id]);
      })
      .immediate();
    this.collect();
  }

  logo(id: string): Buffer {
    return this.read(this.brandRow(id).logo);
  }

  private captureView(row: CaptureRow) {
    const editor = JSON.parse(row.editor) as Edit;
    if (editor.brandId && !this.db.query('SELECT 1 FROM brands WHERE id=?').get(editor.brandId)) {
      editor.brandId = null;
    }
    return { ...row, editor, originalUrl: '/api/v1/captures/' + row.id + '/original' };
  }

  private captureRow(id: string) {
    const row = this.db.query<CaptureRow, [string]>('SELECT * FROM captures WHERE id=?').get(id);
    if (!row) throw new CaptureError('capture_missing', 404);
    return row;
  }

  captures() {
    return this.db
      .query<CaptureRow, []>('SELECT * FROM captures ORDER BY createdAt DESC,rowid DESC')
      .all()
      .map((row) => this.captureView(row));
  }

  capture(id: string) {
    return this.captureView(this.captureRow(id));
  }

  addCapture(
    details: Pick<CaptureRow, 'url' | 'title' | 'mode' | 'theme' | 'width' | 'height'>,
    original: Buffer
  ) {
    const id = randomUUID();
    this.db
      .transaction(() => {
        const { defaultBrandId: brandId, defaultEdit } = this.settings();
        const rules = brandId ? this.brand(brandId).overlay : defaultOverlay;
        const editor = {
          ...(defaultEdit ?? edit({})),
          brandId,
          overlay: defaultEdit && defaultEdit.brandId === brandId ? defaultEdit.overlay : rules,
        };
        this.write(id, original);
        this.db.run('INSERT INTO captures VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
          id,
          details.url,
          details.title,
          details.mode,
          details.theme,
          details.width,
          details.height,
          original.length,
          new Date().toISOString(),
          JSON.stringify(editor),
        ]);
        const rows = this.db
          .query<
            { id: string; bytes: number },
            []
          >('SELECT id,bytes FROM captures ORDER BY rowid DESC')
          .all();
        let bytes = 0;
        for (const [index, row] of rows.entries()) {
          bytes += row.bytes;
          if (index >= MAX_CAPTURES || bytes > MAX_CAPTURE_BYTES) {
            this.db.run('DELETE FROM captures WHERE id=?', [row.id]);
          }
        }
      })
      .immediate();
    this.collect();
    return this.capture(id);
  }

  original(id: string) {
    return this.read(this.captureRow(id).id);
  }

  saveEdit(id: string, editor: Edit) {
    const { changes } = this.db.run('UPDATE captures SET editor=? WHERE id=?', [
      JSON.stringify(editor),
      id,
    ]);
    if (!changes) throw new CaptureError('capture_missing', 404);
  }

  deleteCapture(id: string) {
    this.captureRow(id);
    this.db.run('DELETE FROM captures WHERE id=?', [id]);
    this.collect();
  }

  private read(id: string) {
    return readFileSync(join(this.assets, id + '.png'));
  }

  private write(id: string, data: Buffer) {
    const temporary = join(this.assets, id + '.tmp');
    writeFileSync(temporary, data, { flag: 'wx', mode: 0o600, flush: true });
    renameSync(temporary, join(this.assets, id + '.png'));
  }

  private collect() {
    this.db
      .transaction(() => {
        const owned = new Set(
          this.db
            .query<{ id: string }, []>(
              'SELECT id FROM captures UNION SELECT logo AS id FROM brands'
            )
            .all()
            .map((row) => row.id)
        );
        for (const file of readdirSync(this.assets)) {
          const id = file.slice(0, -4);
          if (!isId(id) || !/\.(png|tmp)$/.test(file)) continue;
          if (file.endsWith('.tmp') || !owned.has(id)) unlinkSync(join(this.assets, file));
        }
      })
      .immediate();
  }
}
