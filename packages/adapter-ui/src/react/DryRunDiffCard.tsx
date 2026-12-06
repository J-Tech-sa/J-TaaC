'use client';
// SPDX-License-Identifier: Apache-2.0

/**
 * @j-tech-sa/taac-ui — React DryRunDiffCard Component
 *
 * Pre-execution preview diff card displaying:
 * - Summary & Structured before/after state diff in monospace
 * - Risk Level Badge ('low' | 'medium' | 'high' | 'critical')
 * - Reversibility Badge ('Reversible' vs 'Irreversible')
 * - Precondition State Hash
 * - Single-focus surface: Exactly 1 primary "Confirm & Apply" CTA button
 * - Bilingual Support (English / Arabic)
 *
 * 100% browser-bundler-safe. Zero node:* imports.
 */

import React, { useSyncExternalStore } from 'react';
import { computeDryRunFieldChanges, type DryRunChangeType, type DryRunReceipt } from '@j-tech-sa/taac';
import type { UiFormDescriptor, TaacUiTheme, TaacComponentSlots } from '../types.ts';
import { resolveComponentStyleTokens } from '../theme.ts';
import type { ToolFormController } from '../headless/controller.ts';
import { maskDiffPayloadForDisplay, maskFreeTextForUi, syncSlotTestId } from '../headless/helpers.ts';

const EMPTY_SUB = () => () => {};

/** Props accepted by the React `<DryRunDiffCard />` component. */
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
  components?: TaacComponentSlots<React.ReactNode> | undefined;
  compact?: boolean | undefined;
  loading?: boolean | undefined;
  disabled?: boolean | undefined;
  onConfirm?: (() => void | Promise<void>) | undefined;
  onCancel?: (() => void) | undefined;
  className?: string | undefined;
  style?: React.CSSProperties | undefined;
}

/**
 * Renders a pre-execution change preview with risk and reversibility badges,
 * PDPL-masked before/after diffs, and a single primary confirmation CTA.
 */
export function DryRunDiffCard<
  TValues extends Record<string, any> = any,
  TOutput = any
>({
  controller,
  descriptor,
  diff: propDiff,
  locale = 'en',
  dir,
  theme,
  components,
  compact = false,
  loading = false,
  disabled = false,
  onConfirm,
  onCancel,
  className,
  style,
}: DryRunDiffCardProps<TValues, TOutput>): React.ReactElement | null {
  const state = useSyncExternalStore(
    (onStoreChange) => (controller ? controller.subscribe(onStoreChange) : EMPTY_SUB()),
    () => controller?.state ?? null,
    () => controller?.state ?? null
  );

  const diff = propDiff ?? state?.dryRunDiff ?? null;
  if (!diff) return null;

  const isAr = locale === 'ar';
  const resolvedDir = dir ?? (isAr ? 'rtl' : 'ltr');
  const tok = resolveComponentStyleTokens(theme);
  const isExecuting = Boolean(
    loading || state?.status === 'executing' || state?.status === 'validating'
  );
  const canConfirm = diff.canExecute !== false;
  const risk = diff.riskLevel ?? descriptor?.riskLevel ?? 'medium';
  const riskBadge = tok.theme.riskBadges[risk] ?? tok.theme.riskBadges.medium;
  const isReversible = diff.reversible !== false;
  const affectedRecords = diff.affectedRecords;
  const fieldChanges = computeDryRunFieldChanges(diff, { descriptor });
  const maskedBefore =
    diff.diff?.before !== undefined && diff.diff?.before !== null
      ? maskDiffPayloadForDisplay(diff.diff.before, descriptor)
      : null;
  const maskedAfter =
    diff.diff?.after !== undefined && diff.diff?.after !== null
      ? maskDiffPayloadForDisplay(diff.diff.after, descriptor)
      : null;
  const summaryText = diff.summary
    ? maskFreeTextForUi(diff.summary)
    : isAr
    ? 'تأكد من صحة التغييرات قبل التطبيق النهائي.'
    : 'Review proposed changes before applying.';

  const changeTypeLabel = (ct: DryRunChangeType): string => {
    if (ct === 'added') return isAr ? 'إضافة' : 'Added';
    if (ct === 'removed') return isAr ? 'حذف' : 'Removed';
    return isAr ? 'تحديث' : 'Updated';
  };

  const changeTypeColor = (ct: DryRunChangeType): string => {
    if (ct === 'added') return tok.statusSuccess;
    if (ct === 'removed') return tok.statusError;
    return tok.accent;
  };

  const handleConfirm = async () => {
    if (
      disabled ||
      !canConfirm ||
      isExecuting ||
      controller?.state.status === 'executing' ||
      controller?.state.status === 'validating'
    ) {
      return;
    }
    try {
      if (controller) {
        const receipt = await controller.execute();
        if (!receipt) return;
      }
      await onConfirm?.();
    } catch {
      // Controller state is updated to 'error' and onError callback is dispatched
    }
  };

  const handleCancel = () => {
    if (disabled || isExecuting) return;
    controller?.returnToEdit();
    onCancel?.();
  };

  const riskLabel = isAr ? riskBadge.labelAr : riskBadge.labelEn;
  const revLabel = isReversible
    ? isAr
      ? 'قابل للتراجع'
      : 'Reversible'
    : isAr
    ? 'غير قابل للتراجع'
    : 'Irreversible';
  const cancelLabel = isAr ? 'العودة للتعديل' : 'Back to Edit';
  const confirmLabel = isExecuting
    ? isAr
      ? 'جاري التطبيق...'
      : 'Applying Changes...'
    : isAr
    ? 'تأكيد وتطبيق'
    : 'Confirm & Apply';
  const riskBadgeColor =
    risk === 'critical' || risk === 'high'
      ? tok.statusError
      : risk === 'medium'
      ? tok.statusWarning
      : tok.statusSuccess;
  const riskBadgeBg =
    theme === undefined
      ? risk === 'critical' || risk === 'high'
        ? tok.badgeErrorBg
        : risk === 'medium'
        ? tok.badgeWarningBg
        : tok.badgeSuccessBg
      : riskBadge.background;
  const riskBadgeBorder = theme === undefined ? riskBadgeColor : riskBadge.border;

  const panelsNode = (
    <div
      data-testid="diff-panels"
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))',
        gap: '12px',
        marginBottom: '16px',
      }}
    >
      {/* Before State */}
      <div
        data-testid="diff-before-panel"
        style={{
          background: tok.bgSubtle,
          border: `1px solid ${tok.border}`,
          borderRadius: '6px',
          padding: '12px',
          minWidth: 0,
        }}
      >
        <div
          style={{
            fontSize: '11px',
            fontWeight: 700,
            color: tok.textMuted,
            textTransform: 'uppercase',
            marginBottom: '6px',
          }}
        >
          {isAr ? 'الحالة الحالية (قبل)' : 'Current State (Before)'}
        </div>
        <pre
          data-testid="diff-before-content"
          style={{
            margin: 0,
            fontSize: '12px',
            direction: 'ltr',
            unicodeBidi: 'isolate',
            textAlign: 'left',
            fontFamily: tok.fontMono,
            color: tok.textSecondary,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-all',
          }}
        >
          {maskedBefore !== null
            ? JSON.stringify(maskedBefore, null, 2)
            : isAr
            ? 'لا توجد بيانات سابقة'
            : 'No previous state'}
        </pre>
      </div>

      {/* After State */}
      <div
        data-testid="diff-after-panel"
        style={{
          background: tok.bgSubtle,
          border: `1px solid ${tok.accent}`,
          borderRadius: '6px',
          padding: '12px',
          minWidth: 0,
        }}
      >
        <div
          style={{
            fontSize: '11px',
            fontWeight: 700,
            color: tok.accent,
            textTransform: 'uppercase',
            marginBottom: '6px',
          }}
        >
          {isAr ? 'الحالة الجديدة (بعد)' : 'Proposed State (After)'}
        </div>
        <pre
          data-testid="diff-after-content"
          style={{
            margin: 0,
            fontSize: '12px',
            direction: 'ltr',
            unicodeBidi: 'isolate',
            textAlign: 'left',
            fontFamily: tok.fontMono,
            color: tok.textPrimary,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-all',
          }}
        >
          {maskedAfter !== null
            ? JSON.stringify(maskedAfter, null, 2)
            : isAr
            ? 'لا توجد تغييرات'
            : 'No changes'}
        </pre>
      </div>
    </div>
  );

  const metaBarNode = (
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '8px',
        fontSize: '12px',
        color: tok.textMuted,
        padding: '8px 12px',
        background: tok.bg,
        borderRadius: '6px',
        marginBottom: compact ? '0' : '20px',
      }}
    >
      <span data-testid="precondition-hash">
        {isAr ? 'فحص الحالة: ' : 'State Check: '}
        <code style={{ fontFamily: tok.fontMono, color: tok.textSecondary, direction: 'ltr', unicodeBidi: 'isolate' }}>
          {diff.preconditionStateHash ? `${diff.preconditionStateHash.slice(0, 16)}...` : 'n/a'}
        </code>
      </span>

      {affectedRecords !== undefined && (
        <span data-testid="affected-records">
          {isAr ? `السجلات المتأثرة: ${affectedRecords}` : `Affected Records: ${affectedRecords}`}
        </span>
      )}
    </div>
  );

  const cardInner = (
    <>
      {/* Header: Title + Risk & Reversibility Badges */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          flexWrap: 'wrap',
          gap: '12px',
          marginBottom: '16px',
        }}
      >
        <div>
          <h3
            style={{
              margin: '0 0 6px 0',
              fontSize: '18px',
              fontWeight: 700,
              color: tok.textPrimary,
            }}
          >
            {isAr ? 'معاينة التغييرات المقترحة' : 'Review Proposed Changes'}
          </h3>
          <p
            style={{
              margin: 0,
              fontSize: '13px',
              color: tok.textSecondary,
            }}
          >
            {summaryText}
          </p>
        </div>

        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          {/* Risk Level Badge */}
          {components?.Badge ? (
            <span ref={(el) => syncSlotTestId(el, 'risk-badge')} style={{ display: 'inline-flex' }}>
              {components.Badge({
                label: riskLabel,
                tone: risk === 'critical' || risk === 'high' ? 'danger' : risk === 'medium' ? 'warning' : 'success',
                testId: 'risk-badge',
              }) as React.ReactNode}
            </span>
          ) : (
            <span
              data-testid="risk-badge"
              style={{
                fontSize: '12px',
                fontWeight: 600,
                padding: '4px 8px',
                borderRadius: '4px',
                background: riskBadgeBg,
                color: theme === undefined ? riskBadgeColor : riskBadge.color,
                border: `1px solid ${riskBadgeBorder}`,
              }}
            >
              {riskLabel}
            </span>
          )}

          {/* Reversibility Badge */}
          {components?.Badge ? (
            <span ref={(el) => syncSlotTestId(el, 'reversibility-badge')} style={{ display: 'inline-flex' }}>
              {components.Badge({
                label: revLabel,
                tone: isReversible ? 'info' : 'warning',
                testId: 'reversibility-badge',
              }) as React.ReactNode}
            </span>
          ) : (
            <span
              data-testid="reversibility-badge"
              style={{
                fontSize: '12px',
                fontWeight: 600,
                padding: '4px 8px',
                borderRadius: '4px',
                background: isReversible
                  ? tok.surfaceCard
                  : theme === undefined
                  ? tok.badgeWarningBg
                  : tok.theme.riskBadges.medium.background,
                color: isReversible
                  ? tok.textSecondary
                  : theme === undefined
                  ? tok.statusWarning
                  : tok.theme.riskBadges.medium.color,
                border: `1px solid ${
                  isReversible
                    ? tok.border
                    : theme === undefined
                    ? tok.statusWarning
                    : tok.theme.riskBadges.medium.border
                }`,
              }}
            >
              {revLabel}
            </span>
          )}
        </div>
      </div>

      {/* Field-Level Change Summary */}
      {fieldChanges.length > 0 && (
        <div
          data-testid="diff-field-changes"
          style={{
            background: tok.bgSubtle,
            border: `1px solid ${tok.border}`,
            borderRadius: '6px',
            padding: '12px',
            marginBottom: '12px',
          }}
        >
          <div
            style={{
              fontSize: '11px',
              fontWeight: 700,
              color: tok.textMuted,
              textTransform: 'uppercase',
              marginBottom: '8px',
            }}
          >
            {isAr ? `الحقول المتغيرة (${fieldChanges.length})` : `Changed Fields (${fieldChanges.length})`}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {fieldChanges.map((change) => (
              <div
                key={change.field}
                data-testid={`diff-change-${change.field}`}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '8px',
                  fontSize: '12px',
                  padding: '6px 8px',
                  background: tok.surface,
                  border: `1px solid ${tok.border}`,
                  borderRadius: '4px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span style={{ fontWeight: 600, color: tok.textPrimary }}>
                    {isAr && change.labelAr ? change.labelAr : change.label}
                  </span>
                  <span
                    data-testid={`diff-change-type-${change.field}`}
                    style={{
                      fontSize: '11px',
                      fontWeight: 600,
                      color: changeTypeColor(change.changeType),
                    }}
                  >
                    {changeTypeLabel(change.changeType)}
                  </span>
                </div>
                <code
                  data-testid={`diff-change-delta-${change.field}`}
                  style={{
                    fontFamily: tok.fontMono,
                    fontSize: '12px',
                    color: tok.textSecondary,
                    direction: 'ltr',
                    unicodeBidi: 'isolate',
                  }}
                >
                  {`${change.beforeFormatted} -> ${change.afterFormatted}`}
                </code>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Structured Before/After Diff Panels & Technical Details */}
      {compact ? (
        <>
          {fieldChanges.length === 0 && panelsNode}
          <details data-testid="diff-technical-details" style={{ marginBottom: '16px' }}>
            <summary
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                minHeight: tok.targetMin,
                fontSize: '12px',
                fontWeight: 600,
                color: tok.textMuted,
                cursor: 'pointer',
                userSelect: 'none',
              }}
            >
              {isAr ? 'تفاصيل المقارنة' : 'Comparison Details'}
            </summary>
            <div style={{ marginTop: '8px' }}>
              {fieldChanges.length > 0 && panelsNode}
              {metaBarNode}
            </div>
          </details>
        </>
      ) : (
        <>
          {panelsNode}
          {metaBarNode}
        </>
      )}

      {/* Single Focus Action Footer */}
      <div style={{ display: 'flex', gap: '12px' }}>
        {components?.Button ? (
          <div ref={(el) => syncSlotTestId(el, 'diff-cancel-btn')} style={{ flex: '1', display: 'flex' }}>
            {components.Button({
              type: 'button',
              variant: 'secondary',
              disabled: disabled || isExecuting,
              label: cancelLabel,
              testId: 'diff-cancel-btn',
              ctaRole: 'secondary',
              onClick: handleCancel,
              style: { flex: '1', width: '100%' },
            }) as React.ReactNode}
          </div>
        ) : (
          <button
            type="button"
            data-testid="diff-cancel-btn"
            data-taac-cta="secondary"
            onClick={handleCancel}
            disabled={disabled || isExecuting}
            style={{
              flex: '1',
              padding: '12px 16px',
              minHeight: tok.targetMin,
              background: 'transparent',
              color: tok.textSecondary,
              border: `1px solid ${tok.border}`,
              borderRadius: '6px',
              fontSize: '14px',
              fontWeight: 600,
              cursor: disabled || isExecuting ? 'not-allowed' : 'pointer',
              fontFamily: tok.fontUi,
            }}
          >
            {cancelLabel}
          </button>
        )}

        {components?.Button ? (
          <div ref={(el) => syncSlotTestId(el, 'diff-confirm-btn')} style={{ flex: '2', display: 'flex' }}>
            {components.Button({
              type: 'button',
              variant: 'primary',
              disabled: disabled || isExecuting || !canConfirm,
              label: confirmLabel,
              testId: 'diff-confirm-btn',
              ctaRole: 'primary',
              onClick: handleConfirm,
              style: { flex: '1', width: '100%' },
            }) as React.ReactNode}
          </div>
        ) : (
          <button
            type="button"
            data-testid="diff-confirm-btn"
            data-taac-cta="primary"
            onClick={handleConfirm}
            disabled={disabled || isExecuting || !canConfirm}
            style={{
              flex: '2',
              padding: '12px 20px',
              minHeight: tok.targetMin,
              background: tok.accent,
              color: tok.accentFg,
              border: 'none',
              borderRadius: '6px',
              fontSize: '14px',
              fontWeight: 700,
              cursor: disabled || isExecuting || !canConfirm ? 'not-allowed' : 'pointer',
              opacity: disabled || isExecuting || !canConfirm ? 0.65 : 1,
              fontFamily: tok.fontUi,
            }}
          >
            {confirmLabel}
          </button>
        )}
      </div>
    </>
  );

  const hasCardSlot = Boolean(components?.Card);
  return (
    <div
      data-testid="dry-run-diff-card"
      dir={resolvedDir}
      className={className}
      style={{
        ...(tok.rootCssVarOverrides as React.CSSProperties),
        background: hasCardSlot ? 'transparent' : tok.surface,
        backdropFilter: hasCardSlot ? undefined : tok.backdropFilter,
        border: hasCardSlot ? 'none' : `1px solid ${tok.border}`,
        borderRadius: tok.radius,
        padding: hasCardSlot ? '0' : '24px',
        fontFamily: tok.fontUi,
        color: tok.textPrimary,
        direction: resolvedDir,
        boxSizing: 'border-box',
        ...style,
      }}
    >
      {components?.Card
        ? (components.Card({
            testId: 'dry-run-diff-card-slot',
            dir: resolvedDir,
            children: cardInner,
          }) as React.ReactNode)
        : cardInner}
    </div>
  );
}
