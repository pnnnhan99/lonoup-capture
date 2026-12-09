import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerAppResource, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';

export const widgetUri = 'ui://lonoup-capture/preview.html';

export async function previewHtml() {
  const build = await Bun.build({
    entrypoints: [import.meta.dir + '/remote-preview.ts'],
    target: 'browser',
    minify: true,
  });
  const js = await build.outputs[0]?.text();
  if (!build.success || !js || js.length > 512 * 1024) {
    throw new Error('Could not build the MCP preview.');
  }
  return [
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
    '<style>',
    ':root{color-scheme:light dark;font:14px/1.45 system-ui,sans-serif;color:light-dark(#202521,#f4f4f5)}',
    'body{margin:0}.preview{background:light-dark(#fff,#262626);border:1px solid light-dark(#d7ddd9,#525252);border-radius:12px;padding:12px}',
    'img{display:block;width:100%;max-height:64vh;object-fit:contain;background:light-dark(#f4f4f5,#121212);border-radius:8px}',
    'footer{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-top:10px}',
    'p{margin:0;overflow-wrap:anywhere}#dimensions{font-weight:600}#source{font-size:12px}',
    'a{background:#007e42;color:#fff;text-decoration:none;padding:8px 12px;border-radius:7px;font-weight:600}',
    'a:focus-visible{outline:2px solid #02ac3e;outline-offset:2px}#status:empty{display:none}',
    '</style><p id="status" role="status"></p>',
    '<section class="preview" id="preview" aria-label="Capture preview" hidden>',
    '<img id="image" alt="Screenshot of the captured page" referrerpolicy="no-referrer">',
    '<footer><div><p id="dimensions"></p><p id="source"></p></div>',
    '<a id="download" target="_blank" rel="noopener noreferrer">Download</a></footer></section>',
    '<script type="module">',
    js.replaceAll(/<[/]script/gi, (match) => '<' + String.fromCharCode(92) + match.slice(1)),
    '</script></html>',
  ].join('');
}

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
