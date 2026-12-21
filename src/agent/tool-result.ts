import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { CaptureError } from '../capture/input';

const messages: Record<string, string> = {
  authentication_required: 'Connect an approved OAuth account to capture images.',
  insufficient_scope: 'Authorize the requested scopes and try again.',
  logo_not_configured: 'The owner must configure the Dev Lang Thang logo before capturing.',
  logo_required: 'Choose a logo when setting overlay options.',
  preset_size_conflict: 'Use the preset dimensions or omit the preset for a custom size.',
  image_too_large:
    'The export exceeds the transfer limit. Try a smaller README height or a compressed format.',
  download_capacity:
    'Too many recent images are available for download. Retry after the links expire.',
  rate_limited: 'The capture quota has been reached. Retry in one minute.',
  api_unavailable: 'Start the local Capture app and verify CAPTURE_MCP_PORT.',
  readme_missing: 'Choose mode "overview" to capture the repository page.',
  repository_unavailable: 'Check the repository URL and confirm it is public.',
  capture_busy: 'Wait for the current capture or batch to finish.',
  invalid_response: 'The local app returned an unexpected export response.',
  unsafe_export_path: 'Ensure out/capture is a regular directory in the workspace.',
  export_write_failed: 'Check that the workspace export directory is writable.',
};

export function success(
  data: Record<string, unknown>,
  content: CallToolResult['content'] = [],
  meta?: Record<string, unknown>
): CallToolResult {
  return {
    structuredContent: data,
    content: [{ type: 'text', text: JSON.stringify(data) }, ...content],
    ...(meta && { _meta: meta }),
  };
}

export function failure(problem: unknown, challenge?: string): CallToolResult {
  const { code, status } =
    problem instanceof CaptureError ? problem : new CaptureError('internal_error', 500);
  const error = { code, status, message: Object.hasOwn(messages, code) ? messages[code] : code };
  return {
    ...success({ error }),
    isError: true,
    ...(challenge && { _meta: { 'mcp/www_authenticate': [challenge] } }),
  };
}

export async function result(run: () => Promise<Record<string, unknown>>) {
  try {
    return success(await run());
  } catch (problem) {
    return failure(problem);
  }
}
