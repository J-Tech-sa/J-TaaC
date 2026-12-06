// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac-http — Self-Contained Offline OpenAPI 3.1 Spec Generator
 *
 * Emits OpenAPI 3.1.0 JSON generated from registered tool Zod v4 schemas,
 * including SSE/NDJSON streaming execute responses and header securitySchemes.
 * 0.0 B WAN / CDN calls. Completely offline.
 */

import type { ToolRegistry, Runtime } from '@j-tech-sa/taac';
import { toOutputJsonSchema, toToolJsonSchema } from '@j-tech-sa/taac';
import type { HttpAdapterOptions } from './types.ts';
import { normalizeBasePath } from './context.ts';

function escapeJsonPointerSegment(seg: string): string {
  return seg.replace(/~/g, '~0').replace(/\//g, '~1');
}

/**
 * Generates a self-contained, 100% offline OpenAPI 3.1.0 specification from a J-TaaC
 * `Runtime` or `ToolRegistry` with compiled input/output JSON Schemas and securitySchemes.
 */
export function generateOpenApiSpec(
  runtimeOrRegistry?: Runtime<any> | ToolRegistry<any>,
  options?: HttpAdapterOptions
): Record<string, unknown> {
  const registry =
    runtimeOrRegistry && 'registry' in runtimeOrRegistry
      ? runtimeOrRegistry.registry
      : (runtimeOrRegistry as ToolRegistry<any> | undefined);

  const tools = registry ? registry.listTools() : [];
  const title = options?.openApiTitle ?? 'J-TaaC HTTP API';
  const version = options?.openApiVersion ?? '0.1.0';
  const basePath = normalizeBasePath(options?.basePath);

  const errorContent = {
    'application/json': {
      schema: { $ref: '#/components/schemas/ErrorResponse' },
    },
  };

  const paths: Record<string, unknown> = {
    [`${basePath}/catalog`]: {
      get: {
        summary: 'List available tools catalog filtered by caller RBAC role',
        parameters: [
          {
            name: 'mode',
            in: 'query',
            required: false,
            schema: { type: 'string', enum: ['compact', 'full'] },
            description: 'Catalog mode: compact (Zone A <= 15 tok/tool) or full (JSON metadata)',
          },
          {
            name: 'q',
            in: 'query',
            required: false,
            schema: { type: 'string' },
            description: 'Optional Arabic/English BM25 query filter for 500+ tool catalogs',
          },
          {
            name: 'maxTokens',
            in: 'query',
            required: false,
            schema: { type: 'integer', minimum: 1 },
            description: 'Optional Zone A token budget ceiling (default 240 when q is set)',
          },
          {
            name: 'limit',
            in: 'query',
            required: false,
            schema: { type: 'integer', minimum: 1 },
            description: 'Optional top-K result limit',
          },
          {
            name: 'X-Caller-Role',
            in: 'header',
            required: false,
            schema: { type: 'string', enum: ['admin', 'team', 'user', 'auditor'] },
            description: 'Caller RBAC role for permission filtering',
          },
        ],
        responses: {
          '200': {
            description: 'Catalog of tools authorized for caller role',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/CatalogResponse' } },
              'text/plain': { schema: { type: 'string' } },
            },
          },
          '403': {
            description: 'RBAC forbidden or invalid caller role',
            content: errorContent,
          },
        },
      },
    },
    [`${basePath}/openapi.json`]: {
      get: {
        summary: 'Self-contained OpenAPI 3.1 JSON specification',
        description: 'Complete offline specification with zero external CDN dependencies',
        responses: {
          '200': {
            description: 'OpenAPI specification document',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['openapi', 'info', 'paths', 'components'],
                  properties: {
                    openapi: { type: 'string' },
                    info: { type: 'object' },
                    security: { type: 'array', items: { type: 'object' } },
                    paths: { type: 'object' },
                    components: { type: 'object' },
                  },
                },
              },
            },
          },
        },
      },
    },
    [`${basePath}/transactions`]: {
      post: {
        summary: 'Execute composite multi-tool transaction saga (atomic LIFO rollback)',
        description:
          'Executes a multi-step turn transactionally and emits a composite groupUndoToken (0.0 B raw PII in ledger).',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['steps'],
                properties: {
                  steps: {
                    type: 'array',
                    minItems: 1,
                    items: {
                      type: 'object',
                      required: ['toolId', 'input'],
                      properties: {
                        toolId: { type: 'string' },
                        input: { type: 'object' },
                        dryRunApprovalToken: { type: 'string' },
                      },
                    },
                  },
                  autoDryRun: { type: 'boolean' },
                  allowIrreversibleSteps: { type: 'boolean' },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'TransactionCommitReceipt with groupUndoToken',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/TransactionResponse' } },
            },
          },
          '400': { description: 'Invalid transaction steps', content: errorContent },
          '403': {
            description: 'RBAC denied, auditor mutation forbidden, or missing dry-run approval',
            content: errorContent,
          },
          '404': { description: 'Step tool not found', content: errorContent },
          '413': {
            description: 'Payload Too Large — request body exceeds maxBodyBytes',
            content: errorContent,
          },
          '500': {
            description: 'Mid-chain failure (committed steps rolled back LIFO)',
            content: errorContent,
          },
        },
      },
    },
    [`${basePath}/transactions/execute`]: {
      post: {
        summary: 'Execute composite multi-tool transaction saga (alias endpoint)',
        description:
          'Alias for POST /transactions executing a multi-step turn transactionally and emitting groupUndoToken.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['steps'],
                properties: {
                  steps: {
                    type: 'array',
                    minItems: 1,
                    items: {
                      type: 'object',
                      required: ['toolId', 'input'],
                      properties: {
                        toolId: { type: 'string' },
                        input: { type: 'object' },
                        dryRunApprovalToken: { type: 'string' },
                      },
                    },
                  },
                  autoDryRun: { type: 'boolean' },
                  allowIrreversibleSteps: { type: 'boolean' },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'TransactionCommitReceipt with groupUndoToken',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/TransactionResponse' } },
            },
          },
          '400': { description: 'Invalid transaction steps', content: errorContent },
          '403': {
            description: 'RBAC denied, auditor mutation forbidden, or missing dry-run approval',
            content: errorContent,
          },
          '404': { description: 'Step tool not found', content: errorContent },
          '413': {
            description: 'Payload Too Large — request body exceeds maxBodyBytes',
            content: errorContent,
          },
          '500': {
            description: 'Mid-chain failure (committed steps rolled back LIFO)',
            content: errorContent,
          },
        },
      },
    },
    [`${basePath}/undo`]: {
      post: {
        summary: 'Undo previously executed tool action (direct endpoint)',
        description: 'Rolls back a prior state mutation using the undo token or groupUndoToken',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['undoToken'],
                properties: { undoToken: { type: 'string' } },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Undo successful',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/UndoResponse' } },
            },
          },
          '400': { description: 'Missing or invalid undo token', content: errorContent },
          '403': { description: 'Auditor cannot invoke undo', content: errorContent },
          '404': { description: 'Undo token not found in ledger', content: errorContent },
          '409': { description: 'Already undone', content: errorContent },
          '410': { description: 'Undo token expired', content: errorContent },
          '413': {
            description: 'Payload Too Large — request body exceeds maxBodyBytes',
            content: errorContent,
          },
          '500': { description: 'Compensation failed', content: errorContent },
        },
      },
    },
  };

  const schemas: Record<string, unknown> = {
    ErrorResponse: {
      type: 'object',
      required: ['error'],
      properties: {
        error: {
          type: 'object',
          required: ['code', 'message'],
          properties: {
            code: { type: 'string' },
            message: { type: 'string' },
            statusCode: { type: 'integer', minimum: 400, maximum: 599 },
            details: {},
          },
        },
      },
    },
    CatalogResponse: {
      type: 'object',
      required: ['tools', 'total'],
      properties: {
        tools: {
          type: 'array',
          items: {
            type: 'object',
            required: ['id', 'version', 'summary', 'mutates', 'policy'],
            properties: {
              id: { type: 'string' },
              version: { type: 'string' },
              summary: { type: 'string' },
              summaryAr: { type: 'string' },
              tags: { type: 'array', items: { type: 'string' } },
              mutates: { type: 'boolean' },
              policy: {
                type: 'object',
                required: ['minRole'],
                properties: {
                  minRole: { type: 'string', enum: ['admin', 'team', 'user', 'auditor'] },
                  requireDryRunBeforeExecute: { type: 'boolean' },
                  auditClassification: { type: 'string' },
                  plane: { type: 'string', enum: ['plane-2', 'plane-3'] },
                  reversibility: {
                    type: 'string',
                    enum: ['reversible', 'irreversible', 'needs_undo_handler'],
                  },
                  scaffolded: { type: 'boolean' },
                  irreversibleReason: { type: 'string' },
                  requiresStepUp: { type: 'boolean' },
                  stepUpReason: { type: 'string' },
                  riskLevel: { type: 'string', enum: ['low', 'medium', 'high', 'critical'] },
                },
              },
            },
          },
        },
        total: { type: 'integer', minimum: 0 },
        role: { type: 'string', enum: ['admin', 'team', 'user', 'auditor'] },
      },
    },
    DryRunReceipt: {
      type: 'object',
      required: ['canExecute', 'preconditionStateHash'],
      properties: {
        canExecute: { type: 'boolean' },
        preconditionStateHash: { type: 'string' },
        dryRunApprovalToken: { type: 'string' },
        summary: { type: 'string' },
        riskLevel: { type: 'string', enum: ['low', 'medium', 'high', 'critical'] },
        reversible: { type: 'boolean' },
        reversibility: {
          type: 'string',
          enum: ['reversible', 'irreversible', 'needs_undo_handler'],
        },
        scaffolded: { type: 'boolean' },
        irreversibleReason: { type: 'string' },
        requiresSupervisorConfirmation: { type: 'boolean' },
        requiresStepUp: { type: 'boolean' },
        stepUpReason: { type: 'string' },
        affectedRecords: { type: 'integer', minimum: 0 },
        diff: {
          type: ['object', 'null'],
          properties: {
            before: {},
            after: {},
          },
        },
        fieldChanges: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              before: {},
              after: {},
              changeType: { type: 'string', enum: ['added', 'removed', 'changed'] },
            },
          },
        },
      },
    },
    ExecutionReceipt: {
      type: 'object',
      required: [
        'tenantId',
        'callerId',
        'toolId',
        'idempotencyKey',
        'inputHash',
        'outputHash',
        'data',
        'executedAtUnixMs',
        'piiScrubbed',
        'plane',
      ],
      properties: {
        tenantId: { type: 'string' },
        callerId: { type: 'string' },
        toolId: { type: 'string' },
        idempotencyKey: { type: 'string' },
        inputHash: { type: 'string' },
        outputHash: { type: 'string' },
        data: {},
        undoToken: { type: 'string' },
        executedAtUnixMs: { type: 'integer' },
        replay: { type: 'boolean' },
        piiScrubbed: { type: 'boolean', const: true },
        plane: { type: 'string', enum: ['plane-2', 'plane-3'] },
      },
    },
    UndoResponse: {
      type: 'object',
      required: ['success', 'undoToken', 'status'],
      properties: {
        success: { type: 'boolean' },
        undoToken: { type: 'string' },
        status: { type: 'string', enum: ['UNDONE'] },
      },
    },
    TransactionResponse: {
      type: 'object',
      required: [
        'transactionId',
        'tenantId',
        'callerId',
        'status',
        'receipts',
        'steps',
        'committedAtUnixMs',
        'piiScrubbed',
      ],
      properties: {
        transactionId: { type: 'string' },
        tenantId: { type: 'string' },
        callerId: { type: 'string' },
        status: { type: 'string', enum: ['COMMITTED'] },
        groupUndoToken: { type: 'string' },
        receipts: {
          type: 'array',
          items: { $ref: '#/components/schemas/ExecutionReceipt' },
        },
        steps: {
          type: 'array',
          items: {
            type: 'object',
            required: ['stepIndex', 'toolId', 'mutates', 'plane'],
            properties: {
              stepIndex: { type: 'integer', minimum: 0 },
              toolId: { type: 'string' },
              undoToken: { type: 'string' },
              mutates: { type: 'boolean' },
              plane: { type: 'string', enum: ['plane-2', 'plane-3'] },
              replay: { type: 'boolean' },
            },
          },
        },
        committedAtUnixMs: { type: 'integer' },
        replay: { type: 'boolean' },
        piiScrubbed: { type: 'boolean', const: true },
        result: {},
      },
    },
    StreamProgressFrame: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['progress', 'result', 'error'] },
        progress: {
          type: 'object',
          properties: {
            step: { type: 'string' },
            current: { type: 'number' },
            total: { type: 'number' },
            percent: { type: 'number' },
            message: { type: 'string' },
          },
        },
        receipt: { $ref: '#/components/schemas/ExecutionReceipt' },
        error: {
          type: 'object',
          properties: {
            code: { type: 'string' },
            message: { type: 'string' },
            statusCode: { type: 'integer' },
          },
        },
      },
    },
  };

  for (const tool of tools) {
    const inputSchemaName = `${tool.id}.Input`;
    const inputSchemaRef = `#/components/schemas/${escapeJsonPointerSegment(inputSchemaName)}`;
    const compiled = toToolJsonSchema(tool);
    schemas[inputSchemaName] = compiled.function.parameters;

    const compiledOutput = toOutputJsonSchema(tool);
    if (compiledOutput) {
      schemas[`${tool.id}.Output`] = compiledOutput;
    }

    paths[`${basePath}/tools/${tool.id}/dry-run`] = {
      post: {
        summary: `Dry-run preview for ${tool.id}: ${tool.summary}`,
        parameters: [
          { name: 'X-Tenant-Id', in: 'header', required: false, schema: { type: 'string' } },
          { name: 'X-Caller-Id', in: 'header', required: false, schema: { type: 'string' } },
          { name: 'X-Caller-Role', in: 'header', required: false, schema: { type: 'string', enum: ['admin', 'team', 'user', 'auditor'] } },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: inputSchemaRef },
            },
          },
        },
        responses: {
          '200': {
            description: 'Dry-run receipt with preview diff and approval token',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/DryRunReceipt' } },
            },
          },
          '400': {
            description: 'Input validation failed or tool unverified',
            content: errorContent,
          },
          '403': { description: 'RBAC denied', content: errorContent },
          '404': { description: 'Tool not found', content: errorContent },
          '413': {
            description: 'Payload Too Large — request body exceeds maxBodyBytes',
            content: errorContent,
          },
        },
      },
    };

    paths[`${basePath}/tools/${tool.id}/execute`] = {
      post: {
        summary: `Execute ${tool.id}: ${tool.summary}`,
        parameters: [
          {
            name: 'stream',
            in: 'query',
            required: false,
            schema: { type: 'string', enum: ['sse', 'ndjson'] },
            description: 'Optional progress streaming format (SSE text/event-stream or NDJSON application/x-ndjson)',
          },
          { name: 'X-Tenant-Id', in: 'header', required: false, schema: { type: 'string' } },
          { name: 'X-Caller-Id', in: 'header', required: false, schema: { type: 'string' } },
          { name: 'X-Caller-Role', in: 'header', required: false, schema: { type: 'string', enum: ['admin', 'team', 'user', 'auditor'] } },
          { name: 'Idempotency-Key', in: 'header', required: false, schema: { type: 'string' } },
          { name: 'X-DryRun-Approval-Token', in: 'header', required: false, schema: { type: 'string' } },
          { name: 'X-Recipient', in: 'header', required: false, schema: { type: 'string', enum: ['ai', 'human', 'mcp', 'uds'] } },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: inputSchemaRef },
            },
          },
        },
        responses: {
          '200': {
            description: 'Execution receipt (JSON) or streaming progress/result frames (SSE / NDJSON)',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/ExecutionReceipt' },
              },
              'text/event-stream': {
                schema: {
                  type: 'string',
                  description: 'Server-Sent Events stream (event: progress | result | error)',
                },
              },
              'application/x-ndjson': {
                schema: {
                  $ref: '#/components/schemas/StreamProgressFrame',
                },
              },
            },
          },
          '400': { description: 'Input validation failed', content: errorContent },
          '401': { description: 'Dry-run approval token expired', content: errorContent },
          '403': {
            description: 'RBAC denied, auditor mutation forbidden, or approval token invalid',
            content: errorContent,
          },
          '404': { description: 'Tool not found', content: errorContent },
          '409': { description: 'State drift or idempotency conflict', content: errorContent },
          '413': {
            description: 'Payload Too Large — request body exceeds maxBodyBytes',
            content: errorContent,
          },
        },
      },
    };

    paths[`${basePath}/tools/${tool.id}/undo`] = {
      post: {
        summary: `Undo ${tool.id} execution`,
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['undoToken'],
                properties: { undoToken: { type: 'string' } },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Undo successful',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/UndoResponse' } },
            },
          },
          '400': { description: 'Missing or invalid undo token', content: errorContent },
          '403': { description: 'Auditor cannot invoke undo', content: errorContent },
          '404': { description: 'Undo token not found in ledger', content: errorContent },
          '409': { description: 'Already undone', content: errorContent },
          '410': { description: 'Undo token expired', content: errorContent },
          '413': {
            description: 'Payload Too Large — request body exceeds maxBodyBytes',
            content: errorContent,
          },
          '500': { description: 'Compensation failed', content: errorContent },
        },
      },
    };
  }

  const securitySchemes: Record<string, unknown> = {
    TaacTenantHeader: {
      type: 'apiKey',
      in: 'header',
      name: 'X-Tenant-Id',
      description: 'Tenant isolation identifier (authoritative via contextFactory in production)',
    },
    TaacCallerHeader: {
      type: 'apiKey',
      in: 'header',
      name: 'X-Caller-Id',
      description: 'Authenticated caller identifier',
    },
    TaacRoleHeader: {
      type: 'apiKey',
      in: 'header',
      name: 'X-Caller-Role',
      description: 'NCA ECC-2:2024 4-tier RBAC role (admin | team | user | auditor)',
    },
    TaacDryRunToken: {
      type: 'apiKey',
      in: 'header',
      name: 'X-DryRun-Approval-Token',
      description: 'HMAC-SHA256 cryptographic precondition approval token issued by dry-run',
    },
    TaacStepUpHeader: {
      type: 'apiKey',
      in: 'header',
      name: 'X-Step-Up-Confirmed',
      description: 'Step-up confirmation header for high-risk or irreversible mutations',
    },
  };

  return {
    openapi: '3.1.0',
    info: {
      title,
      version,
      description: 'J-Tech Tools-as-a-Core (J-TaaC) — Sovereign HTTP Wire Adapter API',
    },
    security: [
      {
        TaacTenantHeader: [],
        TaacCallerHeader: [],
        TaacRoleHeader: [],
      },
    ],
    paths,
    components: {
      schemas,
      securitySchemes,
    },
  };
}

/** Alias for {@link generateOpenApiSpec} emitting an offline OpenAPI 3.1.0 specification. */
export const generateOpenApi31Spec = generateOpenApiSpec;
