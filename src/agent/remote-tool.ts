import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { z } from 'zod';
import { CaptureError, targetUrl } from '../capture/input';
import { formats, ratios } from '../capture/schema';
import { exportImage, json } from './capture-client';
import { brandScope, captureScope, imageScope, type Principal } from './remote-auth';
import { exportLimit, inlineImage, type ImageLinks } from './remote-images';
import { widgetUri } from './remote-widget';
import { failure, success } from './tool-result';
import { captureSchema, overlaySchema } from './tool-schema';

const name = 'capture_and_send_image';
const description =
  'Capture a public webpage or GitHub README and return the actual image. Show the result to the user. For a full-resolution download, use the preview widget or the returned image resource.';
const inputSchema = captureSchema.extend({
  format: z.enum(formats).optional(),
  ratio: z.enum(ratios).optional(),
  overlay: overlaySchema,
});
const inputDescriptor = zodToJsonSchema(inputSchema, { $refStrategy: 'none' });
if (!('type' in inputDescriptor) || inputDescriptor.type !== 'object') {
  throw new Error('Expected an MCP object schema.');
}
const requiredScopes = [captureScope, imageScope];
const securitySchemes = [{ type: 'oauth2', scopes: requiredScopes }];
const annotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
};
const meta = {
  securitySchemes,
  ui: { resourceUri: widgetUri },
  'openai/outputTemplate': widgetUri,
  'openai/toolInvocation/invoking': 'Capturing the image…',
  'openai/toolInvocation/invoked': 'Capture finished',
};

export function registerRemoteTool(
  server: McpServer,
  principal: Principal | undefined,
  images: ImageLinks,
  acquire: (subject: string) => () => void,
  challenge: (scopes: string[], error?: string) => string
) {
  server.registerTool(
    name,
    { description, inputSchema, annotations, _meta: meta },
    async (input) => {
      const needsBrand = !!(input.brandId || input.presetId);
      const scopes = needsBrand ? [...requiredScopes, brandScope] : requiredScopes;
      if (!principal || !scopes.every((scope) => principal.scopes.has(scope))) {
        const status = principal ? 403 : 401;
        return failure(
          new CaptureError(principal ? 'insufficient_scope' : 'authentication_required', status),
          challenge(scopes, principal ? 'insufficient_scope' : undefined)
        );
      }
      try {
        const { url, format, ratio, overlay, mode, theme, readme } = input;
        const source = targetUrl(url);
        const release = acquire(principal.subject);
        try {
          const canUseBrand = principal.scopes.has(brandScope);
          const brandId = canUseBrand ? input.brandId : null;
          let presetId = canUseBrand ? input.presetId : null;
          if (presetId === undefined && ratio) {
            const defaults = (await json('settings')) as { defaultPresetId: string | null };
            presetId = defaults.defaultPresetId;
          }
          const capture = (await json('captures', {
            url: source.href,
            mode: mode ?? 'auto',
            theme: theme ?? 'light',
            readme,
            ...(canUseBrand ? { brandId, presetId } : { edit: {} }),
          })) as { id: string; url: string };
          const output = await exportImage(
            capture.id,
            {
              format,
              ratio,
              overlay,
              ...(presetId && ratio ? { presetId, brandId } : {}),
            },
            exportLimit
          );
          const { preview, width, height, reduced } = await inlineImage(output);
          const links = images.add(output);
          const content: CallToolResult['content'] = preview ? [preview] : [];
          if (reduced) {
            content.push({
              type: 'resource_link',
              uri: links.downloadUrl,
              name: output.name,
              mimeType: output.mimeType,
              description: 'Full-resolution export. This private link expires after five minutes.',
            });
          }
          const { expiresAt, ...widgetLinks } = links;
          return success(
            {
              captureId: capture.id,
              sourceUrl: capture.url,
              width,
              height,
              format: output.format,
              mimeType: output.mimeType,
              bytes: output.bytes.length,
              previewReduced: reduced,
              expiresAt,
            },
            content,
            widgetLinks
          );
        } finally {
          release();
        }
      } catch (problem) {
        return failure(problem);
      }
    }
  );
  // Mirror securitySchemes for hosts that consume the top-level descriptor.
  server.server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: [
      {
        name,
        description,
        inputSchema: inputDescriptor,
        annotations,
        securitySchemes,
        _meta: meta,
      },
    ],
  }));
}
