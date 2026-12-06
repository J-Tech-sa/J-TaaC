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
import type { UiOutputDescriptor, TaacUiTheme, TaacComponentSlots } from '../types.ts';
import { resolveComponentStyleTokens } from '../theme.ts';
import {
  extractOutputRows,
  resolveOutputColumns,
  formatOutputCell,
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
  className,
  style,
}: ToolOutputViewProps): React.ReactElement {
  const isAr = locale === 'ar';
  const resolvedDir = dir ?? (isAr ? 'rtl' : 'ltr');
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
          style={{
            padding: '16px',
            textAlign: 'center',
            color: tok.textMuted,
            fontSize: '13px',
          }}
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
          style={{
            margin: 0,
            display: 'grid',
            gridTemplateColumns: 'minmax(120px, 1fr) 2fr',
            gap: '10px 16px',
            fontSize: '13px',
          }}
        >
          {columns.map((col) => (
            <React.Fragment key={col.key}>
              <dt style={{ fontWeight: 600, color: tok.textSecondary }}>
                {isAr && col.labelAr ? col.labelAr : col.label}
              </dt>
              <dd
                data-testid={`output-kv-${col.key}`}
                style={{
                  margin: 0,
                  color: tok.textPrimary,
                  fontFamily: col.mono || col.isPii ? tok.fontMono : tok.fontUi,
                  direction: col.mono || col.isPii ? 'ltr' : resolvedDir,
                  unicodeBidi: col.mono || col.isPii ? 'isolate' : undefined,
                }}
              >
                {formatOutputCell(firstRow[col.key], col)}
              </dd>
            </React.Fragment>
          ))}
        </dl>
      );
    }

    if (descriptor.kind === 'cards') {
      return (
        <div
          data-testid="output-cards-grid"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
            gap: '12px',
          }}
        >
          {rows.map((row, rowIdx) => {
            const inner = (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '6px',
                }}
              >
                {columns.map((col) => (
                  <div
                    key={col.key}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      gap: '8px',
                      fontSize: '13px',
                    }}
                  >
                    <span style={{ color: tok.textSecondary, fontWeight: 600 }}>
                      {isAr && col.labelAr ? col.labelAr : col.label}
                    </span>
                    <span
                      style={{
                        color: tok.textPrimary,
                        fontFamily: col.mono || col.isPii ? tok.fontMono : tok.fontUi,
                        direction: col.mono || col.isPii ? 'ltr' : resolvedDir,
                        unicodeBidi: col.mono || col.isPii ? 'isolate' : undefined,
                      }}
                    >
                      {formatOutputCell(row[col.key], col)}
                    </span>
                  </div>
                ))}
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
                  style={{ display: 'contents' }}
                >
                  {components.Card({
                    testId: tid,
                    dir: resolvedDir,
                    style: { padding: '12px' },
                    children: inner,
                  })}
                </div>
              );
            }
            return (
              <div key={rowIdx} data-testid={`output-card-${rowIdx}`} style={cardStyle}>
                {inner}
              </div>
            );
          })}
        </div>
      );
    }

    // Default: 'table'
    return (
      <div style={{ overflowX: 'auto' }}>
        <table
          data-testid="output-table"
          style={{
            width: '100%',
            borderCollapse: 'collapse',
            fontSize: '13px',
          }}
        >
          <thead>
            <tr>
              {columns.map((col) => (
                <th
                  key={col.key}
                  style={{
                    textAlign: 'start',
                    padding: '8px 10px',
                    borderBottom: `1px solid ${tok.border}`,
                    color: tok.textSecondary,
                    fontWeight: 600,
                  }}
                >
                  {isAr && col.labelAr ? col.labelAr : col.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rowIdx) => (
              <tr key={rowIdx} data-testid={`output-row-${rowIdx}`}>
                {columns.map((col) => (
                  <td
                    key={col.key}
                    data-testid={`output-cell-${rowIdx}-${col.key}`}
                    style={{
                      padding: '8px 10px',
                      borderBottom: `1px solid ${tok.border}`,
                      color: tok.textPrimary,
                      fontFamily: col.mono || col.isPii ? tok.fontMono : tok.fontUi,
                      direction: col.mono || col.isPii ? 'ltr' : resolvedDir,
                      unicodeBidi: col.mono || col.isPii ? 'isolate' : undefined,
                    }}
                  >
                    {formatOutputCell(row[col.key], col)}
                  </td>
                ))}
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
          style={{
            margin: '0 0 12px 0',
            fontSize: '14px',
            fontWeight: 700,
            color: tok.textPrimary,
          }}
        >
          {titleText}
        </h4>
      )}
      {renderContent()}
    </>
  );

  if (components?.Card && descriptor.kind !== 'cards') {
    return (
      <div
        ref={(el) => syncSlotTestId(el, 'tool-output-view')}
        style={{ display: 'contents' }}
      >
        {components.Card({
          testId: 'tool-output-view',
          dir: resolvedDir,
          className,
          style: slotHostStyle as Record<string, unknown>,
          children: fullBody,
        })}
      </div>
    );
  }

  return (
    <div
      data-testid="tool-output-view"
      dir={resolvedDir}
      className={className}
      style={containerStyle}
    >
      {fullBody}
    </div>
  );
}
