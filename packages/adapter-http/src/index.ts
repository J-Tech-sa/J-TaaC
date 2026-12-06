// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac-http — J-Tech Tools-as-a-Core (HTTP / REST & OpenAPI 3.1 Wire Adapter)
 *
 * Exposes thin MIT wire seam over Hono and self-contained OpenAPI 3.1 generator.
 */

export { createHttpAdapter } from './adapter.ts';
export { createTaacClient } from './client.ts';
export { createErrorHandler } from './errors.ts';
export { generateOpenApiSpec, generateOpenApi31Spec } from './openapi.ts';
export { inferOpenApiPiiCategory, parseOpenApiToToolDrafts } from './openapi-parser.ts';
export {
  DEFAULT_PROXY_ALLOWED_HOSTS,
  REST_PROXY_PORT,
  validateProxyTargetUrl,
  createRestProxyPort,
  defineHttpProxyTool,
} from './proxy.ts';
export { DEFAULT_MAX_HTTP_BODY_BYTES } from './context.ts';

export type {
  HttpRecipient,
  HttpContextOverrides,
  ForwardCallerCredentialsOptions,
  HttpAdapterOptions,
  ClientRequestOptions,
  ExecuteOptions,
  ExecuteStreamOptions,
  TransactionClientOptions,
  TaacClientOptions,
  CatalogToolSummary,
  CatalogQueryOptions,
  CatalogResponse,
  UndoResponse,
  HttpErrorPayload,
  TaacHttpClientCommon,
  TypedTaacHttpClient,
  UntypedTaacHttpClient,
  TaacHttpClient,
} from './types.ts';
export type { HttpErrorHandlerOptions } from './errors.ts';
export type { HttpStreamMode } from './streaming.ts';
export type {
  HttpProxyMethod,
  ValidateProxyTargetUrlOptions,
  ValidatedProxyTargetUrl,
  RestProxyRequest,
  RestProxyResponse,
  RestProxyPort,
  RestProxyPortOptions,
  HttpProxyToolConfig,
} from './proxy.ts';
export type {
  OpenApiDraftField,
  OpenApiToolDraft,
  ParseOpenApiOptions,
} from './openapi-parser.ts';
