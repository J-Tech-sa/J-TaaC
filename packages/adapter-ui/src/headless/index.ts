// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac-ui/headless — Framework-Neutral Headless Form Engine & Helpers
 *
 * 100% browser-bundler-safe. Zero node:* imports. Zero React or SolidJS imports.
 */

// 1. Core Types, Contracts & Descriptors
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

// 2. 70/20/10 Design Tokens & CSS Custom Properties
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

// 3. Saudi PDPL Article 29 Human UI Masking Utilities
export {
  maskPii,
  maskSaudiNationalId,
  maskSaudiIban,
  maskPhone,
  maskEmail,
  maskCreditCard,
} from '../mask.ts';

// 4. Headless Form Controller & Curated Public Helpers
export {
  ToolFormController,
  createToolFormController,
} from './controller.ts';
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
} from './helpers.ts';
