'use client';
// SPDX-License-Identifier: Apache-2.0

/**
 * @j-tech-sa/taac-ui — React ToolActionForm Component
 *
 * Renders an auto-generated, validated human input form for any J-TaaC tool,
 * including structured repeating array rows, nested object groups, declarative
 * `lookupToolId` async selects, zero-Base64 `BlobUploadPort` (`blob:sha256:`),
 * and zero-coupling `components` slot overrides (`J-Design`).
 *
 * 100% browser-bundler-safe. Zero node:* imports.
 */

import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type {
  UiFormDescriptor,
  UiFieldDescriptor,
  UiSelectOption,
  TaacUiTheme,
  TaacComponentSlots,
  BlobUploadPort,
} from '../types.ts';
import { resolveComponentStyleTokens } from '../theme.ts';
import type { ToolFormController } from '../headless/controller.ts';
import {
  collectLookupFields,
  createEmptyArrayItem,
  getFieldErrors,
  loadFieldLookupOptions,
  parseCheckboxBoolean,
  syncSlotTestId,
  uploadFieldBlob,
} from '../headless/helpers.ts';

/** Props accepted by the React `<ToolActionForm />` component. */
export interface ToolActionFormProps<
  TValues extends Record<string, any> = any,
  TOutput = any
> {
  controller: ToolFormController<TValues, TOutput>;
  descriptor: UiFormDescriptor;
  locale?: 'en' | 'ar' | undefined;
  dir?: 'ltr' | 'rtl' | undefined;
  theme?: TaacUiTheme | undefined;
  components?: TaacComponentSlots<React.ReactNode> | undefined;
  blobUpload?: BlobUploadPort | undefined;
  disabled?: boolean | undefined;
  onSubmit?: ((values: TValues) => void) | undefined;
  className?: string | undefined;
  style?: React.CSSProperties | undefined;
}

function coerceFieldValue(field: UiFieldDescriptor, rawValue: unknown): unknown {
  if (field.type === 'number') {
    return rawValue === '' || rawValue === undefined ? undefined : Number(rawValue);
  }
  if (!field.required && rawValue === '') {
    return undefined;
  }
  return rawValue;
}

/**
 * Renders a validated, bilingual (`en` / `ar`) input form from a `UiFormDescriptor`
 * and drives `ToolFormController` preview or execution on submit.
 */
export function ToolActionForm<
  TValues extends Record<string, any> = any,
  TOutput = any
>({
  controller,
  descriptor,
  locale = 'en',
  dir,
  theme,
  components,
  blobUpload,
  disabled = false,
  onSubmit,
  className,
  style,
}: ToolActionFormProps<TValues, TOutput>): React.ReactElement {
  const state = useSyncExternalStore(
    (onStoreChange) => controller.subscribe(onStoreChange),
    () => controller.state,
    () => controller.state
  );

  const [lookupOptionsMap, setLookupOptionsMap] = useState<Record<string, UiSelectOption[]>>({});
  const [uploadErrors, setUploadErrors] = useState<Record<string, string>>({});
  const rowKeysMapRef = useRef<Map<string, string[]>>(new Map());
  const rowKeySeqRef = useRef<number>(0);

  const getOrSyncRowKeys = (pathKey: string, len: number): string[] => {
    let keys = rowKeysMapRef.current.get(pathKey);
    if (!keys) {
      keys = [];
      rowKeysMapRef.current.set(pathKey, keys);
    }
    while (keys.length < len) {
      rowKeySeqRef.current += 1;
      keys.push(`${pathKey}-row-${rowKeySeqRef.current}`);
    }
    if (keys.length > len) {
      keys.length = len;
    }
    return keys;
  };

  useEffect(() => {
    setLookupOptionsMap({});
    setUploadErrors({});
    const lookups = collectLookupFields(descriptor.fields);
    if (lookups.length === 0) return;
    let active = true;
    for (const entry of lookups) {
      void loadFieldLookupOptions(controller.runtime, entry.field)
        .then((opts) => {
          if (!active) return;
          setLookupOptionsMap((prev) => ({ ...prev, [entry.key]: opts }));
        })
        .catch(() => {
          // Keep static fallback options if lookup fails
        });
    }
    return () => {
      active = false;
    };
  }, [descriptor, controller]);

  const isAr = locale === 'ar';
  const resolvedDir = dir ?? (isAr ? 'rtl' : 'ltr');
  const tok = resolveComponentStyleTokens(theme);
  const isBusy =
    state.status === 'validating' ||
    state.status === 'dry_running' ||
    state.status === 'executing' ||
    Boolean(disabled);

  const handleFieldChange = (field: UiFieldDescriptor, rawValue: unknown) => {
    controller.setFieldValue(field.name as any, coerceFieldValue(field, rawValue) as any);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isBusy) return;

    try {
      const result = descriptor.mutates
        ? await controller.dryRun()
        : await controller.execute();
      if (!result) return;
      onSubmit?.(controller.state.values);
    } catch {
      // Controller state is updated to 'error' and onError callback is dispatched
    }
  };

  let ctaLabel = descriptor.mutates
    ? isAr
      ? 'معاينة التغييرات'
      : 'Preview Changes'
    : isAr
    ? 'تشغيل الاستعلام'
    : 'Run Query';

  if (state.status === 'validating') {
    ctaLabel = isAr ? 'جاري التحقق...' : 'Validating...';
  } else if (state.status === 'dry_running') {
    ctaLabel = isAr ? 'جاري إنشاء المعاينة...' : 'Generating Preview...';
  } else if (state.status === 'executing') {
    ctaLabel = isAr ? 'جاري التنفيذ...' : 'Executing...';
  }

  const secondaryBtnStyle: React.CSSProperties = {
    padding: '8px 14px',
    minHeight: tok.targetMin,
    background: tok.bgSubtle,
    color: tok.textPrimary,
    border: `1px solid ${tok.border}`,
    borderRadius: '6px',
    fontSize: '13px',
    fontWeight: 600,
    cursor: isBusy ? 'not-allowed' : 'pointer',
    fontFamily: tok.fontUi,
  };

  const getFieldDescribedBy = (
    f: UiFieldDescriptor,
    suffix: string,
    hasErr: boolean
  ): string | undefined => (hasErr ? `field-${suffix}-err` : f.description ? `field-${suffix}-desc` : undefined);

  const isStructuredGroupField = (f: UiFieldDescriptor): boolean =>
    (f.type === 'array' && Boolean(f.items)) || (f.type === 'object' && Boolean(f.fields?.length));

  const renderPdplBadge = () => {
    const label = isAr ? 'محمي بموجب نظام حماية البيانات' : 'PDPL Masked';
    const badgeStyle: React.CSSProperties = {
      fontSize: '11px',
      color: tok.textPrimary,
      background: tok.accentSubtle,
      border: `1px solid ${tok.border}`,
      borderRadius: '4px',
      padding: '1px 5px',
      fontFamily: tok.fontMono,
    };
    if (components?.Badge) {
      return (
        <span ref={(el) => syncSlotTestId(el, 'pdpl-badge')} style={{ display: 'inline-flex' }}>
          {components.Badge({
            label,
            tone: 'info',
            testId: 'pdpl-badge',
          })}
        </span>
      );
    }
    return (
      <span data-testid="pdpl-badge" style={badgeStyle}>
        {label}
      </span>
    );
  };

  const renderSecondaryButton = (
    label: string,
    testId: string,
    onClick: () => void,
    variant: 'secondary' | 'danger' = 'secondary'
  ) => {
    const btnStyle: React.CSSProperties =
      variant === 'danger'
        ? { ...secondaryBtnStyle, color: tok.statusError }
        : secondaryBtnStyle;
    if (components?.Button) {
      return (
        <span ref={(el) => syncSlotTestId(el, testId)} style={{ display: 'inline-flex' }}>
          {components.Button({
            type: 'button',
            variant,
            label,
            disabled: isBusy,
            testId,
            ctaRole: 'secondary',
            onClick,
          })}
        </span>
      );
    }
    return (
      <button
        type="button"
        data-testid={testId}
        data-taac-cta="secondary"
        disabled={isBusy}
        onClick={onClick}
        style={btnStyle}
      >
        {label}
      </button>
    );
  };

  const renderControl = (
    field: UiFieldDescriptor,
    rawVal: unknown,
    getLatestVal: () => unknown,
    onValueChange: (val: unknown) => void,
    idSuffix: string,
    lookupKey: string,
    hasError: boolean,
    describedBy?: string
  ): React.ReactNode => {
    const isMono = field.type === 'number' || Boolean(field.isPii);
    const bidiStyle: Record<string, string> | undefined = isMono
      ? { direction: 'ltr', unicodeBidi: 'isolate' }
      : undefined;
    const inputBaseStyle: React.CSSProperties = {
      width: '100%',
      padding: '10px 12px',
      background: tok.bgSubtle,
      border: `1px solid ${hasError ? tok.statusError : tok.border}`,
      borderRadius: '6px',
      color: tok.textPrimary,
      fontFamily: isMono ? tok.fontMono : tok.fontUi,
      fontSize: '14px',
      minHeight: tok.targetMin,
      boxSizing: 'border-box',
      transition: 'border-color 0.15s ease',
      ...(bidiStyle as React.CSSProperties | undefined),
    };

    const placeholder = field.isPii
      ? field.maskedPlaceholder || '••••••••'
      : field.placeholder;

    if (field.lookupToolId && field.type !== 'select') {
      field = { ...field, type: 'select' };
    }

    switch (field.type) {
      case 'boolean': {
        const labelText = isAr && field.labelAr ? field.labelAr : field.label;
        const isChecked = parseCheckboxBoolean(rawVal);
        if (components?.Checkbox) {
          return components.Checkbox({
            id: `field-${idSuffix}`,
            name: idSuffix,
            checked: isChecked,
            label: labelText,
            disabled: isBusy,
            hasError,
            ariaDescribedBy: describedBy,
            onChange: (checked) => onValueChange(checked),
          });
        }
        return (
          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              cursor: 'pointer',
              gap: '8px',
              minHeight: tok.targetMin,
              color: tok.textPrimary,
              fontSize: '14px',
            }}
          >
            <input
              id={`field-${idSuffix}`}
              type="checkbox"
              name={idSuffix}
              checked={isChecked}
              disabled={isBusy}
              aria-describedby={describedBy}
              aria-invalid={hasError ? 'true' : undefined}
              onChange={(e) => onValueChange(e.target.checked)}
              style={{
                width: '16px',
                height: '16px',
                accentColor: tok.accent,
                cursor: 'pointer',
              }}
            />
            <span>{labelText}</span>
          </label>
        );
      }

      case 'select': {
        const opts = lookupOptionsMap[lookupKey] ?? field.options ?? [];
        const selectPlaceholder = isAr ? '-- اختر --' : '-- Select --';
        const strVal = rawVal !== undefined && rawVal !== null ? String(rawVal) : '';
        if (components?.Select) {
          return components.Select({
            id: `field-${idSuffix}`,
            name: idSuffix,
            value: strVal,
            options: opts.map((o) => ({
              value: String(o.value),
              label: isAr && o.labelAr ? o.labelAr : o.label,
            })),
            placeholder: selectPlaceholder,
            disabled: isBusy,
            hasError,
            ariaDescribedBy: describedBy,
            onChange: (v) => onValueChange(v),
          });
        }
        return (
          <select
            id={`field-${idSuffix}`}
            name={idSuffix}
            value={strVal}
            disabled={isBusy}
            aria-describedby={describedBy}
            aria-invalid={hasError ? 'true' : undefined}
            onChange={(e) => onValueChange(e.target.value)}
            style={{ ...inputBaseStyle, cursor: 'pointer' }}
          >
            <option value="">{selectPlaceholder}</option>
            {opts.map((opt) => (
              <option key={String(opt.value)} value={String(opt.value)}>
                {isAr && opt.labelAr ? opt.labelAr : opt.label}
              </option>
            ))}
          </select>
        );
      }

      case 'number': {
        const strVal = rawVal !== undefined && rawVal !== null ? String(rawVal) : '';
        if (components?.Input) {
          return components.Input({
            id: `field-${idSuffix}`,
            name: idSuffix,
            type: 'number',
            value: strVal,
            placeholder,
            disabled: isBusy,
            hasError,
            monospace: true,
            ariaDescribedBy: describedBy,
            min: field.constraints?.min,
            max: field.constraints?.max,
            step: field.constraints?.step,
            onChange: (v) => onValueChange(v),
            style: { direction: 'ltr', unicodeBidi: 'isolate' },
          });
        }
        return (
          <input
            id={`field-${idSuffix}`}
            type="number"
            name={idSuffix}
            value={strVal}
            min={field.constraints?.min}
            max={field.constraints?.max}
            step={field.constraints?.step}
            placeholder={placeholder}
            disabled={isBusy}
            aria-describedby={describedBy}
            aria-invalid={hasError ? 'true' : undefined}
            onChange={(e) => onValueChange(e.target.value)}
            style={inputBaseStyle}
          />
        );
      }

      case 'date': {
        const strVal = rawVal !== undefined && rawVal !== null ? String(rawVal) : '';
        if (components?.Input) {
          return components.Input({
            id: `field-${idSuffix}`,
            name: idSuffix,
            type: 'date',
            value: strVal,
            disabled: isBusy,
            hasError,
            ariaDescribedBy: describedBy,
            onChange: (v) => onValueChange(v),
          });
        }
        return (
          <input
            id={`field-${idSuffix}`}
            type="date"
            name={idSuffix}
            value={strVal}
            disabled={isBusy}
            aria-describedby={describedBy}
            aria-invalid={hasError ? 'true' : undefined}
            onChange={(e) => onValueChange(e.target.value)}
            style={inputBaseStyle}
          />
        );
      }

      case 'blob': {
        const currentHandle =
          typeof rawVal === 'string' && rawVal.startsWith('blob:sha256:') ? rawVal : '';
        const upErr = uploadErrors[idSuffix];
        const blobDescribedBy = upErr
          ? describedBy
            ? `${describedBy} blob-error-${idSuffix}`
            : `blob-error-${idSuffix}`
          : describedBy;
        return (
          <div
            data-testid={`blob-field-${idSuffix}`}
            style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}
          >
            <input
              id={`field-${idSuffix}`}
              name={idSuffix}
              type="file"
              accept={field.accept}
              disabled={isBusy}
              aria-describedby={blobDescribedBy}
              aria-invalid={hasError || Boolean(upErr) ? 'true' : undefined}
              onChange={(e) => {
                const target = e.target as HTMLInputElement & { __taacMockFile?: unknown };
                const selected = target.files?.[0] ?? target.__taacMockFile;
                if (!selected) return;
                void uploadFieldBlob(blobUpload ?? controller.blobUpload, selected, field)
                  .then((handle) => {
                    setUploadErrors((prev) => {
                      const next = { ...prev };
                      delete next[idSuffix];
                      return next;
                    });
                    onValueChange(handle);
                  })
                  .catch((err: unknown) => {
                    setUploadErrors((prev) => ({
                      ...prev,
                      [idSuffix]: err instanceof Error ? err.message : String(err),
                    }));
                  });
              }}
              style={inputBaseStyle}
            />
            {currentHandle && (
              <div
                data-testid={`blob-handle-${idSuffix}`}
                style={{
                  fontSize: '12px',
                  fontFamily: tok.fontMono,
                  color: tok.accent,
                  direction: 'ltr',
                  unicodeBidi: 'isolate',
                  wordBreak: 'break-all',
                }}
              >
                {currentHandle}
              </div>
            )}
            {upErr && (
              <div
                id={`blob-error-${idSuffix}`}
                role="alert"
                data-testid={`blob-error-${idSuffix}`}
                style={{ fontSize: '12px', color: tok.statusError }}
              >
                {upErr}
              </div>
            )}
          </div>
        );
      }

      case 'array': {
        if (field.items) {
          const itemsArr: unknown[] = Array.isArray(rawVal) ? rawVal : [];
          const rowKeys = getOrSyncRowKeys(idSuffix, itemsArr.length);
          const itemSpec = field.items;
          const addLabel = isAr ? 'إضافة عنصر' : 'Add Item';
          const removeLabel = isAr ? 'حذف' : 'Remove';

          return (
            <div
              role="group"
              aria-labelledby={`label-${idSuffix}`}
              data-testid={`array-items-${idSuffix}`}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '10px',
                padding: '12px',
                border: `1px solid ${tok.border}`,
                borderRadius: '6px',
                background: tok.surface,
              }}
            >
              {itemsArr.map((itemVal, idx) => (
                <div
                  key={rowKeys[idx] ?? idx}
                  data-row-key={rowKeys[idx]}
                  data-testid={`array-row-${idSuffix}-${idx}`}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '10px',
                    padding: '12px',
                    border: `1px solid ${tok.border}`,
                    borderRadius: '6px',
                    background: tok.bgSubtle,
                  }}
                >
                  {itemSpec.type === 'object' && itemSpec.fields && itemSpec.fields.length > 0 ? (
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
                        gap: '10px',
                      }}
                    >
                      {itemSpec.fields.map((sub) => {
                        const rowObj =
                          itemVal && typeof itemVal === 'object' && !Array.isArray(itemVal)
                            ? (itemVal as Record<string, unknown>)
                            : {};
                        const subId = `${idSuffix}.${idx}.${sub.name}`;
                        const subErrors = getFieldErrors(state.errors, subId);
                        const subHasError = Boolean(subErrors && subErrors.length > 0);
                        return (
                          <div key={sub.name} data-testid={`field-wrapper-${subId}`}>
                            {sub.type !== 'boolean' && (
                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: '6px',
                                  marginBottom: '4px',
                                }}
                              >
                                {isStructuredGroupField(sub) ? (
                                  <span
                                    id={`label-${subId}`}
                                    style={{
                                      fontSize: '12px',
                                      fontWeight: 600,
                                      color: tok.textSecondary,
                                    }}
                                  >
                                    {isAr && sub.labelAr ? sub.labelAr : sub.label}
                                    {sub.required && (
                                      <span style={{ color: tok.statusError, marginInlineStart: '2px' }}>
                                        *
                                      </span>
                                    )}
                                  </span>
                                ) : (
                                  <label
                                    htmlFor={`field-${subId}`}
                                    style={{
                                      fontSize: '12px',
                                      fontWeight: 600,
                                      color: tok.textSecondary,
                                    }}
                                  >
                                    {isAr && sub.labelAr ? sub.labelAr : sub.label}
                                    {sub.required && (
                                      <span style={{ color: tok.statusError, marginInlineStart: '2px' }}>
                                        *
                                      </span>
                                    )}
                                  </label>
                                )}
                                {sub.isPii && renderPdplBadge()}
                              </div>
                            )}
                            {renderControl(
                              sub,
                              rowObj[sub.name],
                              () => {
                                const liveArr = Array.isArray(getLatestVal())
                                  ? (getLatestVal() as unknown[])
                                  : [];
                                const liveItem = liveArr[idx];
                                return liveItem && typeof liveItem === 'object' && !Array.isArray(liveItem)
                                  ? (liveItem as Record<string, unknown>)[sub.name]
                                  : undefined;
                              },
                              (nextSubVal) => {
                                const liveArr = Array.isArray(getLatestVal())
                                  ? [...(getLatestVal() as unknown[])]
                                  : [];
                                const liveRow =
                                  liveArr[idx] && typeof liveArr[idx] === 'object' && !Array.isArray(liveArr[idx])
                                    ? (liveArr[idx] as Record<string, unknown>)
                                    : {};
                                liveArr[idx] = {
                                  ...liveRow,
                                  [sub.name]: coerceFieldValue(sub, nextSubVal),
                                };
                                onValueChange(liveArr);
                              },
                              subId,
                              `${lookupKey}.*.${sub.name}`,
                              subHasError,
                              getFieldDescribedBy(sub, subId, subHasError)
                            )}
                            {sub.description && !subHasError && (
                              <div
                                id={`field-${subId}-desc`}
                                style={{
                                  fontSize: '12px',
                                  color: tok.textMuted,
                                  marginTop: '4px',
                                }}
                              >
                                {sub.description}
                              </div>
                            )}
                            {subHasError && (
                              <div
                                id={`field-${subId}-err`}
                                role="alert"
                                data-testid={`error-${subId}`}
                                style={{
                                  color: tok.statusError,
                                  fontSize: '12px',
                                  marginTop: '4px',
                                  fontWeight: 500,
                                }}
                              >
                                {subErrors?.join(', ')}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    (() => {
                      const itemId = `${idSuffix}.${idx}`;
                      const itemErrors = getFieldErrors(state.errors, itemId);
                      const itemHasError = Boolean(itemErrors && itemErrors.length > 0);
                      return (
                        <div>
                          {renderControl(
                            itemSpec,
                            itemVal,
                            () => {
                              const liveArr = Array.isArray(getLatestVal()) ? (getLatestVal() as unknown[]) : [];
                              return liveArr[idx];
                            },
                            (nextItemVal) => {
                              const liveArr = Array.isArray(getLatestVal())
                                ? [...(getLatestVal() as unknown[])]
                                : [];
                              liveArr[idx] = coerceFieldValue(itemSpec, nextItemVal);
                              onValueChange(liveArr);
                            },
                            itemId,
                            `${lookupKey}.*`,
                            itemHasError,
                            getFieldDescribedBy(itemSpec, itemId, itemHasError)
                          )}
                          {itemSpec.description && !itemHasError && (
                            <div
                              id={`field-${itemId}-desc`}
                              style={{
                                fontSize: '12px',
                                color: tok.textMuted,
                                marginTop: '4px',
                              }}
                            >
                              {itemSpec.description}
                            </div>
                          )}
                          {itemHasError && (
                            <div
                              id={`field-${itemId}-err`}
                              role="alert"
                              data-testid={`error-${itemId}`}
                              style={{
                                color: tok.statusError,
                                fontSize: '12px',
                                marginTop: '4px',
                                fontWeight: 500,
                              }}
                            >
                              {itemErrors?.join(', ')}
                            </div>
                          )}
                        </div>
                      );
                    })()
                  )}
                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    {renderSecondaryButton(
                      removeLabel,
                      `array-remove-${idSuffix}-${idx}`,
                      () => {
                        const existingKeys = rowKeysMapRef.current.get(idSuffix);
                        if (existingKeys && idx < existingKeys.length) {
                          existingKeys.splice(idx, 1);
                        }
                        setUploadErrors((prev) => {
                          const next: Record<string, string> = {};
                          const prefix = `${idSuffix}.`;
                          for (const [k, v] of Object.entries(prev)) {
                            if (!k.startsWith(prefix)) {
                              next[k] = v;
                              continue;
                            }
                            const rest = k.slice(prefix.length);
                            const dotIdx = rest.indexOf('.');
                            const rowIdxStr = dotIdx >= 0 ? rest.slice(0, dotIdx) : rest;
                            const rowIdx = Number(rowIdxStr);
                            if (Number.isInteger(rowIdx)) {
                              if (rowIdx === idx) continue;
                              if (rowIdx > idx) {
                                const tail = dotIdx >= 0 ? rest.slice(dotIdx) : '';
                                next[`${prefix}${rowIdx - 1}${tail}`] = v;
                                continue;
                              }
                            }
                            next[k] = v;
                          }
                          return next;
                        });
                        const liveArr = Array.isArray(getLatestVal())
                          ? (getLatestVal() as unknown[])
                          : [];
                        onValueChange(liveArr.filter((_, i) => i !== idx));
                      },
                      'danger'
                    )}
                  </div>
                </div>
              ))}
              <div>
                {renderSecondaryButton(addLabel, `array-add-${idSuffix}`, () => {
                  const liveArr = Array.isArray(getLatestVal()) ? (getLatestVal() as unknown[]) : [];
                  onValueChange([...liveArr, createEmptyArrayItem(itemSpec)]);
                })}
              </div>
            </div>
          );
        }

        // Unstructured array fallback
        return (
          <textarea
            id={`field-${idSuffix}`}
            name={idSuffix}
            rows={3}
            value={
              typeof rawVal === 'object' && rawVal !== null
                ? JSON.stringify(rawVal, null, 2)
                : rawVal !== undefined
                ? String(rawVal)
                : ''
            }
            placeholder={placeholder}
            disabled={isBusy}
            aria-describedby={describedBy}
            aria-invalid={hasError ? 'true' : undefined}
            onChange={(e) => {
              try {
                onValueChange(JSON.parse(e.target.value));
              } catch {
                onValueChange(e.target.value);
              }
            }}
            style={{ ...inputBaseStyle, fontFamily: tok.fontMono, direction: 'ltr', unicodeBidi: 'isolate' }}
          />
        );
      }

      case 'object': {
        if (field.fields && field.fields.length > 0) {
          const objVal: Record<string, unknown> =
            rawVal && typeof rawVal === 'object' && !Array.isArray(rawVal)
              ? (rawVal as Record<string, unknown>)
              : {};
          return (
            <fieldset
              role="group"
              aria-labelledby={`label-${idSuffix}`}
              data-testid={`object-group-${idSuffix}`}
              style={{
                margin: 0,
                padding: '12px',
                border: `1px solid ${tok.border}`,
                borderRadius: '6px',
                display: 'flex',
                flexDirection: 'column',
                gap: '12px',
              }}
            >
              {field.fields.map((sub) => {
                const subId = `${idSuffix}.${sub.name}`;
                const subErrors = getFieldErrors(state.errors, subId);
                const subHasError = Boolean(subErrors && subErrors.length > 0);
                return (
                  <div key={sub.name} data-testid={`field-wrapper-${subId}`}>
                    {sub.type !== 'boolean' && (
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '6px',
                          marginBottom: '4px',
                        }}
                      >
                        {isStructuredGroupField(sub) ? (
                          <span
                            id={`label-${subId}`}
                            style={{
                              fontSize: '12px',
                              fontWeight: 600,
                              color: tok.textSecondary,
                            }}
                          >
                            {isAr && sub.labelAr ? sub.labelAr : sub.label}
                            {sub.required && (
                              <span style={{ color: tok.statusError, marginInlineStart: '2px' }}>
                                *
                              </span>
                            )}
                          </span>
                        ) : (
                          <label
                            htmlFor={`field-${subId}`}
                            style={{
                              fontSize: '12px',
                              fontWeight: 600,
                              color: tok.textSecondary,
                            }}
                          >
                            {isAr && sub.labelAr ? sub.labelAr : sub.label}
                            {sub.required && (
                              <span style={{ color: tok.statusError, marginInlineStart: '2px' }}>
                                *
                              </span>
                            )}
                          </label>
                        )}
                        {sub.isPii && renderPdplBadge()}
                      </div>
                    )}
                    {renderControl(
                      sub,
                      objVal[sub.name],
                      () => {
                        const liveObj = getLatestVal();
                        return liveObj && typeof liveObj === 'object' && !Array.isArray(liveObj)
                          ? (liveObj as Record<string, unknown>)[sub.name]
                          : undefined;
                      },
                      (nextSubVal) => {
                        const liveRaw = getLatestVal();
                        const liveObj =
                          liveRaw && typeof liveRaw === 'object' && !Array.isArray(liveRaw)
                            ? (liveRaw as Record<string, unknown>)
                            : {};
                        onValueChange({
                          ...liveObj,
                          [sub.name]: coerceFieldValue(sub, nextSubVal),
                        });
                      },
                      subId,
                      `${lookupKey}.${sub.name}`,
                      subHasError,
                      getFieldDescribedBy(sub, subId, subHasError)
                    )}
                    {sub.description && !subHasError && (
                      <div
                        id={`field-${subId}-desc`}
                        style={{
                          fontSize: '12px',
                          color: tok.textMuted,
                          marginTop: '4px',
                        }}
                      >
                        {sub.description}
                      </div>
                    )}
                    {subHasError && (
                      <div
                        id={`field-${subId}-err`}
                        role="alert"
                        data-testid={`error-${subId}`}
                        style={{
                          color: tok.statusError,
                          fontSize: '12px',
                          marginTop: '4px',
                          fontWeight: 500,
                        }}
                      >
                        {subErrors?.join(', ')}
                      </div>
                    )}
                  </div>
                );
              })}
              <details data-testid={`object-raw-${idSuffix}`}>
                <summary
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    minHeight: tok.targetMin,
                    fontSize: '12px',
                    color: tok.textMuted,
                    cursor: 'pointer',
                    userSelect: 'none',
                  }}
                >
                  {isAr ? 'البيانات الخام' : 'Raw Data'}
                </summary>
                <textarea
                  id={`field-${idSuffix}`}
                  name={idSuffix}
                  rows={3}
                  value={
                    typeof rawVal === 'object' && rawVal !== null
                      ? JSON.stringify(rawVal, null, 2)
                      : rawVal !== undefined
                      ? String(rawVal)
                      : ''
                  }
                  placeholder={placeholder}
                  disabled={isBusy}
                  aria-describedby={describedBy}
                  aria-invalid={hasError ? 'true' : undefined}
                  onChange={(e) => {
                    try {
                      onValueChange(JSON.parse(e.target.value));
                    } catch {
                      onValueChange(e.target.value);
                    }
                  }}
                  style={{ ...inputBaseStyle, fontFamily: tok.fontMono, direction: 'ltr', unicodeBidi: 'isolate', marginTop: '6px' }}
                />
              </details>
            </fieldset>
          );
        }

        return (
          <textarea
            id={`field-${idSuffix}`}
            name={idSuffix}
            rows={3}
            value={
              typeof rawVal === 'object' && rawVal !== null
                ? JSON.stringify(rawVal, null, 2)
                : rawVal !== undefined
                ? String(rawVal)
                : ''
            }
            placeholder={placeholder}
            disabled={isBusy}
            aria-describedby={describedBy}
            aria-invalid={hasError ? 'true' : undefined}
            onChange={(e) => {
              try {
                onValueChange(JSON.parse(e.target.value));
              } catch {
                onValueChange(e.target.value);
              }
            }}
            style={{ ...inputBaseStyle, fontFamily: tok.fontMono, direction: 'ltr', unicodeBidi: 'isolate' }}
          />
        );
      }

      case 'string':
      default: {
        const strVal = rawVal !== undefined && rawVal !== null ? String(rawVal) : '';
        if (components?.Input) {
          return components.Input({
            id: `field-${idSuffix}`,
            name: idSuffix,
            type: 'text',
            value: strVal,
            placeholder,
            pattern: field.constraints?.pattern,
            disabled: isBusy,
            hasError,
            monospace: isMono,
            ariaDescribedBy: describedBy,
            onChange: (v) => onValueChange(v),
            style: bidiStyle,
          });
        }
        return (
          <input
            id={`field-${idSuffix}`}
            type="text"
            name={idSuffix}
            value={strVal}
            placeholder={placeholder}
            pattern={field.constraints?.pattern}
            disabled={isBusy}
            aria-describedby={describedBy}
            aria-invalid={hasError ? 'true' : undefined}
            onChange={(e) => onValueChange(e.target.value)}
            style={inputBaseStyle}
          />
        );
      }
    }
  };

  const summaryText = isAr && descriptor.summaryAr ? descriptor.summaryAr : descriptor.summary;
  const primaryBtnStyle: React.CSSProperties = {
    width: '100%',
    padding: '12px 20px',
    minHeight: tok.targetMin,
    background: tok.accent,
    color: tok.accentFg,
    border: 'none',
    borderRadius: '6px',
    fontSize: '14px',
    fontWeight: 700,
    cursor: isBusy ? 'not-allowed' : 'pointer',
    opacity: isBusy ? 0.7 : 1,
    transition: 'background 0.15s ease',
    fontFamily: tok.fontUi,
  };

  const innerContent = (
    <>
      <div style={{ marginBottom: '20px' }}>
        <h3
          style={{
            margin: '0 0 6px 0',
            fontSize: '18px',
            fontWeight: 700,
            color: tok.textPrimary,
          }}
        >
          {descriptor.name}
        </h3>
        {summaryText && (
          <p
            style={{
              margin: 0,
              fontSize: '13px',
              color: tok.textSecondary,
              lineHeight: 1.5,
            }}
          >
            {summaryText}
          </p>
        )}
      </div>

      {state.status === 'error' && state.errorMessage && (
        <div
          role="alert"
          data-testid="form-error-banner"
          style={{
            background: tok.badgeErrorBg,
            border: `1px solid ${tok.statusError}`,
            color: tok.statusError,
            padding: '10px 14px',
            borderRadius: '6px',
            fontSize: '13px',
            marginBottom: '16px',
          }}
        >
          {state.errorMessage}
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
        {descriptor.fields.map((field) => {
          const fieldErrors = getFieldErrors(state.errors, field.name);
          const hasError = Boolean(fieldErrors && fieldErrors.length > 0);
          const rawVal = (state.values as Record<string, unknown>)[field.name];
          const describedBy = getFieldDescribedBy(field, field.name, hasError);

          return (
            <div key={field.name} data-testid={`field-wrapper-${field.name}`}>
              {field.type !== 'boolean' && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    marginBottom: '6px',
                    gap: '6px',
                  }}
                >
                  {isStructuredGroupField(field) ? (
                    <span
                      id={`label-${field.name}`}
                      style={{
                        fontSize: '13px',
                        fontWeight: 600,
                        color: tok.textSecondary,
                      }}
                    >
                      {isAr && field.labelAr ? field.labelAr : field.label}
                      {field.required && (
                        <span style={{ color: tok.statusError, marginInlineStart: '2px' }}>*</span>
                      )}
                    </span>
                  ) : (
                    <label
                      htmlFor={`field-${field.name}`}
                      style={{
                        fontSize: '13px',
                        fontWeight: 600,
                        color: tok.textSecondary,
                      }}
                    >
                      {isAr && field.labelAr ? field.labelAr : field.label}
                      {field.required && (
                        <span style={{ color: tok.statusError, marginInlineStart: '2px' }}>*</span>
                      )}
                    </label>
                  )}
                  {field.isPii && renderPdplBadge()}
                </div>
              )}

              {renderControl(
                field,
                rawVal,
                () => (controller.state.values as Record<string, unknown>)[field.name],
                (nextVal) => handleFieldChange(field, nextVal),
                field.name,
                field.name,
                hasError,
                describedBy
              )}

              {field.description && !hasError && (
                <div
                  id={`field-${field.name}-desc`}
                  style={{
                    fontSize: '12px',
                    color: tok.textMuted,
                    marginTop: '4px',
                  }}
                >
                  {field.description}
                </div>
              )}

              {hasError && (
                <div
                  id={`field-${field.name}-err`}
                  role="alert"
                  data-testid={`error-${field.name}`}
                  style={{
                    color: tok.statusError,
                    fontSize: '12px',
                    marginTop: '4px',
                    fontWeight: 500,
                  }}
                >
                  {fieldErrors?.join(', ')}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div style={{ marginTop: '24px' }}>
        {components?.Button ? (
          <span ref={(el) => syncSlotTestId(el, 'form-submit-btn')} style={{ display: 'block', width: '100%' }}>
            {components.Button({
              type: 'submit',
              variant: 'primary',
              label: ctaLabel,
              disabled: isBusy,
              testId: 'form-submit-btn',
              ctaRole: 'primary',
              style: { width: '100%' },
            })}
          </span>
        ) : (
          <button
            type="submit"
            data-testid="form-submit-btn"
            data-taac-cta="primary"
            disabled={isBusy}
            style={primaryBtnStyle}
          >
            {ctaLabel}
          </button>
        )}
      </div>
    </>
  );

  const hasCardSlot = Boolean(components?.Card);
  return (
    <form
      data-testid="tool-action-form"
      dir={resolvedDir}
      onSubmit={handleSubmit}
      noValidate
      className={className}
      style={{
        ...(tok.rootCssVarOverrides as React.CSSProperties),
        background: hasCardSlot ? 'transparent' : tok.surface,
        backdropFilter: hasCardSlot ? undefined : tok.backdropFilter,
        border: hasCardSlot ? 'none' : `1px solid ${tok.border}`,
        borderRadius: tok.radius,
        padding: '0',
        ...(!hasCardSlot ? { padding: '24px' } : {}),
        fontFamily: tok.fontUi,
        color: tok.textPrimary,
        direction: resolvedDir,
        boxSizing: 'border-box',
        ...style,
      }}
    >
      {components?.Card
        ? components.Card({
            testId: 'tool-action-form-card',
            dir: resolvedDir,
            children: innerContent,
          })
        : innerContent}
    </form>
  );
}
