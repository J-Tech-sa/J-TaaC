/**
 * J-Tech Tools-as-a-Core (J-TaaC) — ZATCA Invoice Slice
 * Tool Registry & Runtime Factory
 *
 * Enforces the Single-Registry Paradigm:
 * - Registers all 5 domain tools into an isomorphic ToolRegistry.
 * - Triggers boot-time goldenTests (boot verification) upon registration.
 * - Creates unified Runtime facade for REST/OpenAPI, MCP, and UI surfaces.
 */

import crypto from 'node:crypto';
import {
  ToolRegistry,
  Runtime,
  createRuntime,
  type InferToolMap,
  type TelemetryPort,
  type ToolDefinition,
  type UndoLedger,
  type CryptoProvider,
  type PiiSessionVault,
} from '@j-tech-sa/taac';
import type { SlicePorts } from './ports/interfaces.ts';
import { customerRegisterTool } from './tools/customer-register.ts';
import { customerLookupTool } from './tools/customer-lookup.ts';
import { invoiceIssueTool } from './tools/invoice-issue.ts';
import { invoiceDiscountTool } from './tools/invoice-discount.ts';
import { ledgerAuditTool } from './tools/ledger-audit.ts';

/**
 * Strongly-typed tuple of all 5 ZATCA domain tools for zero-runtime-byte `InferToolMap` inference.
 */
export const ZATCA_DOMAIN_TOOLS_TUPLE = [
  customerRegisterTool,
  customerLookupTool,
  invoiceIssueTool,
  invoiceDiscountTool,
  ledgerAuditTool,
] as const;

export type ZatcaToolMap = InferToolMap<typeof ZATCA_DOMAIN_TOOLS_TUPLE>;

/**
 * Canonical array of all 5 ZATCA invoice domain tools.
 */
export const ZATCA_DOMAIN_TOOLS: ToolDefinition<any, any, SlicePorts>[] = [
  ...ZATCA_DOMAIN_TOOLS_TUPLE,
];

/**
 * Creates and initializes a ToolRegistry containing all 5 ZATCA domain tools.
 * Boot-time goldenTests are executed sequentially for each tool.
 *
 * @param ports Optional domain port implementations (e.g. SqliteSliceRepository or MockSlicePorts)
 * @returns Initialized ToolRegistry with all 5 tools validated
 */
export async function createZatcaRegistry(
  ports?: SlicePorts
): Promise<ToolRegistry<ZatcaToolMap>> {
  const registry = new ToolRegistry<ZatcaToolMap>();
  for (const toolDef of ZATCA_DOMAIN_TOOLS) {
    const toolWithPorts: ToolDefinition<any, any, SlicePorts> = ports
      ? { ...toolDef, ports }
      : toolDef;
    await registry.registerTool(toolWithPorts as unknown as ToolDefinition);
  }
  return registry;
}

/**
 * Configuration options for creating a ZATCA runtime coordinator.
 */
export interface ZatcaRuntimeOptions {
  ports?: SlicePorts;
  registry?: ToolRegistry<any>;
  undoLedger?: UndoLedger;
  piiVault?: PiiSessionVault;
  systemSecret?: string | Uint8Array;
  crypto?: CryptoProvider;
  recipient?: 'ai' | 'human' | 'mcp' | 'uds';
  telemetry?: TelemetryPort;
}

/**
 * Factory creating a fully wired J-TaaC Runtime instance for ZATCA invoicing.
 *
 * @param options Runtime configuration options
 * @returns Runtime instance ready for tool execution, dryRun, undo, and multi-tool transactions
 */
export async function createZatcaRuntime(
  options?: ZatcaRuntimeOptions
): Promise<Runtime<ZatcaToolMap>> {
  const registry = (options?.registry ??
    (await createZatcaRegistry(options?.ports))) as ToolRegistry<ZatcaToolMap>;
  const runtimeOpts: {
    registry: ToolRegistry<ZatcaToolMap>;
    undoLedger?: UndoLedger;
    piiVault?: PiiSessionVault;
    systemSecret?: string | Uint8Array;
    crypto?: CryptoProvider;
    recipient?: 'ai' | 'human' | 'mcp' | 'uds';
    ports?: SlicePorts;
    telemetry?: TelemetryPort;
  } = {
    registry,
    systemSecret: options?.systemSecret ?? crypto.randomBytes(32).toString('hex'),
  };

  if (options?.undoLedger !== undefined) runtimeOpts.undoLedger = options.undoLedger;
  if (options?.piiVault !== undefined) runtimeOpts.piiVault = options.piiVault;
  if (options?.crypto !== undefined) runtimeOpts.crypto = options.crypto;
  if (options?.recipient !== undefined) runtimeOpts.recipient = options.recipient;
  if (options?.ports !== undefined) runtimeOpts.ports = options.ports;
  if (options?.telemetry !== undefined) runtimeOpts.telemetry = options.telemetry;

  return createRuntime(runtimeOpts);
}
