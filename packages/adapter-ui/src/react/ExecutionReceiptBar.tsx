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
import type { UiFormDescriptor, TaacUiTheme, TaacComponentSlots, TaacStylingMode } from '../types.ts';
import { resolveComponentStyleTokens } from '../theme.ts';
import type { ToolFormController } from '../headless/controller.ts';
import { formatReceiptTimestamp, joinTaacClasses, syncSlotTestId } from '../headless/helpers.ts';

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
  stylingMode?: TaacStylingMode | undefined;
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
  stylingMode = 'inline',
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
  const isClasses = stylingMode === 'classes';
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
      className="taac-receipt-meta taac-mono"
      data-taac-part="receipt-meta"
      data-taac-mono="true"
      style={
        isClasses
          ? undefined
          : {
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
              gap: '8px 16px',
              fontSize: '12px',
              padding: '12px',
              background: tok.bgSubtle,
              borderRadius: '6px',
              fontFamily: tok.fontMono,
            }
      }
    >
      {compact && displayToolId && (
        <div className="taac-receipt-meta-item">
          <span className="taac-receipt-meta-label" style={isClasses ? undefined : { color: tok.textMuted }}>
            {isAr ? 'الإجراء: ' : 'Action ID: '}
          </span>
          <span
            className="taac-receipt-meta-value taac-mono"
            data-taac-mono="true"
            style={
              isClasses
                ? undefined
                : { color: tok.textSecondary, direction: 'ltr', unicodeBidi: 'isolate' }
            }
          >
            {displayToolId}
          </span>
        </div>
      )}

      {receipt.inputHash && (
        <div className="taac-receipt-meta-item">
          <span className="taac-receipt-meta-label" style={isClasses ? undefined : { color: tok.textMuted }}>
            {isAr ? 'مدخلات: ' : 'Input: '}
          </span>
          <span
            data-testid="receipt-input-hash"
            className="taac-receipt-meta-value taac-mono"
            data-taac-mono="true"
            style={
              isClasses
                ? undefined
                : { color: tok.textSecondary, direction: 'ltr', unicodeBidi: 'isolate' }
            }
          >
            {receipt.inputHash.slice(0, 16)}...
          </span>
        </div>
      )}

      {receipt.outputHash && (
        <div className="taac-receipt-meta-item">
          <span className="taac-receipt-meta-label" style={isClasses ? undefined : { color: tok.textMuted }}>
            {isAr ? 'مخرجات: ' : 'Output: '}
          </span>
          <span
            data-testid="receipt-output-hash"
            className="taac-receipt-meta-value taac-mono"
            data-taac-mono="true"
            style={
              isClasses
                ? undefined
                : { color: tok.textSecondary, direction: 'ltr', unicodeBidi: 'isolate' }
            }
          >
            {receipt.outputHash.slice(0, 16)}...
          </span>
        </div>
      )}

      {!compact && receipt.idempotencyKey && (
        <div className="taac-receipt-meta-item">
          <span className="taac-receipt-meta-label" style={isClasses ? undefined : { color: tok.textMuted }}>
            {isAr ? 'الرقم المرجعي: ' : 'Reference ID: '}
          </span>
          <span
            className="taac-receipt-meta-value taac-mono"
            data-taac-mono="true"
            style={
              isClasses
                ? undefined
                : { color: tok.textSecondary, direction: 'ltr', unicodeBidi: 'isolate' }
            }
          >
            {receipt.idempotencyKey}
          </span>
        </div>
      )}

      {!compact && receipt.executedAtUnixMs && (
        <div className="taac-receipt-meta-item">
          <span className="taac-receipt-meta-label" style={isClasses ? undefined : { color: tok.textMuted }}>
            {isAr ? 'الوقت: ' : 'Executed: '}
          </span>
          <span
            data-testid="receipt-executed-at"
            className="taac-receipt-meta-value taac-mono"
            data-taac-mono="true"
            style={
              isClasses
                ? undefined
                : { color: tok.textSecondary, direction: 'ltr', unicodeBidi: 'isolate' }
            }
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
        className="taac-receipt-header"
        data-taac-part="receipt-header"
        style={
          isClasses
            ? undefined
            : {
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: '12px',
                marginBottom: '14px',
              }
        }
      >
        <div
          className="taac-receipt-status-group"
          style={
            isClasses
              ? undefined
              : { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }
          }
        >
          {components?.Badge ? (
            <span
              ref={(el) => syncSlotTestId(el, 'execution-status-badge')}
              className="taac-slot-host"
              style={isClasses ? undefined : { display: 'inline-flex' }}
            >
              {components.Badge({
                label: statusBadgeLabel,
                tone: isUndone ? 'info' : 'success',
                testId: 'execution-status-badge',
                className: 'taac-badge taac-status-badge',
                dataAttributes: {
                  'data-taac-part': 'status-badge',
                  'data-taac-tone': isUndone ? 'info' : 'success',
                  ...(isUndone ? { 'data-taac-undone': 'true' } : {}),
                },
              }) as React.ReactNode}
            </span>
          ) : (
            <span
              data-testid="execution-status-badge"
              data-taac-part="status-badge"
              data-taac-tone={isUndone ? 'info' : 'success'}
              data-taac-undone={isUndone ? 'true' : undefined}
              className="taac-badge taac-status-badge"
              style={
                isClasses
                  ? undefined
                  : {
                      fontSize: '12px',
                      fontWeight: 700,
                      padding: '4px 10px',
                      borderRadius: '4px',
                      background: isUndone ? tok.bgSubtle : tok.badgeSuccessBg,
                      color: isUndone ? tok.textMuted : tok.statusSuccess,
                      border: `1px solid ${isUndone ? tok.border : tok.statusSuccess}`,
                    }
              }
            >
              {statusBadgeLabel}
            </span>
          )}

          {!compact && displayToolId && (
            <span
              className="taac-receipt-tool-id taac-mono"
              data-taac-part="receipt-tool-id"
              data-taac-mono="true"
              style={
                isClasses
                  ? undefined
                  : {
                      fontSize: '13px',
                      color: tok.textSecondary,
                      fontFamily: tok.fontMono,
                      direction: 'ltr',
                      unicodeBidi: 'isolate',
                    }
              }
            >
              {displayToolId}
            </span>
          )}
        </div>

        {/* 1-Click Undo Button (Cleanly omitted for read-only tools per single-focus design) & Optional Dismiss */}
        {(hasUndoToken || onDismiss) && (
          <div
            className="taac-actions-row taac-receipt-actions"
            data-taac-part="actions-row"
            style={
              isClasses
                ? undefined
                : { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }
            }
          >
            {hasUndoToken &&
              (components?.Button ? (
                <div
                  ref={(el) => syncSlotTestId(el, 'receipt-undo-btn')}
                  className="taac-slot-host"
                  style={isClasses ? undefined : { display: 'inline-flex' }}
                >
                  {components.Button({
                    type: 'button',
                    variant: 'danger',
                    disabled: disabled || isUndoing || isUndone,
                    label: undoButtonLabel,
                    testId: 'receipt-undo-btn',
                    ctaRole: 'primary',
                    className: 'taac-btn taac-undo-btn',
                    dataAttributes: {
                      'data-taac-part': 'btn',
                      'data-taac-variant': 'danger',
                      'data-taac-cta': 'primary',
                      ...(isUndone ? { 'data-taac-undone': 'true' } : {}),
                    },
                    onClick: handleUndo,
                  }) as React.ReactNode}
                </div>
              ) : (
                <button
                  type="button"
                  className="taac-btn taac-undo-btn"
                  data-testid="receipt-undo-btn"
                  data-taac-part="btn"
                  data-taac-variant="danger"
                  data-taac-cta="primary"
                  data-taac-undone={isUndone ? 'true' : undefined}
                  onClick={handleUndo}
                  disabled={disabled || isUndoing || isUndone}
                  style={
                    isClasses
                      ? undefined
                      : {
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
                        }
                  }
                >
                  {undoButtonLabel}
                </button>
              ))}
            {onDismiss &&
              (components?.Button ? (
                <div
                  ref={(el) => syncSlotTestId(el, 'receipt-dismiss-btn')}
                  className="taac-slot-host"
                  style={isClasses ? undefined : { display: 'inline-flex' }}
                >
                  {components.Button({
                    type: 'button',
                    variant: 'secondary',
                    disabled: Boolean(disabled),
                    label: dismissLabel,
                    testId: 'receipt-dismiss-btn',
                    ctaRole: 'secondary',
                    className: 'taac-btn taac-dismiss-btn',
                    dataAttributes: {
                      'data-taac-part': 'btn',
                      'data-taac-variant': 'secondary',
                      'data-taac-cta': 'secondary',
                    },
                    onClick: () => {
                      if (!disabled) onDismiss();
                    },
                  }) as React.ReactNode}
                </div>
              ) : (
                <button
                  type="button"
                  className="taac-btn taac-dismiss-btn"
                  data-testid="receipt-dismiss-btn"
                  data-taac-part="btn"
                  data-taac-variant="secondary"
                  data-taac-cta="secondary"
                  onClick={() => {
                    if (!disabled) onDismiss();
                  }}
                  disabled={Boolean(disabled)}
                  style={
                    isClasses
                      ? undefined
                      : {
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
                        }
                  }
                >
                  {dismissLabel}
                </button>
              ))}
          </div>
        )}
      </div>

      {compact && receipt && (
        <div
          className="taac-receipt-compact-meta"
          data-taac-part="receipt-compact-meta"
          style={
            isClasses
              ? undefined
              : {
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: '8px 16px',
                  fontSize: '12px',
                  marginBottom: '8px',
                }
          }
        >
          {receipt.idempotencyKey && (
            <div className="taac-receipt-meta-item">
              <span className="taac-receipt-meta-label" style={isClasses ? undefined : { color: tok.textMuted }}>
                {isAr ? 'الرقم المرجعي: ' : 'Reference ID: '}
              </span>
              <span
                className="taac-receipt-meta-value taac-mono"
                data-taac-mono="true"
                style={
                  isClasses
                    ? undefined
                    : { color: tok.textSecondary, fontFamily: tok.fontMono, direction: 'ltr', unicodeBidi: 'isolate' }
                }
              >
                {receipt.idempotencyKey}
              </span>
            </div>
          )}
          {receipt.executedAtUnixMs && (
            <div className="taac-receipt-meta-item">
              <span className="taac-receipt-meta-label" style={isClasses ? undefined : { color: tok.textMuted }}>
                {isAr ? 'الوقت: ' : 'Executed: '}
              </span>
              <span
                data-testid="receipt-executed-at"
                className="taac-receipt-meta-value taac-mono"
                data-taac-mono="true"
                style={
                  isClasses
                    ? undefined
                    : { color: tok.textSecondary, direction: 'ltr', unicodeBidi: 'isolate' }
                }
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
          <details data-testid="receipt-technical-details" data-taac-part="details" className="taac-details">
            <summary
              className="taac-details-summary"
              data-taac-part="details-summary"
              style={
                isClasses
                  ? undefined
                  : {
                      display: 'inline-flex',
                      alignItems: 'center',
                      minHeight: tok.targetMin,
                      fontSize: '12px',
                      fontWeight: 600,
                      color: tok.textMuted,
                      cursor: 'pointer',
                      userSelect: 'none',
                    }
              }
            >
              {isAr ? 'معلومات إضافية' : 'Additional Details'}
            </summary>
            <div
              className="taac-details-body"
              data-taac-part="details-body"
              style={isClasses ? undefined : { marginTop: '8px' }}
            >
              {technicalMetaGrid}
            </div>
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
      data-taac-part="receipt-bar"
      data-taac-undone={isUndone ? 'true' : undefined}
      data-taac-compact={compact ? 'true' : undefined}
      data-taac-has-card-slot={hasCardSlot ? 'true' : undefined}
      dir={resolvedDir}
      className={joinTaacClasses('taac-receipt-bar', className)}
      style={
        isClasses
          ? style
          : {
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
            }
      }
    >
      {components?.Card
        ? (components.Card({
            testId: 'execution-receipt-bar-slot',
            dir: resolvedDir,
            className: 'taac-receipt-bar-slot',
            dataAttributes: {
              'data-taac-part': 'receipt-bar-slot',
              ...(isUndone ? { 'data-taac-undone': 'true' } : {}),
            },
            ...(isClasses || isUndone ? {} : { style: { borderColor: tok.statusSuccess } }),
            children: barInner,
          }) as React.ReactNode)
        : barInner}
    </div>
  );
}
