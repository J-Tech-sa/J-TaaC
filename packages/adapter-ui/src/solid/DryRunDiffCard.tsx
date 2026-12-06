/** @jsxImportSource @j-tech-sa/taac-ui/solid */
// SPDX-License-Identifier: Apache-2.0
import { createEffect, createMemo, createSignal, onCleanup, type JSX } from 'solid-js';
import { computeDryRunFieldChanges, type DryRunChangeType, type DryRunReceipt } from '@j-tech-sa/taac';
import type { UiFormDescriptor, TaacUiTheme, TaacComponentSlots } from '../types.ts';
import { resolveComponentStyleTokens } from '../theme.ts';
import type { ToolFormController } from '../headless/controller.ts';
import { maskDiffPayloadForDisplay, maskFreeTextForUi, syncSlotTestId } from '../headless/helpers.ts';

/** Props accepted by the SolidJS `<DryRunDiffCard />` component. */
export interface DryRunDiffCardProps<
  TValues extends Record<string, any> = any,
  TOutput = any
> {
  controller?: ToolFormController<TValues, TOutput> | undefined;
  descriptor?: UiFormDescriptor | undefined;
  diff?: DryRunReceipt | null | undefined;
  locale?: 'en' | 'ar' | undefined;
  dir?: 'ltr' | 'rtl' | undefined;
  theme?: TaacUiTheme | undefined;
  components?: TaacComponentSlots<any> | undefined;
  compact?: boolean | undefined;
  onConfirm?: ((event?: unknown) => void | Promise<void>) | undefined;
  onCancel?: ((event?: unknown) => void) | undefined;
  loading?: boolean | undefined;
  disabled?: boolean | undefined;
  className?: string | undefined;
  style?: JSX.CSSProperties | undefined;
}

const I18N = {
  en: {
    previewTitle: 'Review Proposed Changes',
    previewSummaryFallback: 'Review proposed changes before applying.',
    summaryLabel: 'Summary',
    currentState: 'Current State (Before)',
    targetState: 'Proposed State (After)',
    reversibleAction: 'Reversible',
    irreversibleAction: 'Irreversible',
    preconditionHash: 'State Check',
    affectedRecords: 'Affected Records',
    confirmAndApply: 'Confirm & Apply',
    applying: 'Applying Changes...',
    backToEdit: 'Back to Edit',
    noDiffData: 'No changes detected',
    changedFields: 'Changed Fields',
    added: 'Added',
    updated: 'Updated',
    removed: 'Removed',
    comparisonDetails: 'Comparison Details',
  },
  ar: {
    previewTitle: 'معاينة التغييرات المقترحة',
    previewSummaryFallback: 'تأكد من صحة التغييرات قبل التطبيق النهائي.',
    summaryLabel: 'الملخص',
    currentState: 'الحالة الحالية (قبل)',
    targetState: 'الحالة الجديدة (بعد)',
    reversibleAction: 'قابل للتراجع',
    irreversibleAction: 'غير قابل للتراجع',
    preconditionHash: 'فحص الحالة',
    affectedRecords: 'السجلات المتأثرة',
    confirmAndApply: 'تأكيد وتطبيق',
    applying: 'جاري التطبيق...',
    backToEdit: 'العودة للتعديل',
    noDiffData: 'لم يتم رصد أي تغييرات',
    changedFields: 'الحقول المتغيرة',
    added: 'إضافة',
    updated: 'تحديث',
    removed: 'حذف',
    comparisonDetails: 'تفاصيل المقارنة',
  },
} as const;

/**
 * Renders a SolidJS pre-execution change preview with risk and reversibility badges,
 * PDPL-masked before/after diffs, and a single primary confirmation CTA.
 */
export function DryRunDiffCard<
  TValues extends Record<string, any> = any,
  TOutput = any
>(props: DryRunDiffCardProps<TValues, TOutput>): JSX.Element {
  const loc = () => props.locale ?? 'en';
  const t = () => I18N[loc()];
  const resolvedDir = () => props.dir ?? (loc() === 'ar' ? 'rtl' : 'ltr');
  const tok = () => resolveComponentStyleTokens(props.theme);

  const [ctrlState, setCtrlState] = createSignal(props.controller?.state);
  createEffect(() => {
    const ctrl = props.controller;
    setCtrlState(ctrl ? { ...ctrl.state } : undefined);
    if (ctrl) {
      const unsub = ctrl.subscribe((s) => setCtrlState({ ...s }));
      onCleanup(unsub);
    }
  });

  const activeDiff = () =>
    props.diff ?? ctrlState()?.dryRunDiff ?? props.controller?.state.dryRunDiff ?? null;
  const hasDiff = createMemo(() => Boolean(activeDiff()));

  const isExecuting = () =>
    Boolean(
      props.loading ||
      ctrlState()?.status === 'executing' ||
      ctrlState()?.status === 'validating' ||
      props.controller?.state.status === 'executing' ||
      props.controller?.state.status === 'validating'
    );

  const canConfirm = () => activeDiff()?.canExecute !== false;

  const riskLevel = () =>
    activeDiff()?.riskLevel ?? props.descriptor?.riskLevel ?? 'medium';

  const badgeConfig = () => {
    const badges = tok().theme.riskBadges;
    return badges[riskLevel()] ?? badges.medium;
  };

  const riskLabel = () =>
    loc() === 'ar' ? badgeConfig().labelAr : badgeConfig().labelEn;

  const isReversible = () =>
    activeDiff()?.reversible !== false;

  const handleConfirm = async () => {
    if (props.disabled || isExecuting() || !canConfirm()) return;
    try {
      if (props.controller) {
        const receipt = await props.controller.execute();
        if (!receipt) return;
      }
      const confirmFn = props.onConfirm;
      if (typeof confirmFn === 'function') {
        await (confirmFn as () => Promise<void> | void)();
      } else if (confirmFn && typeof (confirmFn as any).then === 'function') {
        await (confirmFn as Promise<void>);
      }
    } catch {
      // Controller state is updated to 'error' and onError callback is dispatched
    }
  };

  const handleCancel = () => {
    if (props.disabled || isExecuting()) return;
    if (props.controller) {
      props.controller.returnToEdit();
    }
    const cancelFn = props.onCancel;
    if (typeof cancelFn === 'function') {
      (cancelFn as () => void)();
    }
  };

  const containerStyle = (): JSX.CSSProperties => {
    const k = tok();
    const hasCardSlot = Boolean(props.components?.Card);
    return {
      ...(k.rootCssVarOverrides as JSX.CSSProperties),
      background: hasCardSlot ? 'transparent' : k.surface,
      'backdrop-filter': hasCardSlot ? undefined : k.backdropFilter,
      border: hasCardSlot ? 'none' : `1px solid ${k.border}`,
      'border-radius': k.radius,
      padding: hasCardSlot ? '0' : '24px',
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
    'align-items': 'flex-start',
    'margin-bottom': '16px',
    'flex-wrap': 'wrap',
    gap: '12px',
  };

  const badgeStyle = (): JSX.CSSProperties => {
    const k = tok();
    const r = riskLevel();
    const cfg = badgeConfig();
    const statusColor =
      r === 'critical' || r === 'high'
        ? k.statusError
        : r === 'medium'
        ? k.statusWarning
        : k.statusSuccess;
    const statusBg =
      r === 'critical' || r === 'high'
        ? k.badgeErrorBg
        : r === 'medium'
        ? k.badgeWarningBg
        : k.badgeSuccessBg;
    return {
      display: 'inline-flex',
      'align-items': 'center',
      'font-size': '12px',
      'font-weight': '600',
      padding: '4px 8px',
      'border-radius': '4px',
      background: props.theme === undefined ? statusBg : cfg.background,
      color: props.theme === undefined ? statusColor : cfg.color,
      border: `1px solid ${props.theme === undefined ? statusColor : cfg.border}`,
    };
  };

  const reversibleBadgeStyle = (): JSX.CSSProperties => {
    const k = tok();
    const med = k.theme.riskBadges.medium;
    const warnBg = props.theme === undefined ? k.badgeWarningBg : med.background;
    const warnColor = props.theme === undefined ? k.statusWarning : med.color;
    const warnBorder = props.theme === undefined ? k.statusWarning : med.border;
    return {
      display: 'inline-flex',
      'align-items': 'center',
      'font-size': '12px',
      'font-weight': '600',
      padding: '4px 8px',
      'border-radius': '4px',
      background: isReversible() ? k.surfaceCard : warnBg,
      color: isReversible() ? k.textSecondary : warnColor,
      border: `1px solid ${isReversible() ? k.border : warnBorder}`,
    };
  };

  const diffBoxStyle = (isTarget: boolean): JSX.CSSProperties => {
    const k = tok();
    return {
      background: k.bgSubtle,
      border: `1px solid ${isTarget ? k.accent : k.border}`,
      'border-radius': '6px',
      padding: '12px',
      'min-width': '0',
    };
  };

  const codeStyle = (isTarget: boolean): JSX.CSSProperties => {
    const k = tok();
    return {
      'font-family': k.fontMono,
      'font-size': '12px',
      color: isTarget ? k.textPrimary : k.textSecondary,
      margin: 0,
      direction: 'ltr',
      'unicode-bidi': 'isolate',
      'text-align': 'left',
      'white-space': 'pre-wrap',
      'word-break': 'break-all',
    };
  };

  const primaryBtnStyle = (): JSX.CSSProperties => {
    const k = tok();
    const confirmDisabled = Boolean(props.disabled || isExecuting() || !canConfirm());
    return {
      flex: '2',
      background: k.accent,
      color: k.accentFg,
      border: 'none',
      'border-radius': '6px',
      padding: '12px 20px',
      'min-height': 'var(--taac-target-min, 44px)',
      'font-size': '14px',
      'font-weight': '700',
      cursor: confirmDisabled ? 'not-allowed' : 'pointer',
      opacity: confirmDisabled ? '0.65' : '1',
      'font-family': k.fontUi,
      transition: 'background 0.2s ease',
    };
  };

  const secondaryBtnStyle = (): JSX.CSSProperties => {
    const k = tok();
    return {
      flex: '1',
      background: 'transparent',
      color: k.textSecondary,
      border: `1px solid ${k.border}`,
      'border-radius': '6px',
      padding: '12px 16px',
      'min-height': 'var(--taac-target-min, 44px)',
      'font-size': '14px',
      'font-weight': '600',
      cursor: props.disabled || isExecuting() ? 'not-allowed' : 'pointer',
      'font-family': k.fontUi,
    };
  };

  const diffData = () => (activeDiff()?.diff as any) ?? null;
  const beforeContent = () => {
    const d = diffData();
    if (d?.before === undefined || d?.before === null) return null;
    return JSON.stringify(maskDiffPayloadForDisplay(d.before, props.descriptor), null, 2);
  };
  const afterContent = () => {
    const d = diffData();
    if (d?.after === undefined || d?.after === null) return null;
    return JSON.stringify(maskDiffPayloadForDisplay(d.after, props.descriptor), null, 2);
  };
  const summaryText = () => {
    const s = activeDiff()?.summary;
    return s ? maskFreeTextForUi(s) : t().previewSummaryFallback;
  };
  const affectedRecords = () => activeDiff()?.affectedRecords;
  const fieldChanges = () => computeDryRunFieldChanges(activeDiff(), { descriptor: props.descriptor });

  const changeTypeLabel = (ct: DryRunChangeType): string => {
    if (ct === 'added') return t().added;
    if (ct === 'removed') return t().removed;
    return t().updated;
  };

  const changeTypeColor = (ct: DryRunChangeType): string => {
    const k = tok();
    if (ct === 'added') return k.statusSuccess;
    if (ct === 'removed') return k.statusError;
    return k.accent;
  };

  return (() => {
    if (!hasDiff()) return null;
    const renderBody = () => (
      <div>
        <div style={headerRowStyle}>
          <div>
            <h3 style={{ margin: '0 0 6px 0', 'font-size': '18px', 'font-weight': '700', color: tok().textPrimary }}>
              {() => t().previewTitle}
            </h3>
            <p style={{ margin: 0, 'font-size': '13px', color: tok().textSecondary }}>
              {() => summaryText()}
            </p>
          </div>
          <div style={{ display: 'flex', gap: '8px', 'align-items': 'center' }}>
            {() => {
              const rLabel = riskLabel();
              const rLevel = riskLevel();
              if (props.components?.Badge) {
                let riskHost: any;
                const badgeNode = props.components.Badge({
                  label: rLabel,
                  tone: rLevel === 'critical' || rLevel === 'high' ? 'danger' : rLevel === 'medium' ? 'warning' : 'success',
                  testId: 'risk-badge',
                });
                createEffect(() => {
                  syncSlotTestId(riskHost, 'risk-badge');
                });
                return (
                  <span
                    class="taac-risk-badge"
                    ref={(el: any) => {
                      riskHost = el;
                      syncSlotTestId(el, 'risk-badge');
                    }}
                    style={{ display: 'inline-flex' }}
                  >
                    {badgeNode as JSX.Element}
                  </span>
                );
              }
              return (
                <span class="taac-risk-badge" data-testid="risk-badge" style={() => badgeStyle()}>
                  {rLabel}
                </span>
              );
            }}
            {() => {
              const rev = isReversible();
              const revLabel = rev ? t().reversibleAction : t().irreversibleAction;
              if (props.components?.Badge) {
                let revHost: any;
                const revNode = props.components.Badge({
                  label: revLabel,
                  tone: rev ? 'info' : 'warning',
                  testId: 'reversibility-badge',
                });
                createEffect(() => {
                  syncSlotTestId(revHost, 'reversibility-badge');
                });
                return (
                  <span
                    class="taac-reversible-badge"
                    ref={(el: any) => {
                      revHost = el;
                      syncSlotTestId(el, 'reversibility-badge');
                    }}
                    style={{ display: 'inline-flex' }}
                  >
                    {revNode as JSX.Element}
                  </span>
                );
              }
              return (
                <span class="taac-reversible-badge" data-testid="reversibility-badge" style={() => reversibleBadgeStyle()}>
                  {revLabel}
                </span>
              );
            }}
          </div>
        </div>

        {/* Field-Level Change Summary */}
        {() => {
          const changes = fieldChanges();
          if (changes.length === 0) return null;
          const k = tok();
          return (
            <div
              data-testid="diff-field-changes"
              style={{
                background: k.bgSubtle,
                border: `1px solid ${k.border}`,
                'border-radius': '6px',
                padding: '12px',
                'margin-bottom': '12px',
              }}
            >
              <div
                style={{
                  'font-size': '11px',
                  'font-weight': '700',
                  color: k.textMuted,
                  'text-transform': 'uppercase',
                  'margin-bottom': '8px',
                }}
              >
                {`${t().changedFields} (${changes.length})`}
              </div>
              <div style={{ display: 'flex', 'flex-direction': 'column', gap: '6px' }}>
                {changes.map((change) => (
                  <div
                    data-testid={`diff-change-${change.field}`}
                    style={{
                      display: 'flex',
                      'justify-content': 'space-between',
                      'align-items': 'center',
                      'flex-wrap': 'wrap',
                      gap: '8px',
                      'font-size': '12px',
                      padding: '6px 8px',
                      background: k.surface,
                      border: `1px solid ${k.border}`,
                      'border-radius': '4px',
                    }}
                  >
                    <div style={{ display: 'flex', 'align-items': 'center', gap: '8px' }}>
                      <span style={{ 'font-weight': '600', color: k.textPrimary }}>
                        {loc() === 'ar' && change.labelAr ? change.labelAr : change.label}
                      </span>
                      <span
                        data-testid={`diff-change-type-${change.field}`}
                        style={{
                          'font-size': '11px',
                          'font-weight': '600',
                          color: changeTypeColor(change.changeType),
                        }}
                      >
                        {changeTypeLabel(change.changeType)}
                      </span>
                    </div>
                    <code
                      data-testid={`diff-change-delta-${change.field}`}
                      style={{
                        'font-family': k.fontMono,
                        'font-size': '12px',
                        color: k.textSecondary,
                        direction: 'ltr',
                        'unicode-bidi': 'isolate',
                      }}
                    >
                      {`${change.beforeFormatted} -> ${change.afterFormatted}`}
                    </code>
                  </div>
                ))}
              </div>
            </div>
          );
        }}

        {/* Before / After Panels & Technical Meta */}
        {() => {
          const renderPanels = () => (
            <div
              data-testid="diff-panels"
              style={{
                display: 'grid',
                'grid-template-columns': 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))',
                gap: '12px',
                'margin-bottom': '16px',
              }}
            >
              <div data-testid="diff-before-panel" style={() => diffBoxStyle(false)}>
                <div
                  style={{
                    'font-size': '11px',
                    'font-weight': '700',
                    color: tok().textMuted,
                    'text-transform': 'uppercase',
                    'margin-bottom': '6px',
                  }}
                >
                  {() => t().currentState}
                </div>
                <pre data-testid="diff-before-content" style={() => codeStyle(false)}>{() => beforeContent() ?? t().noDiffData}</pre>
              </div>

              <div data-testid="diff-after-panel" style={() => diffBoxStyle(true)}>
                <div
                  style={{
                    'font-size': '11px',
                    'font-weight': '700',
                    color: tok().accent,
                    'text-transform': 'uppercase',
                    'margin-bottom': '6px',
                  }}
                >
                  {() => t().targetState}
                </div>
                <pre data-testid="diff-after-content" style={() => codeStyle(true)}>{() => afterContent() ?? t().noDiffData}</pre>
              </div>
            </div>
          );

          const renderMetaBar = () => (
            <div
              style={{
                display: 'flex',
                'justify-content': 'space-between',
                'align-items': 'center',
                'flex-wrap': 'wrap',
                gap: '8px',
                'font-size': '12px',
                color: tok().textMuted,
                padding: '8px 12px',
                background: tok().bg,
                'border-radius': '6px',
                'margin-bottom': props.compact ? '0' : '20px',
              }}
            >
              <span data-testid="precondition-hash">
                {() => t().preconditionHash}:{' '}
                <code style={{ 'font-family': tok().fontMono, color: tok().textSecondary, direction: 'ltr', 'unicode-bidi': 'isolate' }}>
                  {() => (activeDiff()?.preconditionStateHash ? `${activeDiff()!.preconditionStateHash.slice(0, 16)}...` : 'n/a')}
                </code>
              </span>

              {() => (affectedRecords() !== undefined ? (
                <span data-testid="affected-records">
                  {t().affectedRecords}: {affectedRecords()}
                </span>
              ) : null)}
            </div>
          );

          if (props.compact) {
            const hasFieldChanges = fieldChanges().length > 0;
            return (
              <div>
                {!hasFieldChanges ? renderPanels() : null}
                <details data-testid="diff-technical-details" style={{ 'margin-bottom': '16px' }}>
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
                    {() => t().comparisonDetails}
                  </summary>
                  <div style={{ 'margin-top': '8px' }}>
                    {hasFieldChanges ? renderPanels() : null}
                    {renderMetaBar()}
                  </div>
                </details>
              </div>
            );
          }

          return (
            <div>
              {renderPanels()}
              {renderMetaBar()}
            </div>
          );
        }}

        {/* Single Focus Action Group */}
        <div style={{ display: 'flex', gap: '12px' }}>
          {() => {
            const cancelLbl = t().backToEdit;
            if (props.components?.Button) {
              let cancelHost: any;
              const cancelNode = props.components.Button({
                type: 'button',
                variant: 'secondary',
                disabled: Boolean(props.disabled || isExecuting()),
                label: cancelLbl,
                testId: 'diff-cancel-btn',
                ctaRole: 'secondary',
                onClick: handleCancel,
                style: { flex: '1', width: '100%' },
              });
              createEffect(() => {
                syncSlotTestId(cancelHost, 'diff-cancel-btn');
              });
              return (
                <div
                  ref={(el: any) => {
                    cancelHost = el;
                    syncSlotTestId(el, 'diff-cancel-btn');
                  }}
                  style={{ flex: '1', display: 'flex' }}
                >
                  {cancelNode as JSX.Element}
                </div>
              );
            }
            return (
              <button
                type="button"
                class="taac-secondary-cancel"
                data-testid="diff-cancel-btn"
                data-taac-cta="secondary"
                style={() => secondaryBtnStyle()}
                disabled={() => props.disabled || isExecuting()}
                onClick={handleCancel}
              >
                {() => t().backToEdit}
              </button>
            );
          }}

          {() => {
            const confirmLbl = isExecuting() ? t().applying : t().confirmAndApply;
            if (props.components?.Button) {
              let confirmHost: any;
              const confirmNode = props.components.Button({
                type: 'button',
                variant: 'primary',
                disabled: Boolean(props.disabled || isExecuting() || !canConfirm()),
                label: confirmLbl,
                testId: 'diff-confirm-btn',
                ctaRole: 'primary',
                onClick: handleConfirm,
                style: { flex: '1', width: '100%' },
              });
              createEffect(() => {
                syncSlotTestId(confirmHost, 'diff-confirm-btn');
              });
              return (
                <div
                  ref={(el: any) => {
                    confirmHost = el;
                    syncSlotTestId(el, 'diff-confirm-btn');
                  }}
                  style={{ flex: '2', display: 'flex' }}
                >
                  {confirmNode as JSX.Element}
                </div>
              );
            }
            return (
              <button
                type="button"
                class="taac-primary-confirm"
                data-testid="diff-confirm-btn"
                data-taac-cta="primary"
                style={() => primaryBtnStyle()}
                disabled={() => props.disabled || isExecuting() || !canConfirm()}
                onClick={handleConfirm}
              >
                {() => (isExecuting() ? t().applying : t().confirmAndApply)}
              </button>
            );
          }}
        </div>
      </div>
    );

    return (
      <div
        class={`taac-diff-card ${props.className ?? ''}`}
        data-testid="dry-run-diff-card"
        dir={() => resolvedDir()}
        style={() => containerStyle()}
      >
        {() =>
          props.components?.Card
            ? (props.components.Card({
                testId: 'dry-run-diff-card-slot',
                dir: resolvedDir(),
                children: renderBody(),
              }) as JSX.Element)
            : renderBody()
        }
      </div>
    );
  }) as unknown as JSX.Element;
}
