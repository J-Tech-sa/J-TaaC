// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac-mcp — Sovereign `taac://` MCP Resource Registry
 *
 * Exposes read-only MCP Resources (`taac://catalog`, `taac://policies`,
 * and `taac://tools/{toolId}`) enforcing 4-tier RBAC visibility.
 */

import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import {
  TaacError,
  toCompactCatalog,
  toZoneBHydrationSchema,
  isRoleAuthorized,
  scrubErrorForVault,
  scrubCredentialsFromError,
  type PiiSessionVault,
  type Runtime,
} from '@j-tech-sa/taac';
import type { McpAdapterOptions, McpResolvedContext } from './types.ts';
import { buildToolContext, getScopedMcpCredentials } from './tools.ts';

/** Canonical MCP Resource URI for the RBAC-filtered Zone A compact tool catalog (`'taac://catalog'`). */
export const TAAC_CATALOG_RESOURCE_URI = 'taac://catalog';
/** Canonical MCP Resource URI for the active NCA ECC-2:2024 RBAC and reversibility policy matrix (`'taac://policies'`). */
export const TAAC_POLICIES_RESOURCE_URI = 'taac://policies';
/** Canonical MCP Resource Template URI for hydrating a tool's Zone B JSON Schema (`'taac://tools/{toolId}'`). */
export const TAAC_TOOL_TEMPLATE_URI = 'taac://tools/{toolId}';
const TAAC_TOOL_URI_PREFIX = 'taac://tools/';

async function runWithResourceContext<T>(
  runtime: Runtime<any>,
  options: McpAdapterOptions | undefined,
  vault: PiiSessionVault | undefined,
  fn: (context: McpResolvedContext) => Promise<T>
): Promise<T> {
  let resolvedTenantId = options?.defaultTenantId;
  let resolvedCreds = getScopedMcpCredentials(options);
  try {
    const context = await buildToolContext(runtime, options, {}, undefined, false, (tid, creds) => {
      resolvedTenantId = tid ?? resolvedTenantId;
      resolvedCreds = creds ?? resolvedCreds;
    });
    resolvedTenantId = context.tenantId;
    resolvedCreds = context.callerCredentials ?? resolvedCreds;
    return await fn(context);
  } catch (err: unknown) {
    const piiSafe = vault ? scrubErrorForVault(err, vault, 'mcp', resolvedTenantId) : err;
    throw scrubCredentialsFromError(piiSafe, resolvedCreds);
  }
}

/**
 * Registers RBAC-filtered `taac://catalog`, `taac://policies`, and `taac://tools/{toolId}`
 * MCP Resource and ResourceTemplate handlers onto an `@modelcontextprotocol/sdk` `Server`.
 */
export function registerMcpResources(
  server: Server,
  runtime: Runtime<any>,
  options?: McpAdapterOptions,
  piiVault?: PiiSessionVault
): void {
  const vault = piiVault ?? options?.piiVault ?? runtime.piiVault;

  server.setRequestHandler(ListResourcesRequestSchema, async () =>
    runWithResourceContext(runtime, options, vault, async (context) => {
      const authorizedTools = (runtime.registry?.listTools() ?? []).filter((t) =>
        isRoleAuthorized(context.callerRole, t.policy?.minRole ?? 'user', false)
      );

      return {
        resources: [
          {
            uri: TAAC_CATALOG_RESOURCE_URI,
            name: 'taac-catalog',
            title: 'J-TaaC Zone A Compact Tool Catalog',
            description: 'Compact Zone A tool index (<= 15 tokens/tool) authorized for the active caller.',
            mimeType: 'text/plain',
          },
          {
            uri: TAAC_POLICIES_RESOURCE_URI,
            name: 'taac-policies',
            title: 'J-TaaC Active Policy Matrix',
            description: 'Active NCA ECC-2:2024 4-tier RBAC, reversibility, and step-up policy descriptors.',
            mimeType: 'application/json',
          },
          ...authorizedTools.map((tool) => ({
            uri: `${TAAC_TOOL_URI_PREFIX}${encodeURIComponent(tool.id)}`,
            name: tool.id,
            title: tool.id,
            description: tool.summaryAr ? `${tool.summary} (${tool.summaryAr})` : tool.summary,
            mimeType: 'application/schema+json',
          })),
        ],
      };
    })
  );

  server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => ({
    resourceTemplates: [
      {
        uriTemplate: TAAC_TOOL_TEMPLATE_URI,
        name: 'taac-tool-schema',
        title: 'J-TaaC Zone B Tool Schema',
        description: 'Hydrates draft-2020-12 input/output JSON Schema and policy contract for a tool.',
        mimeType: 'application/schema+json',
      },
    ],
  }));

  server.setRequestHandler(ReadResourceRequestSchema, async (request) =>
    runWithResourceContext(runtime, options, vault, async (context) => {
      const uri = request.params.uri;

      if (uri === TAAC_CATALOG_RESOURCE_URI || uri === 'taac://catalog/zone-a') {
        const authorizedTools = (runtime.registry?.listTools() ?? []).filter((t) =>
          isRoleAuthorized(context.callerRole, t.policy?.minRole ?? 'user', t.mutates)
        );
        return {
          contents: [
            {
              uri,
              mimeType: 'text/plain',
              text: toCompactCatalog(authorizedTools),
            },
          ],
        };
      }

      if (uri === TAAC_POLICIES_RESOURCE_URI) {
        const authorizedTools = (runtime.registry?.listTools() ?? []).filter((t) =>
          isRoleAuthorized(context.callerRole, t.policy?.minRole ?? 'user', false)
        );
        const payload = {
          callerRole: context.callerRole,
          tenantId: context.tenantId,
          rbacHierarchy: ['admin', 'team', 'user', 'auditor'],
          auditorReadOnly: true,
          tools: authorizedTools.map((t) => {
            const irrev = t.irreversibleReason ?? t.policy?.irreversibleReason;
            const stepUp =
              t.policy?.requiresStepUp ?? (t as { requiresStepUp?: unknown }).requiresStepUp;
            return {
              id: t.id,
              mutates: t.mutates,
              minRole: t.policy?.minRole ?? 'user',
              requiresDryRun: t.mutates ? Boolean(t.policy?.requireDryRunBeforeExecute) : false,
              requiresStepUp: Boolean(stepUp),
              reversible: !t.mutates || (typeof t.undo === 'function' && !irrev),
              ...(irrev ? { irreversibleReason: irrev } : {}),
            };
          }),
        };
        return {
          contents: [
            {
              uri,
              mimeType: 'application/json',
              text: JSON.stringify(payload, null, 2),
            },
          ],
        };
      }

      if (uri.startsWith(TAAC_TOOL_URI_PREFIX)) {
        let rawToolId: string;
        try {
          rawToolId = decodeURIComponent(uri.slice(TAAC_TOOL_URI_PREFIX.length));
        } catch (decodeErr: unknown) {
          if (decodeErr instanceof URIError) {
            throw TaacError.inputValidationFailed('Invalid percent-encoded MCP tool resource URI');
          }
          throw decodeErr;
        }
        if (!rawToolId) throw TaacError.toolNotFound('Tool resource URI requires a toolId');
        const tool = runtime.registry?.getTool(rawToolId);
        if (!tool) throw TaacError.toolNotFound(rawToolId);
        if (!isRoleAuthorized(context.callerRole, tool.policy?.minRole ?? 'user', false)) {
          throw TaacError.rbacDenied(`Role '${context.callerRole}' is not authorized to read '${tool.id}'`);
        }
        return {
          contents: [
            {
              uri,
              mimeType: 'application/schema+json',
              text: JSON.stringify(toZoneBHydrationSchema(tool), null, 2),
            },
          ],
        };
      }

      throw TaacError.toolNotFound(`Unknown MCP resource URI: ${uri}`);
    })
  );
}
