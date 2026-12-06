// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac-mcp — J-Tech Tools-as-a-Core (MCP Wire Adapter)
 *
 * Exposes thin MIT wire seam over @modelcontextprotocol/sdk.
 */

export { createMcpAdapter } from './adapter.ts';
export {
  createMcpStreamableHttpGateway,
  createMcpStreamableHttpHandler,
  mountMcpStreamableHttp,
} from './http.ts';
export {
  PROGRESSIVE_TOOLS,
  DEFAULT_MAX_MCP_HTTP_BODY_BYTES,
  DEFAULT_MCP_ALLOWED_HOSTS,
  toMcpTool,
  toToolAnnotations,
} from './tools.ts';
export {
  TAAC_CATALOG_RESOURCE_URI,
  TAAC_POLICIES_RESOURCE_URI,
  TAAC_TOOL_TEMPLATE_URI,
  registerMcpResources,
} from './resources.ts';
export { maybeElicitLaw4Confirmation } from './elicitation.ts';

export type {
  McpRecipient,
  McpContextOverrides,
  McpResolvedContext,
  McpElicitationChallenge,
  McpAdapterOptions,
  McpAdapter,
  McpStreamableHttpOptions,
  McpStreamableHttpGateway,
  McpStreamableHttpHandler,
  HonoMountableLike,
  TaacListToolsArgs,
  TaacInspectToolArgs,
  TaacDryRunArgs,
  TaacTransactionStepArgs,
  TaacExecuteArgs,
  TaacUndoArgs,
} from './types.ts';
