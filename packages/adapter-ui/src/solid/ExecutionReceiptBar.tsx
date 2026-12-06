/** @jsxImportSource @j-tech-sa/taac-ui/solid */
// SPDX-License-Identifier: Apache-2.0
import { createSignal, createMemo, createEffect, onCleanup, type JSX } from 'solid-js';
import type { ExecutionReceipt } from '@j-tech-sa/taac';
import type { UiFormDescriptor, TaacUiTheme, TaacComponentSlots } from '../types.ts';
import { resolveComponentStyleTokens } from '../theme.ts';
import type { ToolFormController } from '../headless/controller.ts';
import { formatReceiptTimestamp, syncSlotTestId } from '../headless/helpers.ts';

/** Props accepted by the SolidJS `<ExecutionReceiptBar />` component. */
export interface ExecutionReceiptBarProps<
  TValues extends Record<string, any> = any,
  TOutput = any
> {
  controller?: ToolFormController<TValues, TOutput> | undefined;
  descriptor?: UiFormDescriptor | undefined;
  receipt?: ExecutionReceipt<TOutput> | null | undefined;
  locale?: 'en' | 'ar' | undefined;
  dir?: 'ltr' | 'rtl' | undefined;
  theme?: TaacUiTheme | undefined;
  components?: TaacComponentSlots<any> | undefined;
  compact?: boolean | undefined;
  onUndo?: ((event?: unknown) => void | Promise<void>) | undefined;
  onDismiss?: ((event?: unknown) => void) | undefined;
  undoing?: boolean | undefined;
  undone?: boolean | undefined;
  loading?: boolean | undefined;
  disabled?: boolean | undefined;
  reversible?: boolean | undefined;
  className?: string | undefined;
  style?: JSX.CSSProperties | undefined;
}

const I18N = {
  en: {
    appliedSuccess: 'Verified Execution',
    undoneSuccess: 'Operation Reverted',
    actionId: 'Action ID',
    inputHash: 'Input',
    outputHash: 'Output',
    idempotencyKey: 'Reference ID',
    executedAt: 'Executed',
    undoAction: 'Revert Changes',
    undoing: 'Reverting...',
    undoneBadge: 'Reverted',
    dismiss: 'Dismiss',
    verifiedCryptographic: 'Verified Receipt',
    additionalDetails: 'Additional Details',
  },
  ar: {
    appliedSuccess: 'تم التنفيذ بنجاح',
    undoneSuccess: 'تم التراجع عن العملية',
    actionId: 'الإجراء',
    inputHash: 'مدخلات',
    outputHash: 'مخرجات',
    idempotencyKey: 'الرقم المرجعي',
    executedAt: 'الوقت',
    undoAction: 'تراجع عن التغييرات',
    undoing: 'جاري التراجع...',
    undoneBadge: 'تم التراجع',
    dismiss: 'إغلاق',
    verifiedCryptographic: 'إيصال موثق',
    additionalDetails: 'معلومات إضافية',
  },
} as const;

/**
 * Renders a SolidJS post-execution verification receipt bar with input/output hashes
 * and an optional 1-click Undo button for reversible mutating tools.
 */
export function ExecutionReceiptBar<
  TValues extends Record<string, any> = any,
  TOutput = any
>(props: ExecutionReceiptBarProps<TValues, TOutput>): JSX.Element {
  const loc = () => props.locale ?? 'en';
  const t = () => I18N[loc()];
  const resolvedDir = () => props.dir ?? (loc() === 'ar' ? 'rtl' : 'ltr');
  const tok = () => resolveComponentStyleTokens(props.theme);

  const [ctrlState, setCtrlState] = createSignal(props.controller?.state);
  createEffect(() => {
    const ctrl = props.controller;
    setCtrlState(ctrl ? { ...ctrl.state } : undefined);
    if (ctrl) {
      const unsub = ctrl.subscribe((s) => {
        setCtrlState({ ...s });
      });
      onCleanup(() => {
        unsub();
      });
    }
  });

  const receipt = () => props.receipt ?? ctrlState()?.executionReceipt ?? props.controller?.state.executionReceipt;
  const isUndone = () => Boolean(props.undone || ctrlState()?.status === 'undone' || props.controller?.state.status === 'undone');
  const isUndoing = () => Boolean(props.undoing || props.loading || ctrlState()?.status === 'undoing' || props.controller?.state.status === 'undoing');
  const shouldRender = createMemo(() => Boolean(receipt() || isUndone()));

  let containerEl: HTMLDivElement | undefined;
  let badgeEl: HTMLSpanElement | undefined;
  let undoBtnEl: HTMLButtonElement | undefined;

  createEffect(() => {
    if (!shouldRender()) return;
    const undone = isUndone();
    const undoing = isUndoing();
    const k = tok();
    const lowBadge = k.theme.riskBadges.low;
    const critBadge = k.theme.riskBadges.critical;
    const successBg = props.theme === undefined ? k.badgeSuccessBg : lowBadge.background;
    const errorBg = props.theme === undefined ? k.badgeErrorBg : critBadge.background;
    if (containerEl && !props.components?.Card) {
      containerEl.style.border = `1px solid ${undone ? k.border : k.statusSuccess}`;
    }
    if (badgeEl) {
      badgeEl.textContent = undone ? t().undoneSuccess : t().appliedSuccess;
      badgeEl.style.background = undone ? k.bgSubtle : successBg;
      badgeEl.style.color = undone ? k.textMuted : k.statusSuccess;
      badgeEl.style.border = `1px solid ${undone ? k.border : k.statusSuccess}`;
    }
    if (undoBtnEl) {
      undoBtnEl.disabled = Boolean(props.disabled || undone || undoing);
      undoBtnEl.textContent = undoing ? t().undoing : undone ? t().undoneBadge : t().undoAction;
      undoBtnEl.style.cursor = props.disabled || undone || undoing ? 'not-allowed' : 'pointer';
      undoBtnEl.style.background = undone ? 'transparent' : errorBg;
      undoBtnEl.style.color = undone ? k.textMuted : k.statusError;
      undoBtnEl.style.border = `1px solid ${undone ? k.border : k.statusError}`;
    }
  });

  const effectiveReversible = () =>
    props.reversible ?? (props.descriptor ? props.descriptor.mutates : undefined);
  const hasUndoToken = () => Boolean(receipt()?.undoToken && effectiveReversible() !== false);
  const displayToolId = () => receipt()?.toolId || props.descriptor?.name;

  const handleDismiss = () => {
    if (props.disabled) return;
    const dismissFn = props.onDismiss;
    if (typeof dismissFn === 'function') {
      (dismissFn as () => void)();
    }
  };

  const handleUndo = async () => {
    if (props.disabled || isUndoing() || isUndone() || props.controller?.state.status === 'undoing' || props.controller?.state.status === 'undone') return;
    try {
      if (props.controller) {
        await props.controller.undo();
      }
      const undoFn = props.onUndo;
      if (typeof undoFn === 'function') {
        await (undoFn as () => Promise<void> | void)();
      } else if (undoFn && typeof (undoFn as any).then === 'function') {
        await (undoFn as Promise<void>);
      }
    } catch {
      // Controller state is updated to 'error' and onError callback is dispatched
    }
  };

  const containerStyle = (): JSX.CSSProperties => {
    const k = tok();
    const hasCardSlot = Boolean(props.components?.Card);
    return {
      ...(k.rootCssVarOverrides as JSX.CSSProperties),
      background: hasCardSlot ? 'transparent' : k.surface,
      'backdrop-filter': hasCardSlot ? undefined : k.backdropFilter,
      border: hasCardSlot ? 'none' : `1px solid ${isUndone() ? k.border : k.statusSuccess}`,
      'border-radius': k.radius,
      padding: hasCardSlot ? '0' : '20px 24px',
      color: k.textPrimary,
      'font-family': k.fontUi,
      direction: resolvedDir(),
      'box-sizing': 'border-box',
      width: '100%',
      ...(props.style ?? {}),
    };
  };

  const headerRowStyle: JSX.CSSProperties = {
    display: 'flex',
    'justify-content': 'space-between',
    'align-items': 'center',
    'flex-wrap': 'wrap',
    gap: '12px',
    'margin-bottom': '14px',
  };

  const statusTextStyle = (): JSX.CSSProperties => {
    const k = tok();
    const successBg = props.theme === undefined ? k.badgeSuccessBg : k.theme.riskBadges.low.background;
    return {
      'font-size': '12px',
      'font-weight': '700',
      padding: '4px 10px',
      'border-radius': '4px',
      background: isUndone() ? k.bgSubtle : successBg,
      color: isUndone() ? k.textMuted : k.statusSuccess,
      border: `1px solid ${isUndone() ? k.border : k.statusSuccess}`,
    };
  };

  const metaGridStyle = (): JSX.CSSProperties => {
    const k = tok();
    return {
      display: 'grid',
      'grid-template-columns': 'repeat(auto-fit, minmax(200px, 1fr))',
      gap: '8px 16px',
      'font-size': '12px',
      padding: '12px',
      background: k.bgSubtle,
      'border-radius': '6px',
      'font-family': k.fontMono,
    };
  };

  const undoBtnStyle = (): JSX.CSSProperties => {
    const k = tok();
    const errorBg = props.theme === undefined ? k.badgeErrorBg : k.theme.riskBadges.critical.background;
    return {
      padding: '8px 16px',
      'min-height': k.targetMin,
      background: isUndone() ? 'transparent' : errorBg,
      color: isUndone() ? k.textMuted : k.statusError,
      border: `1px solid ${isUndone() ? k.border : k.statusError}`,
      'border-radius': '6px',
      'font-size': '13px',
      'font-weight': '600',
      cursor: props.disabled || isUndone() || isUndoing() ? 'not-allowed' : 'pointer',
      'font-family': k.fontUi,
      transition: 'all 0.15s ease',
    };
  };

  return (() => {
    if (!shouldRender()) return null;
    const renderBody = () => {
      const renderMetaGrid = () => {
        const r = receipt();
        if (!r) return null;
        return (
          <div class="taac-receipt-meta" style={() => metaGridStyle()}>
            {props.compact && displayToolId() ? (
              <div>
                <span style={{ color: tok().textMuted }}>{t().actionId}: </span>
                <span style={{ color: tok().textSecondary, direction: 'ltr', 'unicode-bidi': 'isolate' }}>
                  {displayToolId()}
                </span>
              </div>
            ) : null}

            {r.inputHash ? (
              <div>
                <span style={{ color: tok().textMuted }}>{t().inputHash}: </span>
                <span
                  data-testid="receipt-input-hash"
                  style={{ color: tok().textSecondary, direction: 'ltr', 'unicode-bidi': 'isolate' }}
                >
                  {r.inputHash.slice(0, 16)}...
                </span>
              </div>
            ) : null}

            {r.outputHash ? (
              <div>
                <span style={{ color: tok().textMuted }}>{t().outputHash}: </span>
                <span
                  data-testid="receipt-output-hash"
                  style={{ color: tok().textSecondary, direction: 'ltr', 'unicode-bidi': 'isolate' }}
                >
                  {r.outputHash.slice(0, 16)}...
                </span>
              </div>
            ) : null}

            {!props.compact && r.idempotencyKey ? (
              <div>
                <span style={{ color: tok().textMuted }}>{t().idempotencyKey}: </span>
                <span style={{ color: tok().textSecondary, direction: 'ltr', 'unicode-bidi': 'isolate' }}>
                  {r.idempotencyKey}
                </span>
              </div>
            ) : null}

            {!props.compact && r.executedAtUnixMs ? (
              <div>
                <span style={{ color: tok().textMuted }}>{t().executedAt}: </span>
                <span
                  data-testid="receipt-executed-at"
                  style={{ color: tok().textSecondary, direction: 'ltr', 'unicode-bidi': 'isolate' }}
                >
                  {formatReceiptTimestamp(r.executedAtUnixMs, loc())}
                </span>
              </div>
            ) : null}
          </div>
        );
      };

      return (
        <div>
          <div style={headerRowStyle}>
            <div style={{ display: 'flex', 'align-items': 'center', gap: '8px', 'flex-wrap': 'wrap' }}>
              {() => {
                const statusLbl = isUndone() ? t().undoneSuccess : t().appliedSuccess;
                if (props.components?.Badge) {
                  let badgeHost: any;
                  const badgeNode = props.components.Badge({
                    label: statusLbl,
                    tone: isUndone() ? 'info' : 'success',
                    testId: 'execution-status-badge',
                  });
                  createEffect(() => {
                    syncSlotTestId(badgeHost, 'execution-status-badge');
                  });
                  return (
                    <span
                      ref={(el: any) => {
                        badgeHost = el;
                        syncSlotTestId(el, 'execution-status-badge');
                      }}
                      style={{ display: 'inline-flex' }}
                    >
                      {badgeNode as JSX.Element}
                    </span>
                  );
                }
                return (
                  <span
                    ref={(el) => { badgeEl = el; }}
                    data-testid="execution-status-badge"
                    style={() => statusTextStyle()}
                  >
                    {() => (isUndone() ? t().undoneSuccess : t().appliedSuccess)}
                  </span>
                );
              }}
              {() => (!props.compact && displayToolId() ? (
                <span
                  style={{
                    'font-size': '13px',
                    color: tok().textSecondary,
                    'font-family': tok().fontMono,
                    direction: 'ltr',
                    'unicode-bidi': 'isolate',
                  }}
                >
                  {displayToolId()}
                </span>
              ) : null)}
            </div>

            {/* 1-Click Undo Button (Cleanly omitted for read-only tools per single-focus design) & Optional Dismiss */}
            {() => {
              const showUndo = hasUndoToken();
              const showDismiss = Boolean(props.onDismiss);
              if (!showUndo && !showDismiss) return null;
              const undoLbl = isUndoing() ? t().undoing : isUndone() ? t().undoneBadge : t().undoAction;
              return (
                <div style={{ display: 'flex', 'align-items': 'center', gap: '8px', 'flex-wrap': 'wrap' }}>
                  {showUndo ? (
                    props.components?.Button ? (
                      (() => {
                        let undoHost: any;
                        const btnNode = props.components!.Button!({
                          type: 'button',
                          variant: 'danger',
                          disabled: Boolean(props.disabled || isUndone() || isUndoing()),
                          label: undoLbl,
                          testId: 'receipt-undo-btn',
                          ctaRole: 'primary',
                          onClick: handleUndo,
                        });
                        createEffect(() => {
                          syncSlotTestId(undoHost, 'receipt-undo-btn');
                        });
                        return (
                          <div
                            ref={(el: any) => {
                              undoHost = el;
                              syncSlotTestId(el, 'receipt-undo-btn');
                            }}
                            style={{ display: 'inline-flex' }}
                          >
                            {btnNode as JSX.Element}
                          </div>
                        );
                      })()
                    ) : (
                      <button
                        ref={(el) => { undoBtnEl = el; }}
                        type="button"
                        class="taac-undo-btn"
                        data-testid="receipt-undo-btn"
                        data-taac-cta="primary"
                        style={() => undoBtnStyle()}
                        disabled={() => Boolean(props.disabled || isUndone() || isUndoing())}
                        onClick={handleUndo}
                      >
                        {() => (isUndoing() ? t().undoing : isUndone() ? t().undoneBadge : t().undoAction)}
                      </button>
                    )
                  ) : null}

                  {showDismiss ? (
                    props.components?.Button ? (
                      (() => {
                        let dismissHost: any;
                        const dismissNode = props.components!.Button!({
                          type: 'button',
                          variant: 'secondary',
                          disabled: Boolean(props.disabled),
                          label: t().dismiss,
                          testId: 'receipt-dismiss-btn',
                          ctaRole: 'secondary',
                          onClick: handleDismiss,
                        });
                        createEffect(() => {
                          syncSlotTestId(dismissHost, 'receipt-dismiss-btn');
                        });
                        return (
                          <div
                            ref={(el: any) => {
                              dismissHost = el;
                              syncSlotTestId(el, 'receipt-dismiss-btn');
                            }}
                            style={{ display: 'inline-flex' }}
                          >
                            {dismissNode as JSX.Element}
                          </div>
                        );
                      })()
                    ) : (
                      <button
                        type="button"
                        class="taac-dismiss-btn"
                        data-testid="receipt-dismiss-btn"
                        data-taac-cta="secondary"
                        disabled={() => Boolean(props.disabled)}
                        onClick={handleDismiss}
                        style={() => ({
                          padding: '8px 16px',
                          'min-height': tok().targetMin,
                          background: 'transparent',
                          color: tok().textSecondary,
                          border: `1px solid ${tok().border}`,
                          'border-radius': '6px',
                          'font-size': '13px',
                          'font-weight': '600',
                          cursor: props.disabled ? 'not-allowed' : 'pointer',
                          opacity: props.disabled ? '0.6' : '1',
                          'font-family': tok().fontUi,
                        })}
                      >
                        {() => t().dismiss}
                      </button>
                    )
                  ) : null}
                </div>
              );
            }}
          </div>

          {() => {
            const r = receipt();
            if (!r || !props.compact) return null;
            return (
              <div
                style={{
                  display: 'flex',
                  'flex-wrap': 'wrap',
                  gap: '8px 16px',
                  'font-size': '12px',
                  'margin-bottom': '8px',
                }}
              >
                {r.idempotencyKey ? (
                  <div>
                    <span style={{ color: tok().textMuted }}>{t().idempotencyKey}: </span>
                    <span style={{ color: tok().textSecondary, 'font-family': tok().fontMono, direction: 'ltr', 'unicode-bidi': 'isolate' }}>
                      {r.idempotencyKey}
                    </span>
                  </div>
                ) : null}
                {r.executedAtUnixMs ? (
                  <div>
                    <span style={{ color: tok().textMuted }}>{t().executedAt}: </span>
                    <span
                      data-testid="receipt-executed-at"
                      style={{ color: tok().textSecondary, direction: 'ltr', 'unicode-bidi': 'isolate' }}
                    >
                      {formatReceiptTimestamp(r.executedAtUnixMs, loc())}
                    </span>
                  </div>
                ) : null}
              </div>
            );
          }}

          {/* Cryptographic Hashes & Receipt Details */}
          {() => {
            const r = receipt();
            if (!r) return null;
            if (props.compact) {
              return (
                <details data-testid="receipt-technical-details">
                  <summary
                    style={() => ({
                      display: 'inline-flex',
                      'align-items': 'center',
                      'min-height': tok().targetMin,
                      'font-size': '12px',
                      'font-weight': '600',
                      color: tok().textMuted,
                      cursor: 'pointer',
                      'user-select': 'none',
                    })}
                  >
                    {() => t().additionalDetails}
                  </summary>
                  <div style={{ 'margin-top': '8px' }}>{renderMetaGrid()}</div>
                </details>
              );
            }
            return renderMetaGrid();
          }}
        </div>
      );
    };

    return (
      <div
        ref={(el) => { containerEl = el; }}
        class={`taac-receipt-bar ${props.className ?? ''}`}
        data-testid="execution-receipt-bar"
        dir={() => resolvedDir()}
        style={() => containerStyle()}
      >
        {() =>
          props.components?.Card
            ? (props.components.Card({
                testId: 'execution-receipt-bar-slot',
                dir: resolvedDir(),
                style: isUndone() ? undefined : { 'border-color': tok().statusSuccess },
                children: renderBody(),
              }) as JSX.Element)
            : renderBody()
        }
      </div>
    );
  }) as unknown as JSX.Element;
}
