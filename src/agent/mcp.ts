import { lstat, mkdir, realpath, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { CaptureError } from '../capture/input';
import { composerInput } from '../capture/composer-schema';
import { formats, ratios } from '../capture/schema';
import { exportImage, json } from './capture-client';
import { result } from './tool-result';
import { captureSchema, id, overlaySchema, selection, unit } from './tool-schema';

const root = resolve(import.meta.dir, '../..');
const server = new McpServer(
  { name: 'lonoup-capture', version: '1.1.0' },
  {
    instructions:
      'Capture stores an original in History. Export writes an image to the local workspace.',
  }
);

async function exportDirectory() {
  let parent = await realpath(root);
  for (const part of ['out', 'capture']) {
    const directory = resolve(parent, part);
    await mkdir(directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
    const entry = await lstat(directory);
    const actual = await realpath(directory);
    const samePath =
      process.platform === 'win32'
        ? actual.toLowerCase() === directory.toLowerCase()
        : actual === directory;
    if (!entry.isDirectory() || entry.isSymbolicLink() || !samePath) {
      throw new CaptureError('unsafe_export_path', 403);
    }
    parent = actual;
  }
  return parent;
}

const readOnly = { readOnlyHint: true, openWorldHint: false };

server.registerTool(
  'capture_image',
  {
    description:
      'Capture a public URL into local History. Auto mode detects GitHub READMEs. A saved brand and preset can be applied to the capture.',
    inputSchema: captureSchema,
  },
  (input) => result(async () => ({ capture: await json('captures', input) }))
);

server.registerTool(
  'list_captures',
  {
    description: 'List recent captures and their edit settings.',
    inputSchema: z.object({ limit: z.number().int().min(1).max(60).optional() }).strict(),
    annotations: readOnly,
  },
  ({ limit = 20 }) =>
    result(async () => ({ captures: ((await json('captures')) as unknown[]).slice(0, limit) }))
);

server.registerTool(
  'list_brands',
  {
    description: 'List saved brands, primary logos and additional logo IDs.',
    inputSchema: z.object({}).strict(),
    annotations: readOnly,
  },
  () => result(async () => ({ brands: await json('brands') }))
);

server.registerTool(
  'list_presets',
  {
    description: 'List saved image presets and their IDs, including ratio-specific watermarks.',
    inputSchema: z.object({}).strict(),
    annotations: readOnly,
  },
  () => result(async () => ({ presets: await json('presets') }))
);

server.registerTool(
  'get_capture_settings',
  {
    description: 'Read default capture mode, theme, brand, preset and editor settings.',
    inputSchema: z.object({}).strict(),
    annotations: readOnly,
  },
  () => result(async () => ({ settings: await json('settings') }))
);

server.registerTool(
  'export_capture',
  {
    description:
      'Export a saved capture to out/capture. Optional settings override its saved edit or a selected preset. The final edit is saved in History.',
    inputSchema: z
      .object({
        captureId: id,
        ...composerInput,
        format: z.enum(formats).optional(),
        ratio: z.enum(ratios).optional(),
        ...selection,
        logoId: id.nullable().optional(),
        zoom: z.number().min(1).max(4).optional(),
        x: unit.describe('Normalized horizontal crop position.'),
        y: unit.describe('Normalized vertical crop position.'),
        overlay: overlaySchema,
      })
      .strict(),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  ({ captureId, ...overrides }) =>
    result(async () => {
      let directory: string;
      try {
        directory = await exportDirectory();
      } catch (error) {
        if (error instanceof CaptureError) throw error;
        throw new CaptureError('export_write_failed', 500);
      }
      const { bytes, format, name, extension } = await exportImage(captureId, overrides);
      const file = resolve(
        directory,
        name.slice(0, -(extension.length + 1)) + '-' + randomUUID().slice(0, 8) + '.' + extension
      );
      try {
        await writeFile(file, bytes, { flag: 'wx', mode: 0o600 });
      } catch {
        throw new CaptureError('export_write_failed', 500);
      }
      return { captureId, path: file, format, bytes: bytes.byteLength };
    })
);

await server.connect(new StdioServerTransport());
