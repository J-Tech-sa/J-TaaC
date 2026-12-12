/** @jsxImportSource @j-tech-sa/taac-ui/solid */
// SPDX-License-Identifier: Apache-2.0
import { createEffect, createMemo, createSignal, type JSX } from 'solid-js';
import type { UiOutputDescriptor, TaacUiTheme, TaacComponentSlots, TaacStylingMode } from '../types.ts';
import { resolveComponentStyleTokens } from '../theme.ts';
import {
  extractOutputRows,
  resolveOutputColumns,
  formatOutputCell,
  joinTaacClasses,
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
  stylingMode?: TaacStylingMode | undefined;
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
  const isClasses = () => (props.stylingMode ?? 'inline') === 'classes';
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
    const classesMode = isClasses();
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
          class="taac-output-empty"
          data-testid="output-empty-state"
          data-taac-part="output-empty"
          style={
            classesMode
              ? undefined
              : {
                  padding: '16px',
                  'text-align': 'center',
                  color: k.textMuted,
                  'font-size': '13px',
                }
          }
        >
          {emptyText}
        </div>
      );
    } else if (props.descriptor.kind === 'kv') {
      const firstRow = rows[0] ?? {};
      content = (
        <dl
          class="taac-output-kv"
          data-testid="output-kv-list"
          data-taac-part="output-kv"
          style={
            classesMode
              ? undefined
              : {
                  margin: '0',
                  display: 'grid',
                  'grid-template-columns': 'minmax(120px, 1fr) 2fr',
                  gap: '10px 16px',
                  'font-size': '13px',
                }
          }
        >
          {columns.flatMap((col) => {
            const isMono = Boolean(col.mono || col.isPii);
            return [
              <dt
                class="taac-output-kv-term"
                style={classesMode ? undefined : { 'font-weight': '600', color: k.textSecondary }}
              >
                {ar && col.labelAr ? col.labelAr : col.label}
              </dt>,
              <dd
                class={joinTaacClasses('taac-output-kv-value', isMono && 'taac-mono')}
                data-testid={`output-kv-${col.key}`}
                data-taac-mono={isMono ? 'true' : undefined}
                style={
                  classesMode
                    ? undefined
                    : {
                        margin: '0',
                        color: k.textPrimary,
                        'font-family': isMono ? k.fontMono : k.fontUi,
                        direction: isMono ? 'ltr' : resolvedDir(),
                        'unicode-bidi': isMono ? 'isolate' : undefined,
                      }
                }
              >
                {formatOutputCell(firstRow[col.key], col)}
              </dd>,
            ];
          })}
        </dl>
      );
    } else if (props.descriptor.kind === 'cards') {
      content = (
        <div
          class="taac-output-cards"
          data-testid="output-cards-grid"
          data-taac-part="output-cards"
          style={
            classesMode
              ? undefined
              : {
                  display: 'grid',
                  'grid-template-columns': 'repeat(auto-fill, minmax(220px, 1fr))',
                  gap: '12px',
                }
          }
        >
          {rows.map((row, rowIdx) => {
            const inner = (
              <div
                class="taac-output-card-rows"
                style={
                  classesMode ? undefined : { display: 'flex', 'flex-direction': 'column', gap: '6px' }
                }
              >
                {columns.map((col) => {
                  const isMono = Boolean(col.mono || col.isPii);
                  return (
                    <div
                      class="taac-output-card-row"
                      style={
                        classesMode
                          ? undefined
                          : {
                              display: 'flex',
                              'justify-content': 'space-between',
                              gap: '8px',
                              'font-size': '13px',
                            }
                      }
                    >
                      <span
                        class="taac-output-card-label"
                        style={
                          classesMode ? undefined : { color: k.textSecondary, 'font-weight': '600' }
                        }
                      >
                        {ar && col.labelAr ? col.labelAr : col.label}
                      </span>
                      <span
                        class={joinTaacClasses('taac-output-card-value', isMono && 'taac-mono')}
                        data-taac-mono={isMono ? 'true' : undefined}
                        style={
                          classesMode
                            ? undefined
                            : {
                                color: k.textPrimary,
                                'font-family': isMono ? k.fontMono : k.fontUi,
                                direction: isMono ? 'ltr' : resolvedDir(),
                                'unicode-bidi': isMono ? 'isolate' : undefined,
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
                className: 'taac-output-card',
                dataAttributes: { 'data-taac-part': 'output-card' },
                ...(classesMode ? {} : { style: { padding: '12px' } }),
                children: inner,
              });
              createEffect(() => {
                const el = rowCardHost();
                if (el) syncSlotTestId(el, tid);
              });
              return (
                <div
                  class="taac-slot-host taac-slot-host-contents"
                  ref={(el: any) => {
                    setRowCardHost(el);
                  }}
                  style={classesMode ? undefined : { display: 'contents' }}
                >
                  {rowCardNode}
                </div>
              );
            }
            return (
              <div
                class="taac-output-card"
                data-testid={`output-card-${rowIdx}`}
                data-taac-part="output-card"
                style={classesMode ? undefined : cardStyle}
              >
                {inner}
              </div>
            );
          })}
        </div>
      );
    } else {
      content = (
        <div
          class="taac-output-table-wrap"
          data-taac-part="output-table-wrap"
          style={classesMode ? undefined : { 'overflow-x': 'auto' }}
        >
          <table
            class="taac-output-table"
            data-testid="output-table"
            data-taac-part="output-table"
            style={
              classesMode
                ? undefined
                : { width: '100%', 'border-collapse': 'collapse', 'font-size': '13px' }
            }
          >
            <thead>
              <tr>
                {columns.map((col) => (
                  <th
                    class="taac-output-th"
                    style={
                      classesMode
                        ? undefined
                        : {
                            'text-align': 'start',
                            padding: '8px 10px',
                            'border-bottom': `1px solid ${k.border}`,
                            color: k.textSecondary,
                            'font-weight': '600',
                          }
                    }
                  >
                    {ar && col.labelAr ? col.labelAr : col.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rowIdx) => (
                <tr data-testid={`output-row-${rowIdx}`}>
                  {columns.map((col) => {
                    const isMono = Boolean(col.mono || col.isPii);
                    return (
                      <td
                        class={joinTaacClasses('taac-output-td', isMono && 'taac-mono')}
                        data-testid={`output-cell-${rowIdx}-${col.key}`}
                        data-taac-mono={isMono ? 'true' : undefined}
                        style={
                          classesMode
                            ? undefined
                            : {
                                padding: '8px 10px',
                                'border-bottom': `1px solid ${k.border}`,
                                color: k.textPrimary,
                                'font-family': isMono ? k.fontMono : k.fontUi,
                                direction: isMono ? 'ltr' : resolvedDir(),
                                'unicode-bidi': isMono ? 'isolate' : undefined,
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
    }

    return (
      <div>
        {titleText ? (
          <h4
            class="taac-title taac-output-title"
            data-taac-part="output-title"
            style={
              classesMode
                ? undefined
                : {
                    margin: '0 0 12px 0',
                    'font-size': '14px',
                    'font-weight': '700',
                    color: k.textPrimary,
                  }
            }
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
        className: joinTaacClasses('taac-output-view', props.className),
        dataAttributes: {
          'data-taac-part': 'output-view',
          'data-taac-output-kind': props.descriptor.kind,
        },
        ...(isClasses()
          ? props.style
            ? { style: props.style as Record<string, unknown> }
            : {}
          : { style: slotHostStyle() as Record<string, unknown> }),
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
        class="taac-slot-host taac-slot-host-contents"
        ref={(el: any) => {
          setCardHost(el);
        }}
        style={() => (isClasses() ? undefined : { display: 'contents' })}
      >
        {() => cardNode()}
      </div>
    ) as unknown as JSX.Element;
  }

  return (
    <div
      data-testid="tool-output-view"
      data-taac-part="output-view"
      data-taac-output-kind={props.descriptor.kind}
      dir={() => resolvedDir()}
      class={joinTaacClasses('taac-output-view', props.className)}
      style={() => (isClasses() ? props.style : containerStyle())}
    >
      {() => renderInner()}
    </div>
  ) as unknown as JSX.Element;
}
