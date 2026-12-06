/**
 * J-Tech Tools-as-a-Core (J-TaaC) — ZATCA Invoice Slice
 * Model Context Protocol (MCP) Wire Surface
 *
 * Mounts @j-tech-sa/taac-mcp to expose all 5 ZATCA domain tools over MCP:
 * - Progressive Disclosure meta-tools (taac_list_tools, taac_inspect_tool, taac_dry_run, taac_execute, taac_undo)
 * - Direct domain tool projection (Claude Desktop, Cursor, and enterprise gateways)
 * - Saudi PDPL Article 29 outbound PII tokenization (0.0 B raw PII in CallToolResult)
 */

import crypto from 'node:crypto';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  type Runtime,
  type UndoLedger,
  InMemoryUndoLedger,
  PiiSessionVault,
} from '@j-tech-sa/taac';
import {
  createMcpAdapter,
  type McpAdapter,
  type McpAdapterOptions,
} from '@j-tech-sa/taac-mcp';
import type { SlicePorts } from '../ports/interfaces.ts';
import { createZatcaRuntime } from '../registry.ts';

/**
 * Configuration options for the ZATCA MCP server adapter.
 */
export interface ZatcaMcpServerOptions extends McpAdapterOptions {
  /** Tool exposure mode. Defaults to 'both' (progressive meta-tools + direct domain tools) */
  mode?: 'progressive' | 'direct' | 'both';
  /** MCP server name advertised to clients. Defaults to 'zatca-invoice-mcp' */
  serverName?: string;
  /** MCP server version. Defaults to '0.1.0' */
  serverVersion?: string;
  /** Optional pre-configured Runtime instance */
  runtime?: Runtime;
  /** Optional domain ports implementation */
  ports?: SlicePorts;
  /** Optional undo ledger instance */
  undoLedger?: UndoLedger;
  /** Optional PII session vault instance */
  piiVault?: PiiSessionVault;
  /** Optional cryptographic secret (>= 32 chars/bytes; defaults to CSPRNG 32 bytes) */
  systemSecret?: string | Uint8Array | undefined;
  /** Explicit opt-in to trust unverified MCP tool claim arguments (defaults to false / fail-closed) */
  allowUnverifiedClaimsForDev?: boolean | undefined;
}

/**
 * Running instance of the ZATCA MCP server with connection and lifecycle controls.
 */
export interface ZatcaMcpServerInstance {
  adapter: McpAdapter;
  server: Server;
  runtime: Runtime;
  connect: (transport: Transport) => Promise<void>;
  startStdio: () => Promise<void>;
  close: () => Promise<void>;
}

/**
 * Factory creating an initialized ZATCA MCP server instance.
 */
export async function createZatcaMcpServer(
  options?: ZatcaMcpServerOptions
): Promise<ZatcaMcpServerInstance> {
  const systemSecret = options?.systemSecret ?? crypto.randomBytes(32).toString('hex');
  const undoLedger = options?.undoLedger ?? new InMemoryUndoLedger();
  const piiVault =
    options?.piiVault ?? new PiiSessionVault(crypto.randomBytes(32).toString('hex'));

  const runtime =
    options?.runtime ??
    (await createZatcaRuntime({
      ...(options?.ports ? { ports: options.ports } : {}),
      undoLedger,
      piiVault,
      systemSecret,
      recipient: 'mcp',
    }));

  const explicitPortOverride =
    options?.ports && options.ports !== runtime.ports ? options.ports : undefined;

  const adapter = createMcpAdapter(runtime, {
    serverName: options?.serverName ?? 'zatca-invoice-mcp',
    serverVersion: options?.serverVersion ?? '0.1.0',
    mode: options?.mode ?? 'both',
    defaultCallerRole: options?.defaultCallerRole ?? 'user',
    defaultTenantId: options?.defaultTenantId ?? 'tenant-sa-01',
    defaultCallerId: options?.defaultCallerId ?? 'mcp-client',
    piiVault,
    ...(options as McpAdapterOptions),
    contextFactory: async () => {
      const custom = options?.contextFactory ? await options.contextFactory() : {};
      return {
        ...(explicitPortOverride ? { ports: explicitPortOverride } : {}),
        ...custom,
      };
    },
  });

  return {
    adapter,
    server: adapter.server,
    runtime,
    connect: (transport: Transport) => adapter.connect(transport),
    startStdio: () => adapter.startStdio(),
    close: () => adapter.close(),
  };
}
