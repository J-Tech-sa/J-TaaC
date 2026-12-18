// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac-ui — Types and Contract Definitions
 *
 * Headless form controller types, state interfaces, theme tokens,
 * and UI descriptor contracts.
 * 100% browser-bundler-safe. Zero node:* imports.
 */

import type {
  ToolDefinition,
  DryRunReceipt,
  ExecutionReceipt,
  RecipientSurface,
  PiiSessionVault,
  UiFieldType as CoreUiFieldType,
  UiFieldConstraints as CoreUiFieldConstraints,
  UiSelectOption as CoreUiSelectOption,
  UiFieldDescriptor as CoreUiFieldDescriptor,
  UiFormMetadata as CoreUiFormMetadata,
  UiFormDescriptor as CoreUiFormDescriptor,
  UiOutputKind as CoreUiOutputKind,
  UiOutputColumn as CoreUiOutputColumn,
  UiOutputDescriptor as CoreUiOutputDescriptor,
  BlobUploadMetadata as CoreBlobUploadMetadata,
  BlobUploadResult as CoreBlobUploadResult,
  BlobUploadPort as CoreBlobUploadPort,
  InferSchemaInput as CoreInferSchemaInput,
  InferSchemaOutput as CoreInferSchemaOutput,
  InferToolInput as CoreInferToolInput,
  InferToolOutput as CoreInferToolOutput,
  ToolIds as CoreToolIds,
  ToolInputById as CoreToolInputById,
  ToolOutputById as CoreToolOutputById,
  AnyToolMap as CoreAnyToolMap,
  DryRunChangeType as CoreDryRunChangeType,
  DryRunFieldChange as CoreDryRunFieldChange,
  ComputeDryRunFieldChangesOptions as CoreComputeDryRunFieldChangesOptions,
  DryRunFeedbackDecision as CoreDryRunFeedbackDecision,
  DryRunFieldAdjustment as CoreDryRunFieldAdjustment,
  CompileDryRunFeedbackInput as CoreCompileDryRunFeedbackInput,
  DryRunRevisionFeedback as CoreDryRunRevisionFeedback,
} from '@j-tech-sa/taac';

/** Supported UI field control types emitted by `toUiFormDescriptor()`. */
export type UiFieldType = CoreUiFieldType;

/** Numeric, step, and pattern validation constraints for a UI form field. */
export type UiFieldConstraints = CoreUiFieldConstraints;

/** Option entry rendered inside a `<select>` UI field. */
export type UiSelectOption = CoreUiSelectOption;

/** Declarative metadata describing a single Auto-UI form field, including nested and PII properties. */
export type UiFieldDescriptor = CoreUiFieldDescriptor;

/** High-level tool metadata attached to a generated UI form descriptor. */
export type UiFormMetadata = CoreUiFormMetadata;

/** Complete declarative form descriptor compiled from a J-TaaC tool definition. */
export type UiFormDescriptor = CoreUiFormDescriptor;

/** Supported layout kinds (`table`, `kv`, or `cards`) for `<ToolOutputView />`. */
export type UiOutputKind = CoreUiOutputKind;

/** Column configuration for projecting and masking structured tool output values. */
export type UiOutputColumn = CoreUiOutputColumn;

/** Declarative output rendering descriptor attached to a J-TaaC tool definition. */
export type UiOutputDescriptor = CoreUiOutputDescriptor;

/** Optional file metadata passed when uploading bytes through a `BlobUploadPort`. */
export type BlobUploadMetadata = CoreBlobUploadMetadata;

/** Content-addressed upload result containing a `blob:sha256:` handle and byte size. */
export type BlobUploadResult = CoreBlobUploadResult;

/** Browser-safe binary upload port storing file bytes out-of-band without Base64 encoding. */
export type BlobUploadPort = CoreBlobUploadPort;

/** Infers the raw input type accepted by a Standard Schema or Zod schema. */
export type InferSchemaInput<TSchema> = CoreInferSchemaInput<TSchema>;

/** Infers the parsed output type produced by a Standard Schema or Zod schema. */
export type InferSchemaOutput<TSchema> = CoreInferSchemaOutput<TSchema>;

/** Infers the typed input object of a J-TaaC `ToolDefinition`. */
export type InferToolInput<TTool> = CoreInferToolInput<TTool>;

/** Infers the typed output payload of a J-TaaC `ToolDefinition`. */
export type InferToolOutput<TTool> = CoreInferToolOutput<TTool>;

/** Extracts string literal tool IDs from a tool collection, registry, runtime, or tool map. */
export type ToolIds<TTools> = CoreToolIds<TTools>;

/** Resolves the input type for a given tool ID `K` within a tool map or registry. */
export type ToolInputById<TTools, K extends string> = CoreToolInputById<TTools, K>;

/** Resolves the output type for a given tool ID `K` within a tool map or registry. */
export type ToolOutputById<TTools, K extends string> = CoreToolOutputById<TTools, K>;

/** Generic record shape mapping tool IDs to their input, output, and mutability contracts. */
export type AnyToolMap = CoreAnyToolMap;

/** Classification of a field-level change (`added`, `modified`, or `removed`) in a dry-run diff. */
export type DryRunChangeType = CoreDryRunChangeType;

/** Structured, PDPL-aware before/after delta for a single field in a dry-run preview. */
export type DryRunFieldChange = CoreDryRunFieldChange;

/** Options controlling how `computeDryRunFieldChanges()` resolves labels and masks PII. */
export type ComputeDryRunFieldChangesOptions = CoreComputeDryRunFieldChangesOptions;

/** Human review decision (`revise` or `reject`) emitted when dismissing a dry-run preview. */
export type DryRunFeedbackDecision = CoreDryRunFeedbackDecision;

/** Per-field adjustment hint included inside a human dry-run revision feedback payload. */
export type DryRunFieldAdjustment = CoreDryRunFieldAdjustment;

/** Input parameters accepted by `compileDryRunFeedback()` to generate scrubbed revision feedback. */
export type CompileDryRunFeedbackInput = CoreCompileDryRunFeedbackInput;

/** PDPL-scrubbed human revision or rejection payload returned by `compileDryRunFeedback()`. */
export type DryRunRevisionFeedback = CoreDryRunRevisionFeedback;

export type { InferToolMap } from '@j-tech-sa/taac';
export type {
  TaacRiskBadgeStyle,
  TaacUiTheme,
  TaacPresetThemeId,
  JTechTheme,
  JTechLightTheme,
  TaacUiStylesheetOptions,
} from './theme.ts';
export {
  toUiFormDescriptor,
  computeDryRunFieldChanges,
  compileDryRunFeedback,
  scrubFreeTextPii,
  createInMemoryBlobUploadPort,
} from '@j-tech-sa/taac';

/**
 * Styling emission strategy for `@j-tech-sa/taac-ui` components.
 * - `'inline'` (default): Emits inline token styles via `resolveComponentStyleTokens()`.
 * - `'classes'`: Emits static `.taac-*` CSS classes and `data-taac-*` attributes with zero internal `style` attributes for strict CSP `style-src 'self'` compatibility.
 */
export type TaacStylingMode = 'inline' | 'classes';

/** Zero-coupling component slot props for custom input primitive overrides. */
export interface TaacInputSlotProps {
  id: string;
  name: string;
  type: 'text' | 'number' | 'date';
  value: string;
  placeholder?: string | undefined;
  disabled?: boolean | undefined;
  hasError?: boolean | undefined;
  monospace?: boolean | undefined;
  ariaDescribedBy?: string | undefined;
  min?: number | undefined;
  max?: number | undefined;
  step?: number | string | undefined;
  pattern?: string | undefined;
  onChange: (value: string) => void;
  className?: string | undefined;
  dataAttributes?: Readonly<Record<string, string | undefined>> | undefined;
  style?: Record<string, unknown> | undefined;
}

/** Zero-coupling component slot props for custom `<select>` primitive overrides. */
export interface TaacSelectSlotProps {
  id: string;
  name: string;
  value: string;
  options: readonly { value: string; label: string }[];
  placeholder: string;
  disabled?: boolean | undefined;
  hasError?: boolean | undefined;
  ariaDescribedBy?: string | undefined;
  onChange: (value: string) => void;
  className?: string | undefined;
  dataAttributes?: Readonly<Record<string, string | undefined>> | undefined;
  style?: Record<string, unknown> | undefined;
}

/** Zero-coupling component slot props for custom checkbox primitive overrides. */
export interface TaacCheckboxSlotProps {
  id: string;
  name: string;
  checked: boolean;
  label: string;
  disabled?: boolean | undefined;
  hasError?: boolean | undefined;
  ariaDescribedBy?: string | undefined;
  onChange: (checked: boolean) => void;
  className?: string | undefined;
  dataAttributes?: Readonly<Record<string, string | undefined>> | undefined;
  style?: Record<string, unknown> | undefined;
}

/** Zero-coupling component slot props for custom action button primitive overrides. */
export interface TaacButtonSlotProps {
  type: 'button' | 'submit';
  variant: 'primary' | 'secondary' | 'danger';
  label: string;
  disabled?: boolean | undefined;
  testId?: string | undefined;
  ctaRole?: 'primary' | 'secondary' | undefined;
  onClick?: ((e?: unknown) => void) | undefined;
  className?: string | undefined;
  dataAttributes?: Readonly<Record<string, string | undefined>> | undefined;
  style?: Record<string, unknown> | undefined;
}

/** Zero-coupling component slot props for custom status and risk badge primitive overrides. */
export interface TaacBadgeSlotProps {
  label: string;
  tone?: 'info' | 'success' | 'warning' | 'danger' | undefined;
  testId?: string | undefined;
  className?: string | undefined;
  dataAttributes?: Readonly<Record<string, string | undefined>> | undefined;
  style?: Record<string, unknown> | undefined;
}

/** Zero-coupling component slot props for custom surface card container overrides. */
export interface TaacCardSlotProps {
  children: any;
  testId?: string | undefined;
  dir?: 'ltr' | 'rtl' | undefined;
  className?: string | undefined;
  dataAttributes?: Readonly<Record<string, string | undefined>> | undefined;
  style?: Record<string, unknown> | undefined;
}

/** Zero-coupling component slot map (`0` runtime dependency on external design-system packages). */
export interface TaacComponentSlots<TNode = any> {
  Input?: ((props: TaacInputSlotProps) => TNode) | undefined;
  Select?: ((props: TaacSelectSlotProps) => TNode) | undefined;
  Checkbox?: ((props: TaacCheckboxSlotProps) => TNode) | undefined;
  Button?: ((props: TaacButtonSlotProps) => TNode) | undefined;
  Badge?: ((props: TaacBadgeSlotProps) => TNode) | undefined;
  Card?: ((props: TaacCardSlotProps) => TNode) | undefined;
}

/** Status states of the ToolFormController state machine */
export type ToolFormStatus =
  | 'idle'
  | 'validating'
  | 'dry_running'
  | 'preview'
  | 'executing'
  | 'executed'
  | 'undoing'
  | 'undone'
  | 'error';

/** Reactive state container exposed by ToolFormController */
export interface ToolFormState<TValues = Record<string, unknown>, TOutput = unknown> {
  status: ToolFormStatus;
  values: TValues;
  errors: Record<string, string[]>;
  isValid: boolean;
  isDirty: boolean;
  dryRunDiff: DryRunReceipt | null;
  executionReceipt: ExecutionReceipt<TOutput> | null;
  errorMessage: string | null;
}

/** Client runtime bridge for executing dryRun, execute, and undo */
export interface ToolRuntimeClient<TValues = any, TOutput = any, TToolId extends string = any> {
  dryRun(
    toolId: TToolId,
    input: TValues,
    options?: { recipient?: 'human' | 'ai' | 'mcp' | 'uds' | undefined } | undefined
  ): Promise<DryRunReceipt | (Omit<Partial<DryRunReceipt>, 'diff'> & { diff?: unknown })>;
  execute(
    toolId: TToolId,
    input: TValues,
    options?: {
      dryRunApprovalToken?: string | undefined;
      recipient?: 'human' | 'ai' | 'mcp' | 'uds' | undefined;
      idempotencyKey?: string | undefined;
    } | undefined
  ): Promise<
    | ExecutionReceipt<TOutput>
    | (Partial<ExecutionReceipt<TOutput>> & Record<string, unknown>)
  >;
  undo(
    undoToken: string,
    options?: {
      toolId?: string | undefined;
      recipient?: 'human' | 'ai' | 'mcp' | 'uds' | undefined;
    } | undefined
  ): Promise<unknown>;
}

/** Options passed to ToolFormController.rejectPreview() */
export interface RejectPreviewOptions {
  readonly decision?: DryRunFeedbackDecision | undefined;
  readonly reason?: string | undefined;
  readonly adjustments?: readonly DryRunFieldAdjustment[] | undefined;
  readonly recipient?: RecipientSurface | undefined;
  readonly vault?: PiiSessionVault | undefined;
}

/** Options provided when constructing a ToolFormController */
export interface ToolFormControllerOptions<
  TValues = Record<string, unknown>,
  TOutput = unknown
> {
  tool: ToolDefinition<any, TOutput, any, any>;
  runtime: ToolRuntimeClient<any, any, any>;
  blobUpload?: BlobUploadPort | undefined;
  initialValues?: Partial<TValues> | undefined;
  onDryRun?: ((diff: DryRunReceipt) => void) | undefined;
  onReturnToEdit?: ((values: TValues) => void) | undefined;
  onRejectPreview?: ((feedback: DryRunRevisionFeedback) => void) | undefined;
  onExecute?: ((receipt: ExecutionReceipt<TOutput>) => void) | undefined;
  onUndo?: ((result: unknown) => void) | undefined;
  onError?: ((error: Error) => void) | undefined;
}

/** Subscriber listener callback */
export type ToolFormSubscriber<TValues = Record<string, unknown>, TOutput = unknown> = (
  state: ToolFormState<TValues, TOutput>
) => void;
