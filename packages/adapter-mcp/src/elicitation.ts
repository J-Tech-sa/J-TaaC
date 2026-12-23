// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac-mcp — Step-Up Elicitation & Multi-Step Saga Execution
 */

import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  TaacError,
  TAAC_ERROR_CODES,
  checkRbac,
  detokenizeInbound,
  registerInboundPii,
  scrubErrorForVault,
  scrubFreeTextPii,
  scrubCredentialsFromError,
  scrubCredentialsFromString,
  mergePortObjects,
  observeBlockedExecution,
  validateStandardOrZodSchema,
  type CallerCredentialsPort,
  type DryRunReceipt,
  type PiiSessionVault,
  type Runtime,
  type ToolDefinition,
  type TransactionBatchStep,
} from '@j-tech-sa/taac';
import type {
  McpAdapterOptions,
  McpElicitationChallenge,
  McpResolvedContext,
} from './types.ts';
import {
  attachMcpCallerCredentials,
  attachMcpRequestTelemetry,
  buildToolContext,
  formatMcpElicitationPrompt,
  sanitizeMcpInput,
  type McpHandlerExtraLike,
} from './tools.ts';

async function requestConfirmationChallenge(
  server: Server,
  options: McpAdapterOptions | undefined,
  challenge: McpElicitationChallenge,
  signal?: AbortSignal,
  relatedRequestId?: string | number
): Promise<{ supported: boolean; confirmed: boolean; action?: string }> {
  if (signal?.aborted) {
    throw TaacError.aborted('Tool confirmation cancelled before elicitation');
  }

  if (options?.enableElicitation === false) {
    return { supported: false, confirmed: false };
  }

  if (typeof options?.onElicitConfirmation === 'function') {
    const confirmed = Boolean(await options.onElicitConfirmation(challenge));
    if (signal?.aborted) {
      throw TaacError.aborted('Tool confirmation cancelled before elicitation');
    }
    return { supported: true, confirmed, action: confirmed ? 'accept' : 'decline' };
  }

  const clientCaps = server.getClientCapabilities();
  if (!clientCaps?.elicitation?.form) {
    return { supported: false, confirmed: false };
  }

  const message = formatMcpElicitationPrompt(challenge);

  const requestOptions =
    signal !== undefined || relatedRequestId !== undefined
      ? {
          ...(signal !== undefined ? { signal } : {}),
          ...(relatedRequestId !== undefined ? { relatedRequestId } : {}),
        }
      : undefined;

  const result = await server.elicitInput(
    {
      mode: 'form',
      message,
      requestedSchema: {
        type: 'object',
        properties: {
          confirmed: {
            type: 'boolean',
            title: 'Confirm privileged action',
            description: message,
            default: false,
          },
        },
        required: ['confirmed'],
      },
    },
    requestOptions
  );

  if (signal?.aborted) {
    throw TaacError.aborted('Tool confirmation cancelled before elicitation');
  }

  const confirmed = result.action === 'accept' && result.content?.confirmed === true;
  return { supported: true, confirmed, action: result.action };
}

/**
 * Enforces step-up supervisor and irreversible-action confirmation via custom
 * `onElicitConfirmation` hooks or MCP `elicitation/create` form challenges before execution.
 * Supports both mutating tools and sensitive `mutates: false` tools declaring `requiresStepUp`.
 */
export async function maybeElicitLaw4Confirmation(
  server: Server,
  options: McpAdapterOptions | undefined,
  tool: ToolDefinition,
  context: McpResolvedContext,
  sanitizedInput?: unknown,
  signal?: AbortSignal,
  piiVault?: PiiSessionVault,
  runtime?: Runtime<any>,
  relatedRequestId?: string | number,
  dryRunReceipt?: DryRunReceipt
): Promise<void> {
  const rawStepUp =
    tool.policy?.requiresStepUp ??
    (tool as { requiresStepUp?: boolean | ((input: unknown, ctx: McpResolvedContext) => boolean | Promise<boolean>) })
      .requiresStepUp;
  if (!tool.mutates && rawStepUp === undefined) return;

  try {
    checkRbac(context.callerRole, tool);
  } catch (err) {
    if (runtime) {
      observeBlockedExecution(runtime, {
        phase: 'execute',
        toolId: tool.id,
        context,
        error: err,
        undoStatus: null,
      });
    }
    throw err;
  }

  const inputSchema = (tool as { inputSchema?: unknown }).inputSchema ?? tool.input;
  let candidateInput: unknown = sanitizedInput ?? {};
  if (piiVault) {
    if (piiVault.hasStore) {
      await piiVault.hydrateTokensFromValue(candidateInput, context.tenantId);
    }
    candidateInput = detokenizeInbound(candidateInput, piiVault, inputSchema, context.tenantId);
    registerInboundPii(candidateInput, piiVault, inputSchema, context.tenantId);
  }
  if (inputSchema) {
    try {
      candidateInput = await validateStandardOrZodSchema(inputSchema, candidateInput);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      const valErr = TaacError.inputValidationFailed(msg, err);
      const piiSafe = piiVault
        ? scrubErrorForVault(valErr, piiVault, context.recipient, context.tenantId)
        : valErr;
      throw scrubCredentialsFromError(piiSafe, context.callerCredentials);
    }
  }

  const stepUpContext: McpResolvedContext = attachMcpCallerCredentials(
    {
      ...context,
      ports: mergePortObjects(runtime?.ports, tool.ports, context.ports),
    },
    context.callerCredentials
  );
  const needsStepUp =
    typeof rawStepUp === 'function'
      ? Boolean(await rawStepUp(candidateInput, stepUpContext))
      : Boolean(rawStepUp);

  const resolvedRiskLevel = dryRunReceipt?.riskLevel ?? tool.policy?.riskLevel;
  const resolvedAffectedRecords = dryRunReceipt?.affectedRecords;
  const rawBlastRadius = dryRunReceipt?.blastRadius;
  const resolvedBlastRadius =
    rawBlastRadius !== undefined
      ? {
          ...rawBlastRadius,
          ...(typeof rawBlastRadius.summary === 'string'
            ? {
                summary: scrubCredentialsFromString(
                  piiVault
                    ? scrubFreeTextPii(
                        rawBlastRadius.summary,
                        piiVault,
                        context.recipient,
                        context.tenantId
                      )
                    : rawBlastRadius.summary,
                  context.callerCredentials
                ),
              }
            : {}),
        }
      : undefined;
  const challengeMetadata = {
    ...(resolvedRiskLevel !== undefined ? { riskLevel: resolvedRiskLevel } : {}),
    ...(resolvedAffectedRecords !== undefined ? { affectedRecords: resolvedAffectedRecords } : {}),
    ...(resolvedBlastRadius !== undefined ? { blastRadius: resolvedBlastRadius } : {}),
  };

  if (needsStepUp && !context.stepUpConfirmed) {
    const stepUpReason = tool.policy?.stepUpReason;
    const challenge = await requestConfirmationChallenge(
      server,
      options,
      {
        kind: 'step_up',
        toolId: tool.id,
        summary: tool.summary,
        ...(stepUpReason ? { stepUpReason } : {}),
        ...challengeMetadata,
      },
      signal,
      relatedRequestId
    );
    if (challenge.supported) {
      if (!challenge.confirmed) {
        const err = TaacError.rbacDenied(
          `Step-up confirmation declined for tool '${tool.id}'`,
          { toolId: tool.id, requiresElicitation: true, elicitationAction: challenge.action ?? 'decline' }
        );
        if (runtime) {
          observeBlockedExecution(runtime, {
            phase: 'execute',
            toolId: tool.id,
            context,
            error: err,
            undoStatus: null,
          });
        }
        throw err;
      }
      context.stepUpConfirmed = true;
    }
  }

  if (tool.mutates) {
    const irrevReason = tool.irreversibleReason ?? tool.policy?.irreversibleReason;
    if (irrevReason && !context.irreversibleConfirmed && !context.attestedIrreversible) {
      const challenge = await requestConfirmationChallenge(
        server,
        options,
        {
          kind: 'irreversible',
          toolId: tool.id,
          summary: tool.summary,
          irreversibleReason: irrevReason,
          ...challengeMetadata,
        },
        signal,
        relatedRequestId
      );
      if (challenge.supported) {
        if (!challenge.confirmed) {
          const err = new TaacError(
            TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_INVALID,
            `Irreversible confirmation declined for tool '${tool.id}': ${irrevReason}`,
            403,
            {
              toolId: tool.id,
              irreversibleReason: irrevReason,
              requiresElicitation: true,
              elicitationAction: challenge.action ?? 'decline',
            }
          );
          if (runtime) {
            observeBlockedExecution(runtime, {
              phase: 'execute',
              toolId: tool.id,
              context,
              error: err,
              undoStatus: null,
            });
          }
          throw err;
        }
        context.irreversibleConfirmed = true;
        context.attestedIrreversible = true;
      }
    }
  }
}

export async function executeMcpTransaction(
  server: Server,
  runtime: Runtime<any>,
  options: McpAdapterOptions | undefined,
  rawArgs: Record<string, unknown>,
  piiVault: PiiSessionVault,
  requestMeta: { progressToken?: string | number | undefined; traceparent?: unknown } | undefined,
  extra: McpHandlerExtraLike | undefined,
  onContextResolved?: (context: McpResolvedContext) => void,
  onEarlyResolved?: (tenantId: string | undefined, creds: CallerCredentialsPort | undefined) => void,
  lookupDryRunReceipt?: (params: {
    tenantId: string;
    callerId: string;
    toolId: string;
    dryRunApprovalToken?: string | undefined;
    input?: unknown;
  }) => DryRunReceipt | undefined
): Promise<CallToolResult> {
  const rawSteps = rawArgs.steps;
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    throw TaacError.inputValidationFailed('steps array must contain at least one transaction step');
  }

  const context = attachMcpRequestTelemetry(
    await buildToolContext(runtime, options, rawArgs, undefined, false, onEarlyResolved),
    requestMeta,
    extra,
    piiVault
  );
  onContextResolved?.(context);

  const allowIrreversibleSteps = rawArgs.allowIrreversibleSteps === true;
  const preparedSteps: Array<
    TransactionBatchStep & {
      stepUpConfirmed?: boolean | undefined;
      irreversibleConfirmed?: boolean | undefined;
      attestedIrreversible?: boolean | undefined;
    }
  > = [];

  for (let i = 0; i < rawSteps.length; i++) {
    const rawStep = rawSteps[i];
    if (!rawStep || typeof rawStep !== 'object') {
      throw TaacError.inputValidationFailed(`Invalid step at index ${i}`);
    }
    const stepObj = rawStep as Record<string, unknown>;
    const stepToolId = typeof stepObj.toolId === 'string' ? stepObj.toolId : '';
    if (!stepToolId) {
      throw TaacError.inputValidationFailed(`Step ${i} requires a non-empty toolId`);
    }
    const stepTool = runtime.registry?.getTool(stepToolId);
    if (!stepTool) {
      throw TaacError.toolNotFound(stepToolId);
    }
    const cleanStepInput = sanitizeMcpInput(
      stepObj.input && typeof stepObj.input === 'object' ? stepObj.input : {},
      stepTool,
      false
    );
    // Isolate per-step confirmation state so confirming step i never auto-confirms step j > i
    const stepContext: McpResolvedContext = attachMcpCallerCredentials(
      { ...context },
      context.callerCredentials
    );
    const stepIrrev = stepTool.irreversibleReason ?? stepTool.policy?.irreversibleReason;
    if (!stepIrrev || allowIrreversibleSteps) {
      const stepDryRunReceipt = lookupDryRunReceipt?.({
        tenantId: stepContext.tenantId,
        callerId: stepContext.callerId,
        toolId: stepToolId,
        dryRunApprovalToken:
          typeof stepObj.dryRunApprovalToken === 'string'
            ? stepObj.dryRunApprovalToken
            : undefined,
        input: cleanStepInput,
      });
      await maybeElicitLaw4Confirmation(
        server,
        options,
        stepTool,
        stepContext,
        cleanStepInput,
        extra?.signal,
        piiVault,
        runtime,
        extra?.requestId,
        stepDryRunReceipt
      );
    }
    preparedSteps.push({
      toolId: stepToolId,
      input: cleanStepInput,
      ...(typeof stepObj.dryRunApprovalToken === 'string'
        ? { dryRunApprovalToken: stepObj.dryRunApprovalToken }
        : {}),
      ...(stepContext.stepUpConfirmed !== undefined
        ? { stepUpConfirmed: stepContext.stepUpConfirmed }
        : {}),
      ...(stepContext.irreversibleConfirmed !== undefined
        ? { irreversibleConfirmed: stepContext.irreversibleConfirmed }
        : {}),
      ...(stepContext.attestedIrreversible !== undefined
        ? { attestedIrreversible: stepContext.attestedIrreversible }
        : {}),
    });
  }

  const txReceipt = await runtime.withTransaction(
    context,
    async (tx) => {
      const receipts = [];
      for (const step of preparedSteps) {
        const r = await tx.execute(step.toolId, step.input ?? {}, {
          ...(step.dryRunApprovalToken !== undefined
            ? { dryRunApprovalToken: step.dryRunApprovalToken }
            : {}),
          ...(step.stepUpConfirmed !== undefined ? { stepUpConfirmed: step.stepUpConfirmed } : {}),
          ...(step.irreversibleConfirmed !== undefined
            ? { irreversibleConfirmed: step.irreversibleConfirmed }
            : {}),
          ...(step.attestedIrreversible !== undefined
            ? { attestedIrreversible: step.attestedIrreversible }
            : {}),
        });
        receipts.push(r);
      }
      return receipts;
    },
    {
      recipient: context.recipient,
      piiVault,
      allowIrreversibleSteps,
      autoDryRun: rawArgs.autoDryRun === true,
    }
  );

  return {
    content: [{ type: 'text', text: JSON.stringify(txReceipt, null, 2) }],
    isError: false,
  };
}
