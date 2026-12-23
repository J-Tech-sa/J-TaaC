// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac — J-Tech Tools-as-a-Core (Isomorphic Core)
 *
 * 100% browser-bundler-safe entrypoint.
 * Zero node:* imports.
 */

export {
  /** Re-exported Zod v4 schema builder and type namespace (`z.infer`, `z.object`, etc.). */
  z,
} from 'zod';

export {
  ROLE_RANKS,
  definePort,
  defineTool,
  BLOB_HANDLE_REGEX,
  isValidBlobHandle,
  formatBlobHandle,
  DEFAULT_MAX_BLOB_BYTES,
  DEFAULT_MAX_TOTAL_BLOB_BYTES,
  createInMemoryBlobUploadPort,
} from './types.ts';
export type {
  Role,
  ExecutionPlane,
  RecipientSurface,
  ToolReversibility,
  ToolPolicy,
  PortContract,
  GoldenTest,
  ToolProgressEvent,
  BlobUploadMetadata,
  BlobUploadResult,
  BlobUploadPort,
  UiOutputKind,
  UiOutputColumn,
  UiOutputDescriptor,
  TelemetrySpan,
  TelemetryPort,
  ParsedTraceparent,
  ExecutionEventPhase,
  ExecutionEvent,
  ExecutionEventHandler,
  ToolContext,
  ToolResult,
  DryRunBlastRadius,
  DryRunReceipt,
  ExecutionReceipt,
  ToolDefinition,
  InferSchemaOutput,
  InferSchemaInput,
  InferToolInput,
  InferToolOutput,
  ToolContractEntry,
  AnyToolMap,
  InferToolMap,
  ToolIds,
  ToolInputById,
  ToolOutputById,
  InMemoryBlobUploadPortOptions,
} from './types.ts';

export { TAAC_ERROR_CODES, TaacError } from './errors.ts';
export type { TaacErrorCode } from './errors.ts';

export { canonicalizeJson } from './jcs.ts';

export type { CryptoProvider, DryRunApprovalPayload } from './crypto/types.ts';

export { generateCsprngHex, WebCryptoProvider } from './crypto/web.ts';

export {
  createCanonicalStateHasher,
  computeInputHash,
  createDryRunApprovalToken,
  verifyDryRunApprovalToken,
} from './crypto/token.ts';
export type { CanonicalStateHasherOptions, VerifyDryRunTokenExpected } from './crypto/token.ts';

export type { UndoRecordStatus, UndoStatus, UndoRecord, UndoLedger } from './ledger/types.ts';

export { DEFAULT_IN_MEMORY_LEDGER_MAX_RECORDS, InMemoryUndoLedger } from './ledger/memory.ts';
export type { InMemoryUndoLedgerOptions } from './ledger/memory.ts';

export { ROLE_HIERARCHY, isRoleAuthorized, checkRbac } from './policy/rbac.ts';

export {
  PII_METADATA_SYMBOL,
  pii,
  DEFAULT_PII_VAULT_MAX_ENTRIES,
  DEFAULT_PII_VAULT_TTL_MS,
  createInMemoryPiiVaultStore,
  PiiSessionVault,
  extractPiiFieldPaths,
  extractPiiPaths,
  collectPiiHandlesFromValue,
  toAsciiDigits,
  CYBER_INDICATOR_PII_PATTERNS,
  scrubFreeTextPii,
  detokenizeInbound,
  registerInboundPii,
  restoreTokensInRam,
  scrubForLedger,
  projectOutboundForRecipient,
  tokenizeOutbound,
  scrubErrorForVault,
} from './policy/pdpl.ts';
export type {
  PiiCategory,
  PiiRedaction,
  PiiOptions,
  PiiPathCycle,
  PiiFieldRule,
  PiiVaultStoreEntry,
  PiiVaultStorePort,
  PiiSessionVaultOptions,
  FreeTextPiiPattern,
  ScrubFreeTextPiiOptions,
} from './policy/pdpl.ts';

export {
  CALLER_CREDENTIALS_SYMBOL,
  DEFAULT_ALLOWED_CREDENTIAL_HEADERS,
  isForbiddenCredentialHeader,
  createCallerCredentialsPort,
  isCallerCredentialsPort,
  extractCallerCredentialsFromHeaders,
  collectCredentialSecrets,
  scrubCredentialsFromString,
  stripCallerCredentialsDeep,
  scrubCredentialsFromError,
} from './policy/credentials.ts';
export type {
  CallerCredentialsSnapshot,
  CreateCallerCredentialsOptions,
  ToOutboundHeadersOptions,
  ExtractCallerCredentialsOptions,
  CallerCredentialsPort,
  CredentialScrubSource,
} from './policy/credentials.ts';

export {
  VALID_ROLES,
  VALID_RECIPIENTS,
  CLAIM_KEYS,
  ATTESTATION_KEYS,
  STRIPPED_CLAIM_KEYS,
  ENVELOPE_KEYS,
  generateCsprngId,
  getDeclaredInputKeys,
  stripUnverifiedClaimKeys,
  parseSingleClaim,
  enforceClaim,
  parseBooleanClaim,
  enforceBooleanClaim,
  scrubDryRunReceipt,
  authorizeAdapterUndo,
} from './policy/claims.ts';
export type { ClaimKey, AttestationKey } from './policy/claims.ts';

export { validateStandardOrZodSchema, ToolRegistry, createRegistry } from './engine/registry.ts';
export type { ToolRegistryOptions } from './engine/registry.ts';

export {
  MAX_ZONE_A_CATALOG_TOKENS,
  MAX_ZONE_B_HYDRATION_TOKENS,
  DEFAULT_THOUGHT_TRIGGERS,
  estimateTokenCount,
  toToolJsonSchema,
  toOutputJsonSchema,
  toStrictOpenAiToolSchema,
  toCompactCatalogEntry,
  blobHandleSchema,
  blobField,
  toCompactCatalog,
  toZoneBHydrationSchema,
} from './engine/schema.ts';
export type {
  LlamaServerFunction,
  LlamaServerToolSchema,
  SchemaCompilerOptions,
} from './engine/schema.ts';

export {
  DEFAULT_FILTERED_ZONE_A_MAX_TOKENS,
  DEFAULT_FILTERED_TOP_K,
  rankCatalogTools,
  toFilteredCompactCatalog,
} from './engine/ranker.ts';
export type { CatalogRankOptions, RankedToolMatch, FilteredCatalogResult } from './engine/ranker.ts';

export {
  TRANSACTION_GROUP_TOOL_ID,
  GROUP_UNDO_TOKEN_PREFIX,
  isTransactionGroupUndoPayload,
  TransactionScope,
  executeWithTransaction,
} from './engine/transaction.ts';
export type {
  TransactionStatus,
  TransactionStepRecord,
  TransactionGroupUndoPayload,
  TransactionOptions,
  TransactionCommitReceipt,
  TransactionBatchStep,
  TypedTransactionBatchStep,
} from './engine/transaction.ts';

export {
  isValidTraceId,
  generateTraceId,
  parseTraceparent,
  resolveTraceContext,
  createSafeTelemetryRecorder,
  observeBlockedExecution,
} from './engine/telemetry.ts';
export type {
  TraceContextSource,
  ResolvedTraceContext,
  SafeTelemetrySpan,
  SafeTelemetryRecorder,
  ObserveBlockedExecutionSource,
  ObserveBlockedExecutionParams,
} from './engine/telemetry.ts';

export {
  AUTHORITATIVE_COMPUTE_STATE_HASH_SYMBOL,
  markAuthoritativeComputeStateHash,
  hasAuthoritativeComputeStateHash,
  mergePortObjects,
  dryRunTool,
  executeTool,
  undoTool,
  Runtime,
  createRuntime,
} from './engine/execution.ts';
export type {
  ExecutionOptions,
  DryRunOptions,
  UndoOptions,
  ExtendedToolContext,
  RuntimeOptions,
} from './engine/execution.ts';

export { introspectField, toUiFormDescriptor } from './engine/form.ts';
export type {
  UiFieldType,
  UiFieldConstraints,
  UiSelectOption,
  UiUnionBranchDescriptor,
  UiFieldDescriptor,
  UiFormMetadata,
  UiFormDescriptor,
} from './engine/form.ts';

export { computeDryRunFieldChanges, compileDryRunFeedback } from './engine/review.ts';
export type {
  DryRunChangeType,
  DryRunFieldChange,
  ComputeDryRunFieldChangesOptions,
  DryRunFeedbackDecision,
  DryRunFieldAdjustment,
  CompileDryRunFeedbackInput,
  DryRunRevisionFeedback,
} from './engine/review.ts';
