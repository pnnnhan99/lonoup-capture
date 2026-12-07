import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { modes, themes } from '../capture/input';
import { formats, positions, ratios } from '../capture/schema';
import type { CaptureStore } from '../capture/store';

type Capture = ReturnType<CaptureStore['capture']>;
type Brand = ReturnType<CaptureStore['brand']>;
type Settings = ReturnType<CaptureStore['settings']>;

const port = Number(process.env.CAPTURE_MCP_PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('CAPTURE_MCP_PORT must be a valid loopback port.');
}
const base = 'http://127.0.0.1:' + port + '/api/v1/';
const directory = resolve(import.meta.dir, '../../out/capture');
const server = new McpServer(
  { name: 'lonoup-capture', version: '1.0.0' },
  {
    instructions:
      'Capture stores an original in History. Export writes an image to the local workspace.',
  }
);

async function request(path: string, body?: object) {
  let response: Response;
  try {
    response = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(80000),
    });
  } catch {
    throw new Error(
      'The local LonoUp Capture API did not respond. Check that it is running on port ' + port + '.'
    );
  }
  if (!response.ok) {
    const details = (await response.json().catch(() => null)) as { error?: unknown } | null;
    const code =
      typeof details?.error === 'string' && /^[a-z_]+$/.test(details.error)
        ? details.error
        : 'http_' + response.status;
    const fallback =
      code === 'readme_missing' ? ' Choose mode "overview" to capture the repository page.' : '';
    throw new Error(code + fallback);
  }
  return response;
}

async function json<T>(path: string, body?: object) {
  return (await (await request(path, body)).json()) as T;
}

async function result(run: () => Promise<Record<string, unknown>>) {
  try {
    const data = await run();
    return {
      structuredContent: data,
      content: [{ type: 'text' as const, text: JSON.stringify(data) }],
    };
  } catch (error) {
    return {
      isError: true,
      content: [
        { type: 'text' as const, text: error instanceof Error ? error.message : 'Capture failed.' },
      ],
    };
  }
}

server.registerTool(
  'capture_image',
  {
    description:
      'Capture a public URL into local History. Auto mode detects GitHub READMEs. Returns a capture ID for export.',
    inputSchema: {
      url: z.string().url().max(2048),
      mode: z.enum(modes).optional(),
      theme: z.enum(themes).optional(),
    },
  },
  (input) => result(async () => ({ capture: await json<Capture>('captures', input) }))
);

server.registerTool(
  'list_captures',
  {
    description:
      'List the most recent captures, including capture IDs, URLs and saved edit settings.',
    inputSchema: { limit: z.number().int().min(1).max(60).optional() },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  ({ limit = 20 }) =>
    result(async () => ({
      captures: (await json<Capture[]>('captures')).slice(0, limit),
    }))
);

server.registerTool(
  'list_brands',
  {
    description: 'List locally saved brands and their IDs for applying them on export.',
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  () => result(async () => ({ brands: await json<Brand[]>('brands') }))
);

server.registerTool(
  'get_capture_settings',
  {
    description: 'Read default capture mode, theme, brand and editor settings.',
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  () => result(async () => ({ settings: await json<Settings>('settings') }))
);

server.registerTool(
  'export_capture',
  {
    description:
      'Export a saved capture to out/capture without overwriting files. Optional changes override its saved edit. The resulting edit is saved in History.',
    inputSchema: {
      captureId: z.string().uuid(),
      format: z.enum(formats).optional(),
      ratio: z.enum(ratios).optional(),
      brandId: z.string().uuid().nullable().optional(),
      zoom: z.number().min(1).max(4).optional(),
      x: z
        .number()
        .min(0)
        .max(1)
        .optional()
        .describe('Normalized horizontal crop position, from left to right.'),
      y: z
        .number()
        .min(0)
        .max(1)
        .optional()
        .describe('Normalized vertical crop position, from top to bottom.'),
      overlay: z
        .object({
          position: z.enum(positions).optional(),
          size: z.number().min(0.05).max(0.6).optional(),
          opacity: z.number().min(0).max(1).optional(),
          padding: z.number().min(0).max(0.2).optional(),
        })
        .strict()
        .optional(),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  ({ captureId, overlay, ...overrides }) =>
    result(async () => {
      const path = 'captures/' + captureId;
      const { editor } = await json<Capture>(path);
      const edit = { ...editor, ...overrides };
      let defaultOverlay = editor.overlay;
      if (edit.brandId && edit.brandId !== editor.brandId) {
        const brand = (await json<Brand[]>('brands')).find((item) => item.id === edit.brandId);
        if (!brand) throw new Error('brand_missing');
        defaultOverlay = brand.overlay;
      }
      const response = await request(path + '/export', {
        ...edit,
        overlay: { ...defaultOverlay, ...overlay },
      });
      if (response.headers.get('content-type') !== 'image/' + edit.format) {
        throw new Error('Unexpected image format from the local Capture API.');
      }
      const extension = edit.format === 'jpeg' ? 'jpg' : edit.format;
      const file = resolve(directory, captureId + '-' + randomUUID().slice(0, 8) + '.' + extension);
      const bytes = new Uint8Array(await response.arrayBuffer());
      await mkdir(directory, { recursive: true });
      await writeFile(file, bytes, { flag: 'wx' });
      return { captureId, path: file, format: edit.format, bytes: bytes.byteLength };
    })
);

await server.connect(new StdioServerTransport());
