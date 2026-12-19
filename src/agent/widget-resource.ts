import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerAppResource, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';

export const widgetUri = 'ui://lonoup-capture/preview.html';

export function registerPreview(server: McpServer, html: string, origin: string) {
  registerAppResource(
    server,
    'Capture preview',
    widgetUri,
    { mimeType: RESOURCE_MIME_TYPE },
    (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: RESOURCE_MIME_TYPE,
          text: html,
          _meta: {
            ui: { csp: { resourceDomains: [origin] } },
            'openai/widgetCSP': { resource_domains: [origin], redirect_domains: [origin] },
          },
        },
      ],
    })
  );
}
