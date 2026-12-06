/**
 * J-TaaC Phase 6 CPU Benchmark Suite — Isolated Linker Dependency Barrel
 *
 * Resolves the 5 compiled workspace packages (@j-tech-sa/taac, @j-tech-sa/taac-http,
 * @j-tech-sa/taac-mcp, @j-tech-sa/taac-ui, @j-tech-sa/taac-j-agent), the ZATCA reference
 * slice, and pinned MIT dependencies (Zod v4, Hono) without adding a 6th package
 * or modifying pnpm-workspace.yaml (preserving COV-03 & GATE-6.12).
 */

export { z } from 'zod';

export * from '../../packages/core/dist/node/index.js';
export * as taacJAgent from '../../packages/adapter-j-agent/dist/index.js';
export {
  ResidentServer,
  createResidentServer,
  resolveTaacAppSocketPath,
  resolveJAgentResidentSocketPath,
  ResidentClient,
  createResidentClient,
  normalizeResidentResponse,
  normalizeResidentMessage,
  NonceReplayCache,
  createSignedSessionEnvelopeSync,
  createJAgentSessionEnvelopeSync,
  createJAgentSessionEnvelope,
  isJAgentSessionEnvelope,
  verifySessionEnvelope,
  getZoneACatalog,
  resolveDeferredTool,
  wrapUntrustedResult,
  exportGoldenTestFixtures,
  isTrajectoryEligible,
  bindDomainPortToUds,
  ejectResidentBridge,
  DEFAULT_MAX_MESSAGE_BYTES,
  type ResidentIpcMessage,
  type JAgentResidentIpcMessage,
  type CompatibleResidentIpcMessage,
  type ResidentIpcResponse,
  type SignedSessionEnvelope,
  type SessionEnvelopePayload,
  type JAgentSessionEnvelopePayload,
  type JAgentSignedSessionEnvelope,
  type CompatibleSessionEnvelope,
  type ResidentServerOptions,
  type ResidentClientOptions,
  type GoldenTestFixtureDescriptor,
  type EjectOptions,
  type EjectResult,
  type TrajectoryEligibilityResult,
} from '../../packages/adapter-j-agent/dist/index.js';

export {
  createHttpAdapter,
  generateOpenApiSpec,
  createTaacClient,
  type HttpAdapterOptions,
} from '../../packages/adapter-http/dist/index.js';

export {
  createMcpAdapter,
  toMcpTool,
} from '../../packages/adapter-mcp/dist/index.js';

export * as taacUi from '../../packages/adapter-ui/dist/index.js';
export {
  ToolFormController,
  createToolFormController,
  maskPii,
} from '../../packages/adapter-ui/dist/index.js';

export { Hono } from 'hono';
export {
  OpenAPIHono,
  createRoute,
} from '@hono/zod-openapi';
export { Server as McpRawServer } from '@modelcontextprotocol/sdk/server/index.js';
export { Client as McpRawClient } from '@modelcontextprotocol/sdk/client/index.js';
export { InMemoryTransport as McpInMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
export {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

export * as zatcaSlice from '../../examples/zatca-invoice-slice/dist/src/index.js';
