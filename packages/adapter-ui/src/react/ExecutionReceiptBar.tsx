'use client';
// SPDX-License-Identifier: Apache-2.0

/**
 * @j-tech-sa/taac-ui — React ExecutionReceiptBar Component
 *
 * Displays post-execution cryptographic receipt and 1-click Undo trigger:
 * - Execution digest, hashes, latency, and status badge
 * - Single 1-Click Undo button if reversible
 * - Transition to 'undone' on successful reversal
 * - Cleanly omitted for read-only tools per single-focus design
 * - Bilingual Support (English / Arabic)
 *
 * 100% browser-bundler-safe. Zero node:* imports.
 */

import React, { useSyncExternalStore } from 'react';
import type { ExecutionReceipt } from '@j-tech-sa/taac';
import type { UiFormDescriptor, TaacUiTheme, TaacComponentSlots } from '../types.ts';
import { resolveComponentStyleTokens } from '../theme.ts';
import type { ToolFormController } from '../headless/controller.ts';
import { formatReceiptTimestamp, syncSlotTestId } from '../headless/helpers.ts';

const EMPTY_SUB = () => () => {};

/** Props accepted by the React `<ExecutionReceiptBar />` component. */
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
  components?: TaacComponentSlots<React.ReactNode> | undefined;
  compact?: boolean | undefined;
  onUndo?: (() => void | Promise<void>) | undefined;
  onDismiss?: (() => void) | undefined;
  undoing?: boolean | undefined;
  undone?: boolean | undefined;
  loading?: boolean | undefined;
  disabled?: boolean | undefined;
  reversible?: boolean | undefined;
  className?: string | undefined;
  style?: React.CSSProperties | undefined;
}

/**
 * Renders a post-execution verification receipt bar with input/output hashes
 * and an optional 1-click Undo button for reversible mutating tools.
 */
export function ExecutionReceiptBar<
  TValues extends Record<string, any> = any,
  TOutput = any
>({
  controller,
  descriptor,
  receipt: propReceipt,
  locale = 'en',
  dir,
  theme,
  components,
  compact = false,
  onUndo,
  onDismiss,
  undoing = false,
  undone = false,
  loading = false,
  disabled = false,
  reversible,
  className,
  style,
}: ExecutionReceiptBarProps<TValues, TOutput>): React.ReactElement | null {
  const state = useSyncExternalStore(
    (onStoreChange) => (controller ? controller.subscribe(onStoreChange) : EMPTY_SUB()),
    () => controller?.state ?? null,
    () => controller?.state ?? null
  );

  const receipt = propReceipt ?? state?.executionReceipt ?? null;
  const isUndone = Boolean(
    undone || state?.status === 'undone' || controller?.state.status === 'undone'
  );
  const isUndoing = Boolean(
    undoing || loading || state?.status === 'undoing' || controller?.state.status === 'undoing'
  );
  if (!receipt && !isUndone) return null;

  const isAr = locale === 'ar';
  const resolvedDir = dir ?? (isAr ? 'rtl' : 'ltr');
  const tok = resolveComponentStyleTokens(theme);
  const effectiveReversible = reversible ?? (descriptor ? descriptor.mutates : undefined);
  const hasUndoToken = Boolean(receipt?.undoToken && effectiveReversible !== false);
  const displayToolId = receipt?.toolId || descriptor?.name;
  const dismissLabel = isAr ? 'إغلاق' : 'Dismiss';

  const handleUndo = async () => {
    if (
      disabled ||
      isUndoing ||
      isUndone ||
      controller?.state.status === 'undoing' ||
      controller?.state.status === 'undone'
    ) {
      return;
    }
    try {
      if (controller) {
        await controller.undo();
      }
      await onUndo?.();
    } catch {
      // Controller state is updated to 'error' and onError callback is dispatched
    }
  };

  const statusBadgeLabel = isUndone
    ? isAr
      ? 'تم التراجع عن العملية'
      : 'Operation Reverted'
    : isAr
    ? 'تم التنفيذ بنجاح'
    : 'Verified Execution';
  const undoButtonLabel = isUndoing
    ? isAr
      ? 'جاري التراجع...'
      : 'Reverting...'
    : isUndone
    ? isAr
      ? 'تم التراجع'
      : 'Reverted'
    : isAr
    ? 'تراجع عن التغييرات'
    : 'Revert Changes';

  const technicalMetaGrid = receipt ? (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
        gap: '8px 16px',
        fontSize: '12px',
        padding: '12px',
        background: tok.bgSubtle,
        borderRadius: '6px',
        fontFamily: tok.fontMono,
      }}
    >
      {compact && displayToolId && (
        <div>
          <span style={{ color: tok.textMuted }}>{isAr ? 'الإجراء: ' : 'Action ID: '}</span>
          <span style={{ color: tok.textSecondary, direction: 'ltr', unicodeBidi: 'isolate' }}>
            {displayToolId}
          </span>
        </div>
      )}

      {receipt.inputHash && (
        <div>
          <span style={{ color: tok.textMuted }}>{isAr ? 'مدخلات: ' : 'Input: '}</span>
          <span
            data-testid="receipt-input-hash"
            style={{ color: tok.textSecondary, direction: 'ltr', unicodeBidi: 'isolate' }}
          >
            {receipt.inputHash.slice(0, 16)}...
          </span>
        </div>
      )}

      {receipt.outputHash && (
        <div>
          <span style={{ color: tok.textMuted }}>{isAr ? 'مخرجات: ' : 'Output: '}</span>
          <span
            data-testid="receipt-output-hash"
            style={{ color: tok.textSecondary, direction: 'ltr', unicodeBidi: 'isolate' }}
          >
            {receipt.outputHash.slice(0, 16)}...
          </span>
        </div>
      )}

      {!compact && receipt.idempotencyKey && (
        <div>
          <span style={{ color: tok.textMuted }}>{isAr ? 'الرقم المرجعي: ' : 'Reference ID: '}</span>
          <span style={{ color: tok.textSecondary, direction: 'ltr', unicodeBidi: 'isolate' }}>
            {receipt.idempotencyKey}
          </span>
        </div>
      )}

      {!compact && receipt.executedAtUnixMs && (
        <div>
          <span style={{ color: tok.textMuted }}>{isAr ? 'الوقت: ' : 'Executed: '}</span>
          <span
            data-testid="receipt-executed-at"
            style={{ color: tok.textSecondary, direction: 'ltr', unicodeBidi: 'isolate' }}
          >
            {formatReceiptTimestamp(receipt.executedAtUnixMs, locale)}
          </span>
        </div>
      )}
    </div>
  ) : null;

  const barInner = (
    <>
      {/* Top Status Header */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px',
          marginBottom: '14px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          {components?.Badge ? (
            <span ref={(el) => syncSlotTestId(el, 'execution-status-badge')} style={{ display: 'inline-flex' }}>
              {components.Badge({
                label: statusBadgeLabel,
                tone: isUndone ? 'info' : 'success',
                testId: 'execution-status-badge',
              }) as React.ReactNode}
            </span>
          ) : (
            <span
              data-testid="execution-status-badge"
              style={{
                fontSize: '12px',
                fontWeight: 700,
                padding: '4px 10px',
                borderRadius: '4px',
                background: isUndone ? tok.bgSubtle : tok.badgeSuccessBg,
                color: isUndone ? tok.textMuted : tok.statusSuccess,
                border: `1px solid ${isUndone ? tok.border : tok.statusSuccess}`,
              }}
            >
              {statusBadgeLabel}
            </span>
          )}

          {!compact && displayToolId && (
            <span
              style={{
                fontSize: '13px',
                color: tok.textSecondary,
                fontFamily: tok.fontMono,
                direction: 'ltr',
                unicodeBidi: 'isolate',
              }}
            >
              {displayToolId}
            </span>
          )}
        </div>

        {/* 1-Click Undo Button (Cleanly omitted for read-only tools per single-focus design) & Optional Dismiss */}
        {(hasUndoToken || onDismiss) && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            {hasUndoToken &&
              (components?.Button ? (
                <div ref={(el) => syncSlotTestId(el, 'receipt-undo-btn')} style={{ display: 'inline-flex' }}>
                  {components.Button({
                    type: 'button',
                    variant: 'danger',
                    disabled: disabled || isUndoing || isUndone,
                    label: undoButtonLabel,
                    testId: 'receipt-undo-btn',
                    ctaRole: 'primary',
                    onClick: handleUndo,
                  }) as React.ReactNode}
                </div>
              ) : (
                <button
                  type="button"
                  data-testid="receipt-undo-btn"
                  data-taac-cta="primary"
                  onClick={handleUndo}
                  disabled={disabled || isUndoing || isUndone}
                  style={{
                    padding: '8px 16px',
                    minHeight: tok.targetMin,
                    background: isUndone ? 'transparent' : tok.badgeErrorBg,
                    color: isUndone ? tok.textMuted : tok.statusError,
                    border: `1px solid ${isUndone ? tok.border : tok.statusError}`,
                    borderRadius: '6px',
                    fontSize: '13px',
                    fontWeight: 600,
                    cursor: disabled || isUndoing || isUndone ? 'not-allowed' : 'pointer',
                    fontFamily: tok.fontUi,
                    transition: 'all 0.15s ease',
                  }}
                >
                  {undoButtonLabel}
                </button>
              ))}
            {onDismiss &&
              (components?.Button ? (
                <div ref={(el) => syncSlotTestId(el, 'receipt-dismiss-btn')} style={{ display: 'inline-flex' }}>
                  {components.Button({
                    type: 'button',
                    variant: 'secondary',
                    disabled: Boolean(disabled),
                    label: dismissLabel,
                    testId: 'receipt-dismiss-btn',
                    ctaRole: 'secondary',
                    onClick: () => {
                      if (!disabled) onDismiss();
                    },
                  }) as React.ReactNode}
                </div>
              ) : (
                <button
                  type="button"
                  data-testid="receipt-dismiss-btn"
                  data-taac-cta="secondary"
                  onClick={() => {
                    if (!disabled) onDismiss();
                  }}
                  disabled={Boolean(disabled)}
                  style={{
                    padding: '8px 16px',
                    minHeight: tok.targetMin,
                    background: 'transparent',
                    color: tok.textSecondary,
                    border: `1px solid ${tok.border}`,
                    borderRadius: '6px',
                    fontSize: '13px',
                    fontWeight: 600,
                    cursor: disabled ? 'not-allowed' : 'pointer',
                    opacity: disabled ? 0.6 : 1,
                    fontFamily: tok.fontUi,
                  }}
                >
                  {dismissLabel}
                </button>
              ))}
          </div>
        )}
      </div>

      {compact && receipt && (
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: '8px 16px',
            fontSize: '12px',
            marginBottom: '8px',
          }}
        >
          {receipt.idempotencyKey && (
            <div>
              <span style={{ color: tok.textMuted }}>{isAr ? 'الرقم المرجعي: ' : 'Reference ID: '}</span>
              <span style={{ color: tok.textSecondary, fontFamily: tok.fontMono, direction: 'ltr', unicodeBidi: 'isolate' }}>
                {receipt.idempotencyKey}
              </span>
            </div>
          )}
          {receipt.executedAtUnixMs && (
            <div>
              <span style={{ color: tok.textMuted }}>{isAr ? 'الوقت: ' : 'Executed: '}</span>
              <span
                data-testid="receipt-executed-at"
                style={{ color: tok.textSecondary, direction: 'ltr', unicodeBidi: 'isolate' }}
              >
                {formatReceiptTimestamp(receipt.executedAtUnixMs, locale)}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Cryptographic Hashes & Receipt Details */}
      {technicalMetaGrid &&
        (compact ? (
          <details data-testid="receipt-technical-details">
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
              {isAr ? 'معلومات إضافية' : 'Additional Details'}
            </summary>
            <div style={{ marginTop: '8px' }}>{technicalMetaGrid}</div>
          </details>
        ) : (
          technicalMetaGrid
        ))}
    </>
  );

  const hasCardSlot = Boolean(components?.Card);
  return (
    <div
      data-testid="execution-receipt-bar"
      dir={resolvedDir}
      className={className}
      style={{
        ...(tok.rootCssVarOverrides as React.CSSProperties),
        background: hasCardSlot ? 'transparent' : tok.surface,
        backdropFilter: hasCardSlot ? undefined : tok.backdropFilter,
        border: hasCardSlot ? 'none' : `1px solid ${isUndone ? tok.border : tok.statusSuccess}`,
        borderRadius: tok.radius,
        padding: hasCardSlot ? '0' : '20px 24px',
        fontFamily: tok.fontUi,
        color: tok.textPrimary,
        direction: resolvedDir,
        boxSizing: 'border-box',
        ...style,
      }}
    >
      {components?.Card
        ? (components.Card({
            testId: 'execution-receipt-bar-slot',
            dir: resolvedDir,
            style: isUndone ? undefined : { borderColor: tok.statusSuccess },
            children: barInner,
          }) as React.ReactNode)
        : barInner}
    </div>
  );
}
