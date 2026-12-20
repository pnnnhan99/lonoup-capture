import { previewHtml } from '../src/agent/remote-widget';
import { resolve } from 'node:path';
import { mkdir, readdir, copyFile, writeFile, readFile } from 'node:fs/promises';
const out = 'build/worker-ui';
const files = ['capture.css', 'favicon-capture.png', 'lonoup-capture-light.png'];
await mkdir(out, { recursive: true });
// Keep the watched directory in place on Windows. Never deploy stale or unrelated files.
const allowed = new Set([...files, 'capture.js', 'index.html', '_headers']);
for (const entry of await readdir(out, { withFileTypes: true })) {
  if (!entry.isFile() || !allowed.has(entry.name)) {
    throw new Error('Unexpected Worker asset: ' + entry.name);
  }
}
const result = await Bun.build({
  entrypoints: ['public/capture.ts'],
  target: 'browser',
  minify: true,
  plugins: [
    {
      name: 'cloud-runtime',
      setup(builder) {
        builder.onResolve({ filter: /^\.\/runtime$/ }, () => ({
          path: resolve('public/cloud/runtime.ts'),
        }));
      },
    },
  ],
});
if (!result.success || result.outputs.length !== 1) throw new AggregateError(result.logs);
await writeFile(out + '/capture.js', await result.outputs[0]!.text());
for (const file of files) {
  await copyFile('public/' + file, out + '/' + file);
}
await writeFile(
  out + '/index.html',
  (await readFile('public/demo.html', 'utf8'))
    .replace('./capture.ts', './capture.js')
    .replace(
      '<form class="card settings-form"',
      '<p data-t="cloud_storage"></p><form class="card settings-form"'
    )
);
await writeFile(
  out + '/_headers',
  "/*\n  Cache-Control: no-cache\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n  Content-Security-Policy: default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'\n"
);

// Bundled as a Worker text module, outside the public asset directory.
await writeFile('build/mcp-preview.txt', await previewHtml());

const composer = await Bun.build({
  entrypoints: ['public/cloud/mcp-compose.ts'],
  target: 'browser',
  format: 'iife',
  minify: true,
});
if (!composer.success) throw new AggregateError(composer.logs);
await writeFile('build/mcp-compose.txt', await composer.outputs[0]!.text());
