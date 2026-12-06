/** @jsxImportSource @j-tech-sa/taac-ui/solid */
// SPDX-License-Identifier: Apache-2.0
import { createEffect, createMemo, createSignal, type JSX } from 'solid-js';
import type { UiOutputDescriptor, TaacUiTheme, TaacComponentSlots } from '../types.ts';
import { resolveComponentStyleTokens } from '../theme.ts';
import {
  extractOutputRows,
  resolveOutputColumns,
  formatOutputCell,
  syncSlotTestId,
} from '../headless/helpers.ts';

/** Props accepted by the SolidJS `<ToolOutputView />` component. */
export interface ToolOutputViewProps {
  descriptor: UiOutputDescriptor;
  data: unknown;
  locale?: 'en' | 'ar' | undefined;
  dir?: 'ltr' | 'rtl' | undefined;
  theme?: TaacUiTheme | undefined;
  components?: TaacComponentSlots<any> | undefined;
  className?: string | undefined;
  style?: JSX.CSSProperties | undefined;
}

/**
 * Renders structured tool output payloads as a `table`, `kv` list, or `cards` grid
 * in SolidJS with Saudi PDPL Article 29 cell masking and bilingual RTL support.
 */
export function ToolOutputView(props: ToolOutputViewProps): JSX.Element {
  const loc = () => props.locale ?? 'en';
  const isAr = () => loc() === 'ar';
  const resolvedDir = () => props.dir ?? (isAr() ? 'rtl' : 'ltr');
  const tok = () => resolveComponentStyleTokens(props.theme);

  const slotHostStyle = (): JSX.CSSProperties => {
    const k = tok();
    return {
      ...(k.rootCssVarOverrides as JSX.CSSProperties),
      'font-family': k.fontUi,
      color: k.textPrimary,
      direction: resolvedDir(),
      'box-sizing': 'border-box',
      ...(props.style ?? {}),
    };
  };

  const containerStyle = (): JSX.CSSProperties => {
    const k = tok();
    return {
      ...slotHostStyle(),
      background: k.surface,
      'backdrop-filter': k.backdropFilter,
      border: `1px solid ${k.border}`,
      'border-radius': k.radius,
      padding: '16px',
    };
  };

  const renderInner = () => {
    const k = tok();
    const ar = isAr();
    const rows = extractOutputRows(props.data, props.descriptor);
    const columns = resolveOutputColumns(rows, props.descriptor);
    const emptyText = ar
      ? props.descriptor.emptyMessageAr ?? 'لا توجد سجلات'
      : props.descriptor.emptyMessage ?? 'No records found';
    const titleText = ar
      ? props.descriptor.titleAr ?? props.descriptor.title
      : props.descriptor.title;

    let content: any;
    if (rows.length === 0) {
      content = (
        <div
          data-testid="output-empty-state"
          style={{
            padding: '16px',
            'text-align': 'center',
            color: k.textMuted,
            'font-size': '13px',
          }}
        >
          {emptyText}
        </div>
      );
    } else if (props.descriptor.kind === 'kv') {
      const firstRow = rows[0] ?? {};
      content = (
        <dl
          data-testid="output-kv-list"
          style={{
            margin: '0',
            display: 'grid',
            'grid-template-columns': 'minmax(120px, 1fr) 2fr',
            gap: '10px 16px',
            'font-size': '13px',
          }}
        >
          {columns.flatMap((col) => [
            <dt style={{ 'font-weight': '600', color: k.textSecondary }}>
              {ar && col.labelAr ? col.labelAr : col.label}
            </dt>,
            <dd
              data-testid={`output-kv-${col.key}`}
              style={{
                margin: '0',
                color: k.textPrimary,
                'font-family': col.mono || col.isPii ? k.fontMono : k.fontUi,
                direction: col.mono || col.isPii ? 'ltr' : resolvedDir(),
                'unicode-bidi': col.mono || col.isPii ? 'isolate' : undefined,
              }}
            >
              {formatOutputCell(firstRow[col.key], col)}
            </dd>,
          ])}
        </dl>
      );
    } else if (props.descriptor.kind === 'cards') {
      content = (
        <div
          data-testid="output-cards-grid"
          style={{
            display: 'grid',
            'grid-template-columns': 'repeat(auto-fill, minmax(220px, 1fr))',
            gap: '12px',
          }}
        >
          {rows.map((row, rowIdx) => {
            const inner = (
              <div style={{ display: 'flex', 'flex-direction': 'column', gap: '6px' }}>
                {columns.map((col) => (
                  <div
                    style={{
                      display: 'flex',
                      'justify-content': 'space-between',
                      gap: '8px',
                      'font-size': '13px',
                    }}
                  >
                    <span style={{ color: k.textSecondary, 'font-weight': '600' }}>
                      {ar && col.labelAr ? col.labelAr : col.label}
                    </span>
                    <span
                      style={{
                        color: k.textPrimary,
                        'font-family': col.mono || col.isPii ? k.fontMono : k.fontUi,
                        direction: col.mono || col.isPii ? 'ltr' : resolvedDir(),
                        'unicode-bidi': col.mono || col.isPii ? 'isolate' : undefined,
                      }}
                    >
                      {formatOutputCell(row[col.key], col)}
                    </span>
                  </div>
                ))}
              </div>
            );
            const cardStyle = {
              background: k.bgSubtle,
              border: `1px solid ${k.border}`,
              'border-radius': '6px',
              padding: '12px',
            };
            if (props.components?.Card) {
              const tid = `output-card-${rowIdx}`;
              const [rowCardHost, setRowCardHost] = createSignal<any>(undefined);
              const rowCardNode = props.components.Card({
                testId: tid,
                dir: resolvedDir(),
                style: { padding: '12px' },
                children: inner,
              });
              createEffect(() => {
                const el = rowCardHost();
                if (el) syncSlotTestId(el, tid);
              });
              return (
                <div
                  ref={(el: any) => {
                    setRowCardHost(el);
                  }}
                  style={{ display: 'contents' }}
                >
                  {rowCardNode}
                </div>
              );
            }
            return (
              <div data-testid={`output-card-${rowIdx}`} style={cardStyle}>
                {inner}
              </div>
            );
          })}
        </div>
      );
    } else {
      content = (
        <div style={{ 'overflow-x': 'auto' }}>
          <table
            data-testid="output-table"
            style={{ width: '100%', 'border-collapse': 'collapse', 'font-size': '13px' }}
          >
            <thead>
              <tr>
                {columns.map((col) => (
                  <th
                    style={{
                      'text-align': 'start',
                      padding: '8px 10px',
                      'border-bottom': `1px solid ${k.border}`,
                      color: k.textSecondary,
                      'font-weight': '600',
                    }}
                  >
                    {ar && col.labelAr ? col.labelAr : col.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rowIdx) => (
                <tr data-testid={`output-row-${rowIdx}`}>
                  {columns.map((col) => (
                    <td
                      data-testid={`output-cell-${rowIdx}-${col.key}`}
                      style={{
                        padding: '8px 10px',
                        'border-bottom': `1px solid ${k.border}`,
                        color: k.textPrimary,
                        'font-family': col.mono || col.isPii ? k.fontMono : k.fontUi,
                        direction: col.mono || col.isPii ? 'ltr' : resolvedDir(),
                        'unicode-bidi': col.mono || col.isPii ? 'isolate' : undefined,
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
    }

    return (
      <div>
        {titleText ? (
          <h4
            style={{
              margin: '0 0 12px 0',
              'font-size': '14px',
              'font-weight': '700',
              color: k.textPrimary,
            }}
          >
            {titleText}
          </h4>
        ) : null}
        {content}
      </div>
    );
  };

  if (props.components?.Card && props.descriptor.kind !== 'cards') {
    const [cardHost, setCardHost] = createSignal<any>(undefined);
    const cardNode = createMemo(() =>
      props.components!.Card!({
        testId: 'tool-output-view',
        dir: resolvedDir(),
        className: props.className,
        style: slotHostStyle() as Record<string, unknown>,
        children: renderInner(),
      })
    );
    createEffect(() => {
      cardNode();
      const el = cardHost();
      if (el) syncSlotTestId(el, 'tool-output-view');
    });
    return (
      <div
        ref={(el: any) => {
          setCardHost(el);
        }}
        style={{ display: 'contents' }}
      >
        {() => cardNode()}
      </div>
    ) as unknown as JSX.Element;
  }

  return (
    <div
      data-testid="tool-output-view"
      dir={() => resolvedDir()}
      class={props.className ?? ''}
      style={() => containerStyle()}
    >
      {() => renderInner()}
    </div>
  ) as unknown as JSX.Element;
}
