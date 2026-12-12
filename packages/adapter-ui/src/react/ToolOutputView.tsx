'use client';
// SPDX-License-Identifier: Apache-2.0

/**
 * @j-tech-sa/taac-ui — React ToolOutputView Component
 *
 * Renders structured query/tool execution output (`table` | `kv` | `cards`)
 * declared via `outputDescriptor` on `defineTool()`.
 * Adheres strictly to 70/20/10 visual tokens, pointer-first no-shortcut interaction, single-focus actions, plain-language copy, and Saudi PDPL Art. 29.
 * 100% browser-bundler-safe. Zero node:* imports.
 */

import React from 'react';
import type { UiOutputDescriptor, TaacUiTheme, TaacComponentSlots, TaacStylingMode } from '../types.ts';
import { resolveComponentStyleTokens } from '../theme.ts';
import {
  extractOutputRows,
  resolveOutputColumns,
  formatOutputCell,
  joinTaacClasses,
  syncSlotTestId,
} from '../headless/helpers.ts';

/** Props accepted by the React `<ToolOutputView />` component. */
export interface ToolOutputViewProps {
  descriptor: UiOutputDescriptor;
  data: unknown;
  locale?: 'en' | 'ar' | undefined;
  dir?: 'ltr' | 'rtl' | undefined;
  theme?: TaacUiTheme | undefined;
  components?: TaacComponentSlots<React.ReactNode> | undefined;
  stylingMode?: TaacStylingMode | undefined;
  className?: string | undefined;
  style?: React.CSSProperties | undefined;
}

/**
 * Renders structured tool output payloads as a `table`, `kv` list, or `cards` grid
 * with Saudi PDPL Article 29 cell masking and bilingual RTL support.
 */
export function ToolOutputView({
  descriptor,
  data,
  locale = 'en',
  dir,
  theme,
  components,
  stylingMode = 'inline',
  className,
  style,
}: ToolOutputViewProps): React.ReactElement {
  const isAr = locale === 'ar';
  const resolvedDir = dir ?? (isAr ? 'rtl' : 'ltr');
  const isClasses = stylingMode === 'classes';
  const tok = resolveComponentStyleTokens(theme);
  const rows = extractOutputRows(data, descriptor);
  const columns = resolveOutputColumns(rows, descriptor);
  const emptyText = isAr
    ? descriptor.emptyMessageAr ?? 'لا توجد سجلات'
    : descriptor.emptyMessage ?? 'No records found';
  const titleText = isAr
    ? descriptor.titleAr ?? descriptor.title
    : descriptor.title;

  const slotHostStyle: React.CSSProperties = {
    ...(tok.rootCssVarOverrides as React.CSSProperties),
    fontFamily: tok.fontUi,
    color: tok.textPrimary,
    direction: resolvedDir,
    boxSizing: 'border-box',
    ...style,
  };

  const containerStyle: React.CSSProperties = {
    ...slotHostStyle,
    background: tok.surface,
    backdropFilter: tok.backdropFilter,
    border: `1px solid ${tok.border}`,
    borderRadius: tok.radius,
    padding: '16px',
  };

  const renderContent = () => {
    if (rows.length === 0) {
      return (
        <div
          data-testid="output-empty-state"
          data-taac-part="output-empty"
          className="taac-output-empty"
          style={
            isClasses
              ? undefined
              : {
                  padding: '16px',
                  textAlign: 'center',
                  color: tok.textMuted,
                  fontSize: '13px',
                }
          }
        >
          {emptyText}
        </div>
      );
    }

    if (descriptor.kind === 'kv') {
      const firstRow = rows[0] ?? {};
      return (
        <dl
          data-testid="output-kv-list"
          data-taac-part="output-kv"
          className="taac-output-kv"
          style={
            isClasses
              ? undefined
              : {
                  margin: 0,
                  display: 'grid',
                  gridTemplateColumns: 'minmax(120px, 1fr) 2fr',
                  gap: '10px 16px',
                  fontSize: '13px',
                }
          }
        >
          {columns.map((col) => {
            const isMono = Boolean(col.mono || col.isPii);
            return (
              <React.Fragment key={col.key}>
                <dt
                  className="taac-output-kv-term"
                  style={isClasses ? undefined : { fontWeight: 600, color: tok.textSecondary }}
                >
                  {isAr && col.labelAr ? col.labelAr : col.label}
                </dt>
                <dd
                  data-testid={`output-kv-${col.key}`}
                  data-taac-mono={isMono ? 'true' : undefined}
                  className={joinTaacClasses('taac-output-kv-value', isMono && 'taac-mono')}
                  style={
                    isClasses
                      ? undefined
                      : {
                          margin: 0,
                          color: tok.textPrimary,
                          fontFamily: isMono ? tok.fontMono : tok.fontUi,
                          direction: isMono ? 'ltr' : resolvedDir,
                          unicodeBidi: isMono ? 'isolate' : undefined,
                        }
                  }
                >
                  {formatOutputCell(firstRow[col.key], col)}
                </dd>
              </React.Fragment>
            );
          })}
        </dl>
      );
    }

    if (descriptor.kind === 'cards') {
      return (
        <div
          data-testid="output-cards-grid"
          data-taac-part="output-cards"
          className="taac-output-cards"
          style={
            isClasses
              ? undefined
              : {
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
                  gap: '12px',
                }
          }
        >
          {rows.map((row, rowIdx) => {
            const inner = (
              <div
                className="taac-output-card-rows"
                style={
                  isClasses
                    ? undefined
                    : {
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '6px',
                      }
                }
              >
                {columns.map((col) => {
                  const isMono = Boolean(col.mono || col.isPii);
                  return (
                    <div
                      key={col.key}
                      className="taac-output-card-row"
                      style={
                        isClasses
                          ? undefined
                          : {
                              display: 'flex',
                              justifyContent: 'space-between',
                              gap: '8px',
                              fontSize: '13px',
                            }
                      }
                    >
                      <span
                        className="taac-output-card-label"
                        style={isClasses ? undefined : { color: tok.textSecondary, fontWeight: 600 }}
                      >
                        {isAr && col.labelAr ? col.labelAr : col.label}
                      </span>
                      <span
                        className={joinTaacClasses('taac-output-card-value', isMono && 'taac-mono')}
                        data-taac-mono={isMono ? 'true' : undefined}
                        style={
                          isClasses
                            ? undefined
                            : {
                                color: tok.textPrimary,
                                fontFamily: isMono ? tok.fontMono : tok.fontUi,
                                direction: isMono ? 'ltr' : resolvedDir,
                                unicodeBidi: isMono ? 'isolate' : undefined,
                              }
                        }
                      >
                        {formatOutputCell(row[col.key], col)}
                      </span>
                    </div>
                  );
                })}
              </div>
            );
            const cardStyle: React.CSSProperties = {
              background: tok.bgSubtle,
              border: `1px solid ${tok.border}`,
              borderRadius: '6px',
              padding: '12px',
            };
            if (components?.Card) {
              const tid = `output-card-${rowIdx}`;
              return (
                <div
                  key={rowIdx}
                  ref={(el) => syncSlotTestId(el, tid)}
                  className="taac-slot-host taac-slot-host-contents"
                  style={isClasses ? undefined : { display: 'contents' }}
                >
                  {components.Card({
                    testId: tid,
                    dir: resolvedDir,
                    className: 'taac-output-card',
                    dataAttributes: { 'data-taac-part': 'output-card' },
                    ...(isClasses ? {} : { style: { padding: '12px' } }),
                    children: inner,
                  })}
                </div>
              );
            }
            return (
              <div
                key={rowIdx}
                data-testid={`output-card-${rowIdx}`}
                data-taac-part="output-card"
                className="taac-output-card"
                style={isClasses ? undefined : cardStyle}
              >
                {inner}
              </div>
            );
          })}
        </div>
      );
    }

    // Default: 'table'
    return (
      <div
        className="taac-output-table-wrap"
        data-taac-part="output-table-wrap"
        style={isClasses ? undefined : { overflowX: 'auto' }}
      >
        <table
          data-testid="output-table"
          data-taac-part="output-table"
          className="taac-output-table"
          style={
            isClasses
              ? undefined
              : {
                  width: '100%',
                  borderCollapse: 'collapse',
                  fontSize: '13px',
                }
          }
        >
          <thead>
            <tr>
              {columns.map((col) => (
                <th
                  key={col.key}
                  className="taac-output-th"
                  style={
                    isClasses
                      ? undefined
                      : {
                          textAlign: 'start',
                          padding: '8px 10px',
                          borderBottom: `1px solid ${tok.border}`,
                          color: tok.textSecondary,
                          fontWeight: 600,
                        }
                  }
                >
                  {isAr && col.labelAr ? col.labelAr : col.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rowIdx) => (
              <tr key={rowIdx} data-testid={`output-row-${rowIdx}`}>
                {columns.map((col) => {
                  const isMono = Boolean(col.mono || col.isPii);
                  return (
                    <td
                      key={col.key}
                      data-testid={`output-cell-${rowIdx}-${col.key}`}
                      data-taac-mono={isMono ? 'true' : undefined}
                      className={joinTaacClasses('taac-output-td', isMono && 'taac-mono')}
                      style={
                        isClasses
                          ? undefined
                          : {
                              padding: '8px 10px',
                              borderBottom: `1px solid ${tok.border}`,
                              color: tok.textPrimary,
                              fontFamily: isMono ? tok.fontMono : tok.fontUi,
                              direction: isMono ? 'ltr' : resolvedDir,
                              unicodeBidi: isMono ? 'isolate' : undefined,
                            }
                      }
                    >
                      {formatOutputCell(row[col.key], col)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  };

  const fullBody = (
    <>
      {titleText && (
        <h4
          className="taac-title taac-output-title"
          data-taac-part="output-title"
          style={
            isClasses
              ? undefined
              : {
                  margin: '0 0 12px 0',
                  fontSize: '14px',
                  fontWeight: 700,
                  color: tok.textPrimary,
                }
          }
        >
          {titleText}
        </h4>
      )}
      {renderContent()}
    </>
  );

  if (components?.Card && descriptor.kind !== 'cards') {
    const resolvedClassName = joinTaacClasses('taac-output-view', className);
    return (
      <div
        ref={(el) => syncSlotTestId(el, 'tool-output-view')}
        className="taac-slot-host taac-slot-host-contents"
        style={isClasses ? undefined : { display: 'contents' }}
      >
        {components.Card({
          testId: 'tool-output-view',
          dir: resolvedDir,
          className: resolvedClassName,
          dataAttributes: {
            'data-taac-part': 'output-view',
            'data-taac-output-kind': descriptor.kind,
          },
          ...(isClasses
            ? style
              ? { style: style as Record<string, unknown> }
              : {}
            : { style: slotHostStyle as Record<string, unknown> }),
          children: fullBody,
        })}
      </div>
    );
  }

  return (
    <div
      data-testid="tool-output-view"
      data-taac-part="output-view"
      data-taac-output-kind={descriptor.kind}
      dir={resolvedDir}
      className={joinTaacClasses('taac-output-view', className)}
      style={isClasses ? style : containerStyle}
    >
      {fullBody}
    </div>
  );
}
