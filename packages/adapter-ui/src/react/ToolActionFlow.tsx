'use client';
// SPDX-License-Identifier: Apache-2.0

/**
 * @j-tech-sa/taac-ui — React ToolActionFlow Container
 *
 * Single-Focus container uniting Form, Diff, and Receipt into the sequential
 * 3-step state progression:
 * 1. Input: <ToolActionForm />
 * 2. Preview: <DryRunDiffCard />
 * 3. Receipt: <ExecutionReceiptBar />
 *
 * Single-focus flow: Only 1 step is active and visible at any time.
 * Pointer-first interaction: 0 global keydown listeners, 0 <kbd> tags.
 * Bilingual Support: English / Arabic with RTL layout.
 *
 * 100% browser-bundler-safe. Zero node:* imports.
 */

import React, { useSyncExternalStore } from 'react';
import type { ExecutionReceipt } from '@j-tech-sa/taac';
import type {
  UiFormDescriptor,
  TaacUiTheme,
  TaacComponentSlots,
  TaacStylingMode,
  BlobUploadPort,
} from '../types.ts';
import { resolveComponentStyleTokens } from '../theme.ts';
import type { ToolFormController } from '../headless/controller.ts';
import { joinTaacClasses, syncSlotTestId } from '../headless/helpers.ts';
import { ToolActionForm } from './ToolActionForm.tsx';
import { DryRunDiffCard } from './DryRunDiffCard.tsx';
import { ExecutionReceiptBar } from './ExecutionReceiptBar.tsx';
import { ToolOutputView } from './ToolOutputView.tsx';

/** Props accepted by the React `<ToolActionFlow />` component. */
export interface ToolActionFlowProps<
  TValues extends Record<string, any> = any,
  TOutput = any
> {
  controller: ToolFormController<TValues, TOutput>;
  descriptor: UiFormDescriptor;
  locale?: 'en' | 'ar' | undefined;
  dir?: 'ltr' | 'rtl' | undefined;
  theme?: TaacUiTheme | undefined;
  components?: TaacComponentSlots<React.ReactNode> | undefined;
  blobUpload?: BlobUploadPort | undefined;
  compact?: boolean | undefined;
  loading?: boolean | undefined;
  disabled?: boolean | undefined;
  onComplete?: ((receipt: ExecutionReceipt<TOutput>) => void) | undefined;
  onReturnToEdit?: ((values: TValues) => void) | undefined;
  onReset?: (() => void) | undefined;
  stylingMode?: TaacStylingMode | undefined;
  className?: string | undefined;
  style?: React.CSSProperties | undefined;
}

/**
 * Single-focus 3-step React container uniting `<ToolActionForm />`,
 * `<DryRunDiffCard />`, `<ExecutionReceiptBar />`, and `<ToolOutputView />`.
 */
export function ToolActionFlow<
  TValues extends Record<string, any> = any,
  TOutput = any
>({
  controller,
  descriptor,
  locale = 'en',
  dir,
  theme,
  components,
  blobUpload,
  compact = false,
  loading = false,
  disabled = false,
  onComplete,
  onReturnToEdit,
  onReset,
  stylingMode = 'inline',
  className,
  style,
}: ToolActionFlowProps<TValues, TOutput>): React.ReactElement {
  const state = useSyncExternalStore(
    (onStoreChange) => controller.subscribe(onStoreChange),
    () => controller.state,
    () => controller.state
  );

  const isAr = locale === 'ar';
  const resolvedDir = dir ?? (isAr ? 'rtl' : 'ltr');
  const isClasses = stylingMode === 'classes';
  const tok = resolveComponentStyleTokens(theme);

  // Determine current active step (1: Input, 2: Preview, 3: Receipt)
  const isReceipt =
    state.status === 'executed' ||
    state.status === 'undoing' ||
    state.status === 'undone';

  const isPreview =
    !isReceipt &&
    (state.status === 'preview' ||
      ((state.status === 'executing' || state.status === 'validating') && Boolean(state.dryRunDiff)));

  const currentStep = isReceipt ? 3 : isPreview ? 2 : 1;

  const steps = [
    { num: 1, labelEn: '1. Input', labelAr: '١. المدخلات' },
    { num: 2, labelEn: '2. Preview', labelAr: '٢. المعاينة' },
    { num: 3, labelEn: '3. Receipt', labelAr: '٣. الإيصال' },
  ];

  return (
    <div
      data-testid="tool-action-flow"
      data-taac-part="action-flow"
      data-taac-compact={compact ? 'true' : undefined}
      dir={resolvedDir}
      className={joinTaacClasses('taac-action-flow', className)}
      style={
        isClasses
          ? style
          : {
              ...(tok.rootCssVarOverrides as React.CSSProperties),
              background: tok.bg,
              borderRadius: tok.radius,
              padding: '24px',
              fontFamily: tok.fontUi,
              color: tok.textPrimary,
              direction: resolvedDir,
              boxSizing: 'border-box',
              maxWidth: '720px',
              margin: '0 auto',
              ...style,
            }
      }
    >
      {/* 3-Step Sequential Progress Indicator */}
      <div
        data-testid="flow-stepper"
        data-taac-part="flow-steps"
        className="taac-flow-steps"
        style={
          isClasses
            ? undefined
            : {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: '24px',
                paddingBottom: '16px',
                borderBottom: `1px solid ${tok.border}`,
              }
        }
      >
        {steps.map((s, idx) => {
          const isActive = s.num === currentStep;
          const isCompleted = s.num < currentStep;
          const stepState = isActive ? 'active' : isCompleted ? 'completed' : 'pending';
          const connectorState = currentStep > s.num ? 'completed' : 'pending';

          return (
            <React.Fragment key={s.num}>
              <div
                data-testid={`step-${s.num}`}
                data-taac-part="flow-step"
                data-taac-step-state={stepState}
                className="taac-flow-step"
                style={
                  isClasses
                    ? undefined
                    : {
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                      }
                }
              >
                <div
                  data-taac-part="flow-step-circle"
                  data-taac-step-state={stepState}
                  className="taac-flow-step-circle"
                  style={
                    isClasses
                      ? undefined
                      : {
                          width: '24px',
                          height: '24px',
                          borderRadius: '50%',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontSize: '12px',
                          fontWeight: 700,
                          background: isActive
                            ? tok.accent
                            : isCompleted
                            ? tok.accentSubtle
                            : tok.bgSubtle,
                          color: isActive
                            ? tok.accentFg
                            : isCompleted
                            ? tok.textPrimary
                            : tok.textMuted,
                          border: `1px solid ${
                            isActive || isCompleted ? tok.accent : tok.border
                          }`,
                        }
                  }
                >
                  {s.num}
                </div>
                <span
                  data-taac-part="flow-step-label"
                  data-taac-step-state={stepState}
                  className="taac-flow-step-label"
                  style={
                    isClasses
                      ? undefined
                      : {
                          fontSize: '13px',
                          fontWeight: isActive ? 700 : 500,
                          color: isActive
                            ? tok.textPrimary
                            : isCompleted
                            ? tok.textSecondary
                            : tok.textMuted,
                        }
                  }
                >
                  {isAr ? s.labelAr : s.labelEn}
                </span>
              </div>

              {idx < steps.length - 1 && (
                <div
                  data-taac-part="flow-step-connector"
                  data-taac-step-state={connectorState}
                  className="taac-flow-step-connector"
                  style={
                    isClasses
                      ? undefined
                      : {
                          flex: '1',
                          height: '2px',
                          margin: '0 12px',
                          background:
                            currentStep > s.num ? tok.accent : tok.border,
                        }
                  }
                />
              )}
            </React.Fragment>
          );
        })}
      </div>

      {/* Sequential Flow: Single Focus Step Display */}
      {currentStep === 1 && (
        <ToolActionForm
          controller={controller}
          descriptor={descriptor}
          locale={locale}
          dir={resolvedDir}
          theme={theme}
          stylingMode={stylingMode}
          components={components}
          blobUpload={blobUpload}
          disabled={disabled}
          onSubmit={() => {
            if (!descriptor.mutates && controller.state.executionReceipt) {
              onComplete?.(controller.state.executionReceipt);
            }
          }}
        />
      )}

      {currentStep === 2 && (
        <DryRunDiffCard
          controller={controller}
          descriptor={descriptor}
          diff={state.dryRunDiff}
          locale={locale}
          dir={resolvedDir}
          theme={theme}
          stylingMode={stylingMode}
          components={components}
          compact={compact}
          loading={loading}
          disabled={disabled}
          onConfirm={() => {
            if (controller.state.executionReceipt) {
              onComplete?.(controller.state.executionReceipt);
            }
          }}
          onCancel={() => {
            onReturnToEdit?.(controller.state.values);
          }}
        />
      )}

      {currentStep === 3 && (
        <div
          className="taac-flow-step-panel"
          data-taac-part="flow-step-panel"
          style={isClasses ? undefined : { display: 'flex', flexDirection: 'column', gap: '16px' }}
        >
          <ExecutionReceiptBar
            controller={controller}
            descriptor={descriptor}
            receipt={state.executionReceipt}
            locale={locale}
            dir={resolvedDir}
            theme={theme}
            stylingMode={stylingMode}
            components={components}
            compact={compact}
            loading={loading}
            disabled={disabled}
          />

          {descriptor.outputDescriptor && state.executionReceipt?.data !== undefined && (
            <ToolOutputView
              descriptor={descriptor.outputDescriptor}
              data={state.executionReceipt.data}
              locale={locale}
              dir={resolvedDir}
              theme={theme}
              stylingMode={stylingMode}
              components={components}
            />
          )}

          {/* Action to Start a New Invocation */}
          <div
            className="taac-actions-row taac-flow-reset-row"
            data-taac-part="flow-reset-row"
            style={isClasses ? undefined : { textAlign: 'end' }}
          >
            {components?.Button ? (
              <span
                ref={(el) => syncSlotTestId(el, 'flow-reset-btn')}
                className="taac-slot-host"
                style={isClasses ? undefined : { display: 'inline-flex' }}
              >
                {components.Button({
                  type: 'button',
                  variant: 'secondary',
                  label: isAr ? 'عملية جديدة' : 'New Action',
                  disabled: Boolean(disabled),
                  testId: 'flow-reset-btn',
                  ctaRole: 'secondary',
                  className: 'taac-btn taac-flow-reset-btn',
                  dataAttributes: {
                    'data-taac-part': 'btn',
                    'data-taac-variant': 'secondary',
                    'data-taac-cta': 'secondary',
                  },
                  onClick: () => {
                    if (disabled) return;
                    controller.reset();
                    onReset?.();
                  },
                })}
              </span>
            ) : (
              <button
                type="button"
                className="taac-btn taac-flow-reset-btn"
                data-testid="flow-reset-btn"
                data-taac-part="btn"
                data-taac-variant="secondary"
                data-taac-cta="secondary"
                disabled={Boolean(disabled)}
                onClick={() => {
                  if (disabled) return;
                  controller.reset();
                  onReset?.();
                }}
                style={
                  isClasses
                    ? undefined
                    : {
                        padding: '8px 16px',
                        minHeight: tok.targetMin,
                        background: 'transparent',
                        border: `1px solid ${tok.border}`,
                        color: tok.textSecondary,
                        borderRadius: '6px',
                        fontSize: '13px',
                        fontWeight: 600,
                        cursor: disabled ? 'not-allowed' : 'pointer',
                        opacity: disabled ? 0.6 : 1,
                        fontFamily: tok.fontUi,
                      }
                }
              >
                {isAr ? 'عملية جديدة' : 'New Action'}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
