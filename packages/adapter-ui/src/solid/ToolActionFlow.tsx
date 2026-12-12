/** @jsxImportSource @j-tech-sa/taac-ui/solid */
// SPDX-License-Identifier: Apache-2.0
import { createEffect, createSignal, createMemo, onCleanup, type JSX } from 'solid-js';
import type { ExecutionReceipt } from '@j-tech-sa/taac';
import type {
  UiFormDescriptor,
  TaacUiTheme,
  TaacComponentSlots,
  TaacStylingMode,
  BlobUploadPort,
} from '../types.ts';
import type { ToolFormController } from '../headless/controller.ts';
import { joinTaacClasses, syncSlotTestId } from '../headless/helpers.ts';
import { resolveComponentStyleTokens } from '../theme.ts';
import { ToolActionForm } from './ToolActionForm.tsx';
import { DryRunDiffCard } from './DryRunDiffCard.tsx';
import { ExecutionReceiptBar } from './ExecutionReceiptBar.tsx';
import { ToolOutputView } from './ToolOutputView.tsx';

/** Props accepted by the SolidJS `<ToolActionFlow />` component. */
export interface ToolActionFlowProps<
  TValues extends Record<string, any> = any,
  TOutput = any
> {
  descriptor: UiFormDescriptor;
  controller: ToolFormController<TValues, TOutput>;
  locale?: 'en' | 'ar' | undefined;
  dir?: 'ltr' | 'rtl' | undefined;
  theme?: TaacUiTheme | undefined;
  components?: TaacComponentSlots<any> | undefined;
  blobUpload?: BlobUploadPort | undefined;
  compact?: boolean | undefined;
  loading?: boolean | undefined;
  disabled?: boolean | undefined;
  onComplete?: ((receipt: ExecutionReceipt<TOutput>) => void) | undefined;
  onReturnToEdit?: ((values: TValues) => void) | undefined;
  onReset?: (() => void) | undefined;
  stylingMode?: TaacStylingMode | undefined;
  className?: string | undefined;
  style?: JSX.CSSProperties | undefined;
}

const I18N = {
  en: {
    step1: '1. Input',
    step2: '2. Preview',
    step3: '3. Receipt',
    newAction: 'New Action',
  },
  ar: {
    step1: '١. المدخلات',
    step2: '٢. المعاينة',
    step3: '٣. الإيصال',
    newAction: 'عملية جديدة',
  },
} as const;

/**
 * Single-focus 3-step SolidJS container uniting `<ToolActionForm />`,
 * `<DryRunDiffCard />`, `<ExecutionReceiptBar />`, and `<ToolOutputView />`.
 */
export function ToolActionFlow<
  TValues extends Record<string, any> = any,
  TOutput = any
>(props: ToolActionFlowProps<TValues, TOutput>): JSX.Element {
  const [formState, setFormState] = createSignal(props.controller.state);
  createEffect(() => {
    const ctrl = props.controller;
    setFormState({ ...ctrl.state });
    const unsub = ctrl.subscribe((s) => setFormState({ ...s }));
    onCleanup(unsub);
  });

  const loc = () => props.locale ?? 'en';
  const t = () => I18N[loc()];
  const resolvedDir = () => props.dir ?? (loc() === 'ar' ? 'rtl' : 'ltr');
  const isClasses = () => (props.stylingMode ?? 'inline') === 'classes';
  const tok = () => resolveComponentStyleTokens(props.theme);

  const isReceipt = () => {
    const s = formState().status;
    return s === 'executed' || s === 'undoing' || s === 'undone';
  };

  const isPreview = () => {
    const s = formState().status;
    return (
      !isReceipt() &&
      (s === 'preview' || ((s === 'executing' || s === 'validating') && Boolean(formState().dryRunDiff)))
    );
  };

  const currentStep = createMemo(() => {
    if (isReceipt()) return 3;
    if (isPreview()) return 2;
    return 1;
  });

  const showStep1 = createMemo(() => currentStep() === 1);
  const showStep2 = createMemo(() => currentStep() === 2 && Boolean(formState().dryRunDiff));
  const showStep3 = createMemo(() => currentStep() === 3);

  const handleConfirmExecute = () => {
    if (props.controller.state.executionReceipt) {
      props.onComplete?.(props.controller.state.executionReceipt);
    }
  };

  const handleCancelPreview = () => {
    props.onReturnToEdit?.(props.controller.state.values);
  };

  const handleStartNew = (_event: any) => {
    if (props.disabled) return;
    props.controller.reset();
    props.onReset?.();
  };

  const flowWrapperStyle = (): JSX.CSSProperties => {
    const k = tok();
    return {
      ...(k.rootCssVarOverrides as JSX.CSSProperties),
      background: k.bg,
      color: k.textPrimary,
      'font-family': k.fontUi,
      'max-width': '720px',
      margin: '0 auto',
      padding: '24px',
      direction: resolvedDir(),
      'border-radius': k.radius,
      'box-sizing': 'border-box',
      width: '100%',
      ...(props.style ?? {}),
    };
  };

  const stepsHeaderStyle = (): JSX.CSSProperties => ({
    display: 'flex',
    'align-items': 'center',
    'justify-content': 'space-between',
    'margin-bottom': '24px',
    'padding-bottom': '16px',
    'border-bottom': `1px solid ${tok().border}`,
  });

  const stepItemStyle = (stepNum: number): JSX.CSSProperties => {
    const active = currentStep() === stepNum;
    const completed = currentStep() > stepNum;
    const k = tok();
    return {
      display: 'flex',
      'align-items': 'center',
      gap: '8px',
      'font-size': '13px',
      'font-weight': active ? '700' : '500',
      color: active
        ? k.textPrimary
        : completed
        ? k.textSecondary
        : k.textMuted,
    };
  };

  const stepCircleStyle = (stepNum: number): JSX.CSSProperties => {
    const active = currentStep() === stepNum;
    const completed = currentStep() > stepNum;
    const k = tok();
    return {
      width: '24px',
      height: '24px',
      'border-radius': '50%',
      display: 'flex',
      'align-items': 'center',
      'justify-content': 'center',
      'font-size': '12px',
      'font-weight': '700',
      background: active
        ? k.accent
        : completed
        ? k.accentSubtle
        : k.bgSubtle,
      color: active
        ? k.accentFg
        : completed
        ? k.textPrimary
        : k.textMuted,
      border: `1px solid ${
        active || completed ? k.accent : k.border
      }`,
    };
  };

  const stepState = (stepNum: number): 'active' | 'completed' | 'pending' => {
    const cur = currentStep();
    return cur === stepNum ? 'active' : cur > stepNum ? 'completed' : 'pending';
  };

  return (
    <div
      class={joinTaacClasses('taac-action-flow', props.className)}
      data-testid="tool-action-flow"
      data-taac-part="action-flow"
      data-taac-compact={() => (props.compact ? 'true' : undefined)}
      dir={() => resolvedDir()}
      style={() => (isClasses() ? props.style : flowWrapperStyle())}
    >
      {/* 3-Step Sequential Progress Indicator */}
      <div
        class="taac-flow-steps"
        data-testid="flow-stepper"
        data-taac-part="flow-steps"
        style={() => (isClasses() ? undefined : stepsHeaderStyle())}
      >
        <div
          class="taac-flow-step"
          data-taac-part="flow-step"
          data-taac-step-state={() => stepState(1)}
          style={() => (isClasses() ? undefined : stepItemStyle(1))}
          data-testid="step-1"
        >
          <div
            class="taac-flow-step-circle"
            data-taac-part="flow-step-circle"
            data-taac-step-state={() => stepState(1)}
            style={() => (isClasses() ? undefined : stepCircleStyle(1))}
          >
            1
          </div>
          <span
            class="taac-flow-step-label"
            data-taac-part="flow-step-label"
            data-taac-step-state={() => stepState(1)}
          >
            {t().step1}
          </span>
        </div>

        <div
          class="taac-flow-step-connector"
          data-taac-part="flow-step-connector"
          data-taac-step-state={() => (currentStep() > 1 ? 'completed' : 'pending')}
          style={() =>
            isClasses()
              ? undefined
              : {
                  flex: '1',
                  height: '2px',
                  margin: '0 12px',
                  background: currentStep() > 1 ? tok().accent : tok().border,
                }
          }
        />

        <div
          class="taac-flow-step"
          data-taac-part="flow-step"
          data-taac-step-state={() => stepState(2)}
          style={() => (isClasses() ? undefined : stepItemStyle(2))}
          data-testid="step-2"
        >
          <div
            class="taac-flow-step-circle"
            data-taac-part="flow-step-circle"
            data-taac-step-state={() => stepState(2)}
            style={() => (isClasses() ? undefined : stepCircleStyle(2))}
          >
            2
          </div>
          <span
            class="taac-flow-step-label"
            data-taac-part="flow-step-label"
            data-taac-step-state={() => stepState(2)}
          >
            {t().step2}
          </span>
        </div>

        <div
          class="taac-flow-step-connector"
          data-taac-part="flow-step-connector"
          data-taac-step-state={() => (currentStep() > 2 ? 'completed' : 'pending')}
          style={() =>
            isClasses()
              ? undefined
              : {
                  flex: '1',
                  height: '2px',
                  margin: '0 12px',
                  background: currentStep() > 2 ? tok().accent : tok().border,
                }
          }
        />

        <div
          class="taac-flow-step"
          data-taac-part="flow-step"
          data-taac-step-state={() => stepState(3)}
          style={() => (isClasses() ? undefined : stepItemStyle(3))}
          data-testid="step-3"
        >
          <div
            class="taac-flow-step-circle"
            data-taac-part="flow-step-circle"
            data-taac-step-state={() => stepState(3)}
            style={() => (isClasses() ? undefined : stepCircleStyle(3))}
          >
            3
          </div>
          <span
            class="taac-flow-step-label"
            data-taac-part="flow-step-label"
            data-taac-step-state={() => stepState(3)}
          >
            {t().step3}
          </span>
        </div>
      </div>

      {/* Sequential Flow: Single Focus Step Display */}
      {() => (showStep1() ? (
        <ToolActionForm
          descriptor={props.descriptor}
          controller={props.controller}
          locale={props.locale}
          dir={resolvedDir()}
          theme={props.theme}
          stylingMode={props.stylingMode}
          components={props.components}
          blobUpload={props.blobUpload}
          disabled={props.disabled}
          onSubmit={() => {
            if (!props.descriptor.mutates && props.controller.state.executionReceipt) {
              props.onComplete?.(props.controller.state.executionReceipt);
            }
          }}
        />
      ) : null)}

      {() => (showStep2() ? (
        <div
          class="taac-slot-host taac-slot-host-contents"
          style={() => (isClasses() ? undefined : { display: 'contents' })}
        >
          <DryRunDiffCard
            descriptor={props.descriptor}
            controller={props.controller}
            locale={props.locale}
            dir={resolvedDir()}
            theme={props.theme}
            stylingMode={props.stylingMode}
            components={props.components}
            compact={props.compact}
            loading={props.loading}
            disabled={props.disabled}
            onConfirm={handleConfirmExecute}
            onCancel={handleCancelPreview}
          />
        </div>
      ) : null)}

      {() => (showStep3() ? (
        <div
          class="taac-flow-step-panel"
          data-taac-part="flow-step-panel"
          style={() =>
            isClasses() ? undefined : { display: 'flex', 'flex-direction': 'column', gap: '16px' }
          }
        >
          <ExecutionReceiptBar
            descriptor={props.descriptor}
            controller={props.controller}
            locale={props.locale}
            dir={resolvedDir()}
            theme={props.theme}
            stylingMode={props.stylingMode}
            components={props.components}
            compact={props.compact}
            loading={props.loading}
            disabled={props.disabled}
          />

          {() =>
            props.descriptor.outputDescriptor && formState().executionReceipt?.data !== undefined ? (
              <ToolOutputView
                descriptor={props.descriptor.outputDescriptor}
                data={formState().executionReceipt!.data}
                locale={props.locale}
                dir={resolvedDir()}
                theme={props.theme}
                stylingMode={props.stylingMode}
                components={props.components}
              />
            ) : null
          }

          <div
            class="taac-actions-row taac-flow-reset-row"
            data-taac-part="flow-reset-row"
            style={() => (isClasses() ? undefined : { 'text-align': 'end' })}
          >
            {() => {
              if (props.components?.Button) {
                const [resetHost, setResetHost] = createSignal<any>(undefined);
                const resetNode = props.components.Button({
                  type: 'button',
                  variant: 'secondary',
                  label: t().newAction,
                  disabled: Boolean(props.disabled),
                  testId: 'flow-reset-btn',
                  ctaRole: 'secondary',
                  className: 'taac-btn taac-flow-reset-btn',
                  dataAttributes: {
                    'data-taac-part': 'btn',
                    'data-taac-variant': 'secondary',
                    'data-taac-cta': 'secondary',
                  },
                  onClick: () => handleStartNew(undefined),
                });
                createEffect(() => {
                  const el = resetHost();
                  if (el) syncSlotTestId(el, 'flow-reset-btn');
                });
                return (
                  <span
                    class="taac-slot-host"
                    ref={(el: any) => {
                      setResetHost(el);
                    }}
                    style={() => (isClasses() ? undefined : { display: 'inline-flex' })}
                  >
                    {resetNode}
                  </span>
                );
              }
              return (
                <button
                  type="button"
                  class="taac-btn taac-flow-reset-btn"
                  data-testid="flow-reset-btn"
                  data-taac-part="btn"
                  data-taac-variant="secondary"
                  data-taac-cta="secondary"
                  disabled={() => Boolean(props.disabled)}
                  onClick={handleStartNew}
                  style={() =>
                    isClasses()
                      ? undefined
                      : {
                          padding: '8px 16px',
                          'min-height': tok().targetMin,
                          background: 'transparent',
                          border: `1px solid ${tok().border}`,
                          color: tok().textSecondary,
                          'border-radius': '6px',
                          'font-size': '13px',
                          'font-weight': '600',
                          cursor: props.disabled ? 'not-allowed' : 'pointer',
                          'font-family': tok().fontUi,
                        }
                  }
                >
                  {() => t().newAction}
                </button>
              );
            }}
          </div>
        </div>
      ) : null)}
    </div>
  ) as unknown as JSX.Element;
}
