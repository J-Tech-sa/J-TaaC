// SPDX-License-Identifier: Apache-2.0
/**
 * J-TaaC Tool Registry & Boot-Time goldenTests Verification Gate
 *
 * Enforces boot-time verification invariants:
 * 100% of registered tools must have >= 1 passing goldenTests at boot.
 * Empty or failing goldenTests fail closed immediately with ERR_TOOL_UNVERIFIED (HTTP 400).
 * Tools with `verifyUndo: true` must demonstrate exact state symmetry across
 * dryRun -> execute -> undo round-trip.
 *
 * 100% browser-bundler-safe. Zero node:* imports.
 */

import type { AnyToolMap, InferToolMap, ToolDefinition, ToolContext } from '../types.ts';
import { TaacError, TAAC_ERROR_CODES } from '../errors.ts';
import { generateCsprngHex } from '../crypto/web.ts';
import { PiiSessionVault, detokenizeInbound } from '../policy/pdpl.ts';

/**
 * Validates `value` against either a Zod v4 schema (`parseAsync`/`parse`) or
 * a Standard Schema v1 (`@standard-schema/spec` `~standard.validate`) contract.
 */
export async function validateStandardOrZodSchema(schema: any, value: unknown): Promise<any> {
  if (!schema) return value;
  if (typeof schema.parseAsync === 'function') {
    return schema.parseAsync(value);
  }
  if (typeof schema.parse === 'function') {
    return schema.parse(value);
  }
  const std = schema['~standard'];
  if (std && typeof std.validate === 'function') {
    const res = await std.validate(value);
    if (res && typeof res === 'object' && 'issues' in res && Array.isArray(res.issues)) {
      const msg =
        res.issues.length > 0
          ? res.issues.map((issue: any) => issue?.message ?? 'Validation failed').join('; ')
          : 'Validation failed';
      const err: any = new Error(msg || 'Validation failed');
      err.issues = res.issues;
      throw err;
    }
    if (!res || typeof res !== 'object' || !('value' in res)) {
      const err: any = new Error('Standard Schema validation failed: missing value in result');
      err.issues = [{ message: err.message }];
      throw err;
    }
    return res.value;
  }
  return value;
}

/** Configuration options for `ToolRegistry` and `createRegistry`. */
export interface ToolRegistryOptions<
  TTools extends readonly ToolDefinition<any, any, any, any>[] = readonly ToolDefinition[]
> {
  tools?: TTools | undefined;
  requireExplicitReversibility?: boolean | undefined;
}

/** Registry storing verified `ToolDefinition` contracts after passing boot-time `goldenTests`. */
export class ToolRegistry<TTools = any> {
  declare readonly __toolMap?: InferToolMap<TTools>;
  private readonly tools = new Map<string, ToolDefinition>();
  private readonly requireExplicitReversibility: boolean;

  constructor(options?: ToolRegistryOptions) {
    this.requireExplicitReversibility = options?.requireExplicitReversibility === true;
  }

  /**
   * Registers a tool into the registry after executing all boot-time goldenTests.
   * Fails closed with ERR_TOOL_UNVERIFIED (HTTP 400) if goldenTests are missing,
   * fail output assertions, or fail verifyUndo state symmetry.
   */
  async registerTool(tool: ToolDefinition): Promise<void> {
    if (!tool || typeof tool !== 'object' || !tool.id) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_TOOL_UNVERIFIED,
        'Invalid tool definition: missing id or object',
        400
      );
    }

    // Plane Isolation Enforcement (Plane 1 is reserved and rejected)
    const plane = tool.policy?.plane ?? (tool as any).plane;
    if (plane !== undefined && plane !== 'plane-2' && plane !== 'plane-3') {
      throw TaacError.planeIsolationViolation(tool.id, String(plane));
    }

    // Explicit Reversibility & Contradiction Gate (v0.4.0)
    const policyRev = tool.policy?.reversibility;
    const topRev = tool.reversibility;
    if (policyRev !== undefined && topRev !== undefined && policyRev !== topRev) {
      throw TaacError.reversibilityUndeclared(
        tool.id,
        `Conflicting reversibility declarations: policy.reversibility='${policyRev}' vs tool.reversibility='${topRev}'`
      );
    }

    const reversibility = policyRev ?? topRev;
    const rawIrrev = tool.policy?.irreversibleReason ?? tool.irreversibleReason;
    const irreversibleReason =
      typeof rawIrrev === 'string' && rawIrrev.trim().length > 0 ? rawIrrev.trim() : undefined;

    if (
      reversibility !== undefined &&
      reversibility !== 'reversible' &&
      reversibility !== 'irreversible' &&
      reversibility !== 'needs_undo_handler'
    ) {
      throw TaacError.reversibilityUndeclared(
        tool.id,
        `Invalid reversibility classification '${String(reversibility)}'`
      );
    }

    if (tool.mutates) {
      if (reversibility === 'reversible' && typeof tool.undo !== 'function') {
        throw TaacError.reversibilityUndeclared(
          tool.id,
          "Tool declares reversibility 'reversible' without an undo() handler"
        );
      }
      if (reversibility === 'irreversible' && !irreversibleReason) {
        throw TaacError.reversibilityUndeclared(
          tool.id,
          "Tool declares reversibility 'irreversible' without a non-empty irreversibleReason"
        );
      }
      if (reversibility === 'irreversible' && typeof tool.undo === 'function') {
        throw TaacError.reversibilityUndeclared(
          tool.id,
          "Tool declares reversibility 'irreversible' alongside an undo() handler"
        );
      }
      if (reversibility === 'needs_undo_handler' && typeof tool.undo === 'function') {
        throw TaacError.reversibilityUndeclared(
          tool.id,
          "Tool declares reversibility 'needs_undo_handler' alongside an undo() handler (fake/stub undo handlers are forbidden)"
        );
      }
      if (this.requireExplicitReversibility && reversibility === undefined) {
        throw TaacError.reversibilityUndeclared(
          tool.id,
          "Registry requires explicit reversibility ('reversible' | 'irreversible' | 'needs_undo_handler') for mutating tools"
        );
      }
    } else if (reversibility === 'irreversible' || reversibility === 'needs_undo_handler') {
      throw TaacError.reversibilityUndeclared(
        tool.id,
        `Read-only (mutates: false) tool cannot declare reversibility '${reversibility}'`
      );
    }

    // Boot-Time goldenTests Gate
    if (!tool.goldenTests || !Array.isArray(tool.goldenTests) || tool.goldenTests.length === 0) {
      throw TaacError.toolUnverified(tool.id, 'Tool has no goldenTests defined');
    }

    const inputSchema = (tool as any).inputSchema ?? tool.input;
    const outputSchema = (tool as any).outputSchema ?? tool.output;
    const bootVault = new PiiSessionVault(generateCsprngHex(32));

    // Execute each golden test
    for (const test of tool.goldenTests) {
      if (!test || typeof test !== 'object' || !test.name) {
        throw TaacError.toolUnverified(tool.id, 'Golden test is missing name or definition');
      }

      const mockPorts = typeof test.mockPorts === 'function' ? test.mockPorts() : {};

      const mockCtx: ToolContext = {
        tenantId: 'boot-tenant',
        callerId: 'boot-verifier',
        callerRole: 'admin',
        idempotencyKey: `golden-${tool.id}-${Date.now().toString(36)}-${generateCsprngHex(8)}`,
        irreversibleConfirmed: true,
        attestedIrreversible: true,
        stepUpConfirmed: true,
        ports: mockPorts,
        computeStateHash: async (input: any) => {
          if (typeof mockPorts?.computeStateHash === 'function') {
            return mockPorts.computeStateHash(input);
          }
          return 'boot-precondition-hash';
        },
        nowIso: () => new Date().toISOString(),
        nowMs: () => Date.now(),
      };

      try {
        // Parse & normalize test.input through inputSchema (supporting Zod v4 & Standard Schema v1)
        const detokenizedInput = detokenizeInbound(test.input, bootVault, inputSchema);
        const parsedInput = await validateStandardOrZodSchema(inputSchema, detokenizedInput);

        if (tool.mutates && test.verifyUndo) {
          if (typeof tool.undo !== 'function') {
            throw new Error(`Tool '${tool.id}' specifies verifyUndo: true but does not implement an undo handler`);
          }
          if (typeof mockPorts?.computeStateHash !== 'function') {
            throw new Error(
              `Tool '${tool.id}' golden test '${test.name}' specifies verifyUndo: true but mockPorts.computeStateHash is not defined`
            );
          }

          // Capture initial state hash
          const preStateHash = await mockCtx.computeStateHash(parsedInput);

          // 1. dryRun if implemented
          if (typeof tool.dryRun === 'function') {
            const dryRes = await tool.dryRun(parsedInput, mockCtx);
            if (!dryRes || typeof dryRes !== 'object') {
              throw new Error('dryRun did not return a valid DryRunReceipt');
            }
          }

          // 2. execute
          const execRes = await tool.execute(parsedInput, mockCtx);
          if (!execRes || typeof execRes !== 'object') {
            throw new Error('execute did not return a valid ToolResult');
          }

          // Validate output against outputSchema before expectOutput
          const rawOutput = 'data' in execRes ? execRes.data : execRes;
          const parsedOutput = await validateStandardOrZodSchema(outputSchema, rawOutput);

          const outputValid = test.expectOutput(parsedOutput);
          if (outputValid === false) {
            throw new Error('Output validation assertion returned false');
          }

          // 3. undo
          await tool.undo(execRes.undoPayload, mockCtx);

          // 4. Verify post-undo state symmetry
          const postStateHash = await mockCtx.computeStateHash(parsedInput);
          if (preStateHash !== postStateHash) {
            throw new Error(
              `State asymmetry detected during verifyUndo: pre-state '${preStateHash}' !== post-undo '${postStateHash}'`
            );
          }
        } else {
          // Standard golden test execution (includes optional dryRun verification for scaffolded tools)
          if (
            tool.mutates &&
            reversibility === 'needs_undo_handler' &&
            typeof tool.dryRun === 'function'
          ) {
            const dryRes = await tool.dryRun(parsedInput, mockCtx);
            if (!dryRes || typeof dryRes !== 'object') {
              throw new Error('dryRun did not return a valid DryRunReceipt');
            }
          }
          const execRes = await tool.execute(parsedInput, mockCtx);
          if (!execRes || typeof execRes !== 'object') {
            throw new Error('execute did not return a valid ToolResult');
          }

          const rawOutput = 'data' in execRes ? execRes.data : execRes;
          const parsedOutput = await validateStandardOrZodSchema(outputSchema, rawOutput);

          const outputValid = test.expectOutput(parsedOutput);
          if (outputValid === false) {
            throw new Error('Output validation assertion returned false');
          }
        }
      } catch (err: any) {
        if (err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_TOOL_UNVERIFIED) {
          throw err;
        }
        throw TaacError.toolUnverified(
          tool.id,
          `Golden test '${test.name}' failed: ${err.message ?? String(err)}`,
          err
        );
      }
    }

    // All golden tests passed: commit tool into registry
    this.tools.set(tool.id, tool);
  }

  /**
   * Alias for registerTool.
   */
  async register(tool: ToolDefinition): Promise<void> {
    return this.registerTool(tool);
  }

  /**
   * Retrieves a tool definition by id.
   */
  getTool(id: string): ToolDefinition | undefined {
    return this.tools.get(id);
  }

  /**
   * Alias for getTool.
   */
  get(id: string): ToolDefinition | undefined {
    return this.tools.get(id);
  }

  /**
   * Returns whether a tool id exists in the registry.
   */
  hasTool(id: string): boolean {
    return this.tools.has(id);
  }

  /**
   * Alias for hasTool.
   */
  has(id: string): boolean {
    return this.tools.has(id);
  }

  /**
   * Returns an array of all registered tool definitions.
   */
  listTools(): ToolDefinition[] {
    return Array.from(this.tools.values());
  }

  /**
   * Alias for listTools.
   */
  list(): ToolDefinition[] {
    return this.listTools();
  }

  /**
   * Unregisters a tool from the registry.
   * Returns true if removed, false if not found.
   */
  unregisterTool(id: string): boolean {
    return this.tools.delete(id);
  }

  /**
   * Alias for unregisterTool.
   */
  unregister(id: string): boolean {
    return this.unregisterTool(id);
  }

  /**
   * Returns the count of registered tools.
   */
  size(): number {
    return this.tools.size;
  }

  /**
   * Clears all registered tools.
   */
  clear(): void {
    this.tools.clear();
  }
}

/**
 * Factory helper to instantiate and optionally populate a typed ToolRegistry.
 */
export async function createRegistry<
  const TTools extends readonly ToolDefinition<any, any, any, any>[]
>(
  options:
    | { tools: TTools; requireExplicitReversibility?: boolean | undefined }
    | TTools
): Promise<ToolRegistry<TTools>>;
export async function createRegistry(
  options?: ToolRegistryOptions
): Promise<ToolRegistry<any>>;
export async function createRegistry(
  options?: ToolRegistryOptions | readonly ToolDefinition[]
): Promise<ToolRegistry<any>> {
  const optsObj: ToolRegistryOptions | undefined = Array.isArray(options)
    ? undefined
    : (options as ToolRegistryOptions | undefined);
  const registry = new ToolRegistry<any>(optsObj);
  const toolList = Array.isArray(options)
    ? (options as readonly ToolDefinition[])
    : optsObj && 'tools' in optsObj && Array.isArray(optsObj.tools)
      ? optsObj.tools
      : undefined;
  if (toolList) {
    for (const tool of toolList) {
      await registry.registerTool(tool);
    }
  }
  return registry;
}
