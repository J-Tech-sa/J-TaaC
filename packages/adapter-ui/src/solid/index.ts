// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac-ui/solid — 70/20/10 SolidJS UI Adapter
 *
 * Sovereign human auto-UI components for SolidJS:
 * - <ToolActionForm />: Bilingual form with inline validation and PDPL masking
 * - <DryRunDiffCard />: Preview diff with risk badge and single confirm CTA
 * - <ExecutionReceiptBar />: Cryptographic receipt bar with 1-click Undo
 * - <ToolActionFlow />: Single-focus 3-step state container (Input -> Preview -> Receipt)
 *
 * 100% browser-bundler-safe. Zero node:* imports. Zero external CDN calls.
 */

export {
  toUiFormDescriptor,
  computeDryRunFieldChanges,
  compileDryRunFeedback,
  scrubFreeTextPii,
  createInMemoryBlobUploadPort,
} from '../types.ts';
export type {
  UiFieldType,
  UiFieldConstraints,
  UiSelectOption,
  UiFieldDescriptor,
  UiFormMetadata,
  UiFormDescriptor,
  UiOutputKind,
  UiOutputColumn,
  UiOutputDescriptor,
  BlobUploadMetadata,
  BlobUploadResult,
  BlobUploadPort,
  InferSchemaInput,
  InferSchemaOutput,
  InferToolInput,
  InferToolOutput,
  InferToolMap,
  ToolIds,
  ToolInputById,
  ToolOutputById,
  AnyToolMap,
  DryRunChangeType,
  DryRunFieldChange,
  ComputeDryRunFieldChangesOptions,
  DryRunFeedbackDecision,
  DryRunFieldAdjustment,
  CompileDryRunFeedbackInput,
  DryRunRevisionFeedback,
  TaacInputSlotProps,
  TaacSelectSlotProps,
  TaacCheckboxSlotProps,
  TaacButtonSlotProps,
  TaacBadgeSlotProps,
  TaacCardSlotProps,
  TaacComponentSlots,
  TaacStylingMode,
  ToolFormStatus,
  ToolFormState,
  ToolRuntimeClient,
  RejectPreviewOptions,
  ToolFormControllerOptions,
  ToolFormSubscriber,
} from '../types.ts';
export {
  NEUTRAL_THEME,
  NEUTRAL_DARK_THEME,
  JTECH_THEME,
  JTECH_LIGHT_THEME,
  DEFAULT_TAAC_THEME,
  PRESET_THEMES,
  DEFAULT_TAAC_CSS_VARS,
  JTECH_CSS_VARS,
  sanitizeCssTokenValue,
  toTaacThemeCssVars,
  TAAC_UI_COMPONENT_CSS,
  toTaacUiStylesheet,
  resolveComponentStyleTokens,
} from '../theme.ts';
export type {
  TaacRiskBadgeStyle,
  TaacUiTheme,
  TaacPresetThemeId,
  JTechTheme,
  JTechLightTheme,
  TaacComponentStyleTokens,
  TaacUiStylesheetOptions,
} from '../theme.ts';
export {
  maskPii,
  maskSaudiNationalId,
  maskSaudiIban,
  maskPhone,
  maskEmail,
  maskCreditCard,
} from '../mask.ts';
export {
  ToolFormController,
  createToolFormController,
} from '../headless/controller.ts';
export {
  createEmptyArrayItem,
  getFieldErrors,
  collectLookupFields,
  loadFieldLookupOptions,
  sanitizeBlobFilename,
  parseCheckboxBoolean,
  uploadFieldBlob,
  sanitizeUiErrorMessage,
  maskFreeTextForUi,
  maskDiffPayloadForDisplay,
  formatReceiptTimestamp,
  formatOutputCell,
  extractOutputRows,
  resolveOutputColumns,
  createTypedToolFormController,
} from '../headless/helpers.ts';
export { ToolActionForm } from './ToolActionForm.tsx';
export type { ToolActionFormProps } from './ToolActionForm.tsx';
export { DryRunDiffCard } from './DryRunDiffCard.tsx';
export type { DryRunDiffCardProps } from './DryRunDiffCard.tsx';
export { ExecutionReceiptBar } from './ExecutionReceiptBar.tsx';
export type { ExecutionReceiptBarProps } from './ExecutionReceiptBar.tsx';
export { ToolOutputView } from './ToolOutputView.tsx';
export type { ToolOutputViewProps } from './ToolOutputView.tsx';
export { ToolActionFlow } from './ToolActionFlow.tsx';
export type { ToolActionFlowProps } from './ToolActionFlow.tsx';
