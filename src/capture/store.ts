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
import { defaultOverlay, edit, isId, type Edit, type Overlay, type RatioOverlays } from './schema';

const MAX_CAPTURES = 60;
const MAX_CAPTURE_BYTES = 256 * 1024 * 1024;
const MAX_BRANDS = 25;
const MAX_BACKGROUNDS = 24;
const MAX_BACKGROUND_STORAGE = 48 * 1024 * 1024;

export const initialSettings = {
  language: 'en' as 'en' | 'vi',
  appearance: 'system' as 'system' | Theme,
  theme: 'light' as Theme,
  captureMode: 'auto' as Mode,
  defaultBrandId: null as string | null,
  defaultEdit: null as Edit | null,
  defaultPresetId: null as string | null,
};

type Settings = typeof initialSettings;
type BrandRow = { id: string; name: string; logo: string; rules: string };
type PresetRow = { id: string; name: string; config: string; overlays: string };
type LogoRow = { id: string; name: string };
type BackgroundRow = { id: string; name: string; width: number; height: number; bytes: number };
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
  private backgroundAssets: string;

  constructor(directory: string) {
    const root = resolve(directory);
    this.assets = join(root, 'assets');
    this.backgroundAssets = join(root, 'backgrounds');
    mkdirSync(this.backgroundAssets, { recursive: true, mode: 0o700 });
    mkdirSync(this.assets, { recursive: true, mode: 0o700 });
    this.db = new Database(join(root, 'capture.sqlite'), { create: true, strict: true });
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=4000; PRAGMA foreign_keys=ON;');
    this.db
      .transaction(() => {
        const { user_version } = this.db
          .query<{ user_version: number }, []>('PRAGMA user_version')
          .get()!;
        if (user_version > 3) {
          throw new Error('This data directory requires a newer version of LonoUp Capture');
        }
        this.db.exec(
          'CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);' +
            'CREATE TABLE IF NOT EXISTS brands (id TEXT PRIMARY KEY, name TEXT NOT NULL, logo TEXT NOT NULL, rules TEXT NOT NULL);' +
            'CREATE TABLE IF NOT EXISTS captures (id TEXT PRIMARY KEY, url TEXT NOT NULL, title TEXT NOT NULL, mode TEXT NOT NULL, theme TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, bytes INTEGER NOT NULL, createdAt TEXT NOT NULL, editor TEXT NOT NULL);' +
            'CREATE INDEX IF NOT EXISTS capture_order ON captures(createdAt DESC);' +
            'CREATE TABLE IF NOT EXISTS presets (id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE, config TEXT NOT NULL, overlays TEXT NOT NULL);' +
            'CREATE TABLE IF NOT EXISTS brand_logos (id TEXT PRIMARY KEY, brand TEXT NOT NULL REFERENCES brands(id) ON DELETE CASCADE, name TEXT NOT NULL);' +
            'CREATE INDEX IF NOT EXISTS brand_logo_owner ON brand_logos(brand);' +
            'CREATE TABLE IF NOT EXISTS backgrounds (id TEXT PRIMARY KEY, name TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, bytes INTEGER NOT NULL);' +
            'PRAGMA user_version=3;'
        );
      })
      .immediate();
    this.collect();
    this.db
      .transaction(() => {
        const ids = new Set(this.backgrounds().map(({ id }) => id));
        for (const file of readdirSync(this.backgroundAssets)) {
          const match = /^([0-9a-f-]+)[.](tmp|webp)$/.exec(file);
          if (match && isId(match[1]!) && (match[2] === 'tmp' || !ids.has(match[1]!))) {
            unlinkSync(join(this.backgroundAssets, file));
          }
        }
      })
      .immediate();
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
        if (settings.defaultPresetId) this.preset(settings.defaultPresetId);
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
      logos: this.db
        .query<LogoRow, [string]>('SELECT id,name FROM brand_logos WHERE brand=? ORDER BY rowid')
        .all(row.id),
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

  logoAsset(brandId: string, logoId?: string) {
    if (!logoId) return this.brandRow(brandId).logo;
    if (!this.db.query('SELECT 1 FROM brand_logos WHERE brand=? AND id=?').get(brandId, logoId)) {
      throw new CaptureError('logo_missing', 404);
    }
    return logoId;
  }

  logo(id: string, logoId?: string): Buffer {
    return this.read(this.logoAsset(id, logoId));
  }

  addLogo(brandId: string, name: string, bytes: Buffer) {
    this.db
      .transaction(() => {
        const brand = this.brand(brandId);
        if (brand.logos.length >= 4) throw new CaptureError('logo_limit', 422);
        const id = randomUUID();
        this.write(id, bytes);
        this.db.run('INSERT INTO brand_logos VALUES (?, ?, ?)', [id, brandId, name]);
      })
      .immediate();
    return this.brand(brandId);
  }

  deleteLogo(brandId: string, logoId: string) {
    this.logoAsset(brandId, logoId);
    this.db.run('DELETE FROM brand_logos WHERE brand=? AND id=?', [brandId, logoId]);
    this.collect();
  }

  backgrounds() {
    return this.db.query<BackgroundRow, []>('SELECT * FROM backgrounds ORDER BY rowid DESC').all();
  }

  background(id: string) {
    if (!isId(id)) throw new CaptureError('background_missing', 404);
    const asset = this.db
      .query<BackgroundRow, [string]>('SELECT * FROM backgrounds WHERE id=?')
      .get(id);
    if (!asset) throw new CaptureError('background_missing', 404);
    return asset;
  }

  backgroundImage(id: string) {
    this.background(id);
    return readFileSync(join(this.backgroundAssets, id + '.webp'));
  }

  addBackground(name: string, input: { bytes: Buffer; width: number; height: number }) {
    const id = randomUUID();
    this.db
      .transaction(() => {
        const limits = this.db
          .query<
            { count: number; total: number },
            []
          >('SELECT COUNT(*) AS count, COALESCE(SUM(bytes),0) AS total FROM backgrounds')
          .get()!;
        if (
          limits.count >= MAX_BACKGROUNDS ||
          limits.total + input.bytes.length > MAX_BACKGROUND_STORAGE
        ) {
          throw new CaptureError('background_limit', 422);
        }
        const temporary = join(this.backgroundAssets, id + '.tmp');
        writeFileSync(temporary, input.bytes, { flag: 'wx', mode: 0o600, flush: true });
        renameSync(temporary, join(this.backgroundAssets, id + '.webp'));
        this.db.run('INSERT INTO backgrounds VALUES (?, ?, ?, ?, ?)', [
          id,
          name,
          input.width,
          input.height,
          input.bytes.length,
        ]);
      })
      .immediate();
    return this.background(id);
  }

  deleteBackground(id: string) {
    this.db
      .transaction(() => {
        this.background(id);
        const inUse = this.db
          .query(
            "SELECT 1 FROM (SELECT editor AS config FROM captures UNION ALL SELECT config FROM presets UNION ALL SELECT json_extract(data,'$.defaultEdit') AS config FROM settings) WHERE json_extract(config,'$.background.imageAssetId')=? LIMIT 1"
          )
          .get(id);
        if (inUse) throw new CaptureError('background_in_use', 409);
        this.db.run('DELETE FROM backgrounds WHERE id=?', [id]);
      })
      .immediate();
    unlinkSync(join(this.backgroundAssets, id + '.webp'));
  }

  availableEdit(editor: Edit): Edit {
    const asset = editor.background?.imageAssetId;
    if (
      editor.background &&
      asset &&
      !this.db.query('SELECT 1 FROM backgrounds WHERE id=?').get(asset)
    ) {
      editor = {
        ...editor,
        background: {
          ...editor.background,
          imageAssetId: null,
          type: editor.background.type === 'image' ? 'solid' : editor.background.type,
        },
      };
    }
    if (!editor.brandId || !this.db.query('SELECT 1 FROM brands WHERE id=?').get(editor.brandId)) {
      return { ...editor, brandId: null, logoId: undefined };
    }
    if (
      editor.logoId &&
      !this.db
        .query('SELECT 1 FROM brand_logos WHERE brand=? AND id=?')
        .get(editor.brandId, editor.logoId)
    ) {
      return { ...editor, logoId: undefined };
    }
    return editor;
  }

  private presetView(row: PresetRow) {
    return {
      id: row.id,
      name: row.name,
      edit: this.availableEdit(JSON.parse(row.config) as Edit),
      overlays: JSON.parse(row.overlays) as RatioOverlays,
    };
  }

  preset(id: string) {
    const row = this.db.query<PresetRow, [string]>('SELECT * FROM presets WHERE id=?').get(id);
    if (!row) throw new CaptureError('preset_missing', 404);
    return this.presetView(row);
  }

  presets() {
    return this.db
      .query<PresetRow, []>('SELECT * FROM presets ORDER BY name,id')
      .all()
      .map((row) => this.presetView(row));
  }

  savePreset(id: string | undefined, name: string, config: Edit, rules: RatioOverlays) {
    const key = id ?? randomUUID();
    this.db
      .transaction(() => {
        if (id) this.preset(id);
        else if (this.db.query<PresetRow, []>('SELECT id FROM presets LIMIT 1 OFFSET 39').get()) {
          throw new CaptureError('preset_limit', 422);
        }
        if (this.db.query('SELECT 1 FROM presets WHERE name=? AND id<>?').get(name, key)) {
          throw new CaptureError('preset_name_taken', 409);
        }
        this.db.run('INSERT OR REPLACE INTO presets VALUES (?, ?, ?, ?)', [
          key,
          name,
          JSON.stringify(config),
          JSON.stringify(rules),
        ]);
      })
      .immediate();
    return this.preset(key);
  }

  deletePreset(id: string) {
    this.db
      .transaction(() => {
        this.preset(id);
        if (this.settings().defaultPresetId === id) this.updateSettings({ defaultPresetId: null });
        this.db.run('DELETE FROM presets WHERE id=?', [id]);
      })
      .immediate();
  }

  initialEdit(
    brandChoice?: string | null,
    presetChoice?: string | null,
    ratioChoice?: Edit['ratio']
  ) {
    const { defaultBrandId, defaultEdit, defaultPresetId } = this.settings();
    const presetId = presetChoice === undefined ? defaultPresetId : presetChoice;
    const preset = presetId ? this.preset(presetId) : null;
    const base = preset?.edit ?? defaultEdit ?? edit({});
    const brandId =
      brandChoice === undefined ? (preset?.edit.brandId ?? defaultBrandId) : brandChoice;
    const rules = brandId ? this.brand(brandId).overlay : defaultOverlay;
    const sameBrand = base.brandId === brandId;
    const ratio = ratioChoice ?? base.ratio;
    return this.availableEdit({
      ...base,
      brandId,
      ratio,
      logoId: sameBrand ? base.logoId : undefined,
      overlay: sameBrand ? (preset?.overlays[ratio] ?? base.overlay) : rules,
    });
  }

  private captureView(row: CaptureRow) {
    const editor = this.availableEdit(JSON.parse(row.editor) as Edit);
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
    original: Buffer,
    config?: Edit
  ) {
    const id = randomUUID();
    this.db
      .transaction(() => {
        const editor = this.availableEdit(config ?? this.initialEdit());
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
              'SELECT id FROM captures UNION SELECT logo AS id FROM brands UNION SELECT id FROM brand_logos'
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
