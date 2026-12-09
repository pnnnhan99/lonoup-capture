import { lstat, mkdir, realpath, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { CaptureError, modes, themes } from '../capture/input';
import { composerInput } from '../capture/composer-schema';
import { formats, positions, ratios } from '../capture/schema';

const port = Number(process.env.CAPTURE_MCP_PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('CAPTURE_MCP_PORT must be a valid loopback port.');
}
const base = 'http://127.0.0.1:' + port + '/api/v1/';
const root = resolve(import.meta.dir, '../..');
const server = new McpServer(
  { name: 'lonoup-capture', version: '1.1.0' },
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
    throw new CaptureError('api_unavailable', 503);
  }
  if (!response.ok) {
    const details = (await response.json().catch(() => null)) as { error?: unknown } | null;
    const code =
      typeof details?.error === 'string' && /^[a-z_]+$/.test(details.error)
        ? details.error
        : 'http_' + response.status;
    throw new CaptureError(code, response.status);
  }
  return response;
}

async function json(path: string, body?: object) {
  return (await request(path, body)).json();
}

const messages: Record<string, string> = {
  api_unavailable: 'Start the local Capture app and verify CAPTURE_MCP_PORT.',
  readme_missing: 'Choose mode "overview" to capture the repository page.',
  repository_unavailable: 'Check the repository URL and confirm it is public.',
  capture_busy: 'Wait for the current capture or batch to finish.',
  invalid_response: 'The local app returned an unexpected export response.',
  unsafe_export_path: 'Ensure out/capture is a regular directory in the workspace.',
  export_write_failed: 'Check that the workspace export directory is writable.',
};

async function result(run: () => Promise<Record<string, unknown>>) {
  try {
    const data = await run();
    return {
      structuredContent: data,
      content: [{ type: 'text' as const, text: JSON.stringify(data) }],
    };
  } catch (problem) {
    const { code, status } =
      problem instanceof CaptureError ? problem : new CaptureError('internal_error', 500);
    const error = { code, status, message: Object.hasOwn(messages, code) ? messages[code] : code };
    return {
      isError: true,
      structuredContent: { error },
      content: [{ type: 'text' as const, text: JSON.stringify({ error }) }],
    };
  }
}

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

const id = z
  .string()
  .uuid()
  .regex(/^[a-f0-9-]+$/);
const selection = {
  brandId: id.nullable().optional(),
  presetId: id.nullable().optional(),
};
const unit = z.number().min(0).max(1).optional();
const readOnly = { readOnlyHint: true, openWorldHint: false };

server.registerTool(
  'capture_image',
  {
    description:
      'Capture a public URL into local History. Auto mode detects GitHub READMEs. A saved brand and preset can be applied to the capture.',
    inputSchema: z
      .object({
        url: z.string().url().max(2048),
        mode: z.enum(modes).optional(),
        theme: z.enum(themes).optional(),
        ...selection,
        readme: z
          .object({
            height: z.number().int().min(64).max(10000).optional(),
            top: z.number().int().min(-512).max(512).optional(),
            bottom: z.number().int().min(-512).max(512).optional(),
            section: z.boolean().optional(),
            header: z.boolean().optional(),
          })
          .strict()
          .optional(),
      })
      .strict(),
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
        overlay: z
          .object({
            position: z.enum(positions).optional(),
            size: z.number().min(0.05).max(0.6).optional(),
            opacity: unit,
            padding: z.number().min(0).max(0.2).optional(),
            x: unit,
            y: unit,
          })
          .strict()
          .optional(),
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
      const response = await request('captures/' + captureId + '/export', {
        fromSaved: true,
        ...overrides,
      });
      const contentType = response.headers.get('content-type');
      const format = formats.find((item) => contentType === 'image/' + item);
      const name = response.headers
        .get('content-disposition')
        ?.match(/^attachment; filename="([a-z0-9._-]+)"$/)?.[1];
      const extension = format === 'jpeg' ? 'jpg' : format;
      if (!format || !name || name.length > 150 || !name.endsWith('.' + extension)) {
        throw new CaptureError('invalid_response', 502);
      }
      const file = resolve(
        directory,
        name.slice(0, -(extension!.length + 1)) + '-' + randomUUID().slice(0, 8) + '.' + extension
      );
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!bytes.length || bytes.length > 70 * 1024 * 1024) {
        throw new CaptureError('invalid_response', 502);
      }
      try {
        await writeFile(file, bytes, { flag: 'wx', mode: 0o600 });
      } catch {
        throw new CaptureError('export_write_failed', 500);
      }
      return { captureId, path: file, format, bytes: bytes.byteLength };
    })
);

await server.connect(new StdioServerTransport());
