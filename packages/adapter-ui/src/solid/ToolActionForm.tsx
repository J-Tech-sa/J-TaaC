/** @jsxImportSource @j-tech-sa/taac-ui/solid */
// SPDX-License-Identifier: Apache-2.0
import { createEffect, createMemo, createSignal, onCleanup, untrack, type JSX } from 'solid-js';
import type {
  UiFormDescriptor,
  UiFieldDescriptor,
  UiSelectOption,
  TaacUiTheme,
  TaacComponentSlots,
  TaacInputSlotProps,
  TaacCheckboxSlotProps,
  TaacSelectSlotProps,
  TaacStylingMode,
  BlobUploadPort,
} from '../types.ts';
import type { ToolFormController } from '../headless/controller.ts';
import { resolveComponentStyleTokens } from '../theme.ts';
import {
  collectLookupFields,
  compactTaacDataAttributes,
  createEmptyArrayItem,
  getFieldErrors,
  joinTaacClasses,
  loadFieldLookupOptions,
  parseCheckboxBoolean,
  syncSlotTestId,
  uploadFieldBlob,
} from '../headless/helpers.ts';

/** Props accepted by the SolidJS `<ToolActionForm />` component. */
export interface ToolActionFormProps<
  TValues extends Record<string, any> = any,
  TOutput = any
> {
  descriptor: UiFormDescriptor;
  controller: ToolFormController<TValues, TOutput>;
  locale?: 'en' | 'ar' | undefined;
  dir?: 'ltr' | 'rtl' | undefined;
  theme?: TaacUiTheme | undefined;
  components?: TaacComponentSlots<any> | undefined;
  blobUpload?: BlobUploadPort | undefined;
  onSubmit?: ((values: TValues) => void) | undefined;
  disabled?: boolean | undefined;
  stylingMode?: TaacStylingMode | undefined;
  className?: string | undefined;
  style?: JSX.CSSProperties | undefined;
}

const I18N = {
  en: {
    requiredMark: '*',
    reviewChanges: 'Preview Changes',
    runAction: 'Run Query',
    validating: 'Validating...',
    preparingPreview: 'Generating Preview...',
    executing: 'Executing...',
    pdplProtected: 'PDPL Masked',
    selectPlaceholder: '-- Select --',
    addItem: 'Add Item',
    removeItem: 'Remove',
    rawData: 'Raw Data',
  },
  ar: {
    requiredMark: '*',
    reviewChanges: 'معاينة التغييرات',
    runAction: 'تشغيل الاستعلام',
    validating: 'جاري التحقق...',
    preparingPreview: 'جاري إنشاء المعاينة...',
    executing: 'جاري التنفيذ...',
    pdplProtected: 'محمي بموجب نظام حماية البيانات',
    selectPlaceholder: '-- اختر --',
    addItem: 'إضافة عنصر',
    removeItem: 'حذف',
    rawData: 'البيانات الخام',
  },
} as const;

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
 * Renders a validated, bilingual (`en` / `ar`) SolidJS input form from a `UiFormDescriptor`
 * and drives `ToolFormController` preview or execution on submit.
 */
export function ToolActionForm<
  TValues extends Record<string, any> = any,
  TOutput = any
>(props: ToolActionFormProps<TValues, TOutput>): JSX.Element {
  const [formState, setFormState] = createSignal(props.controller.state);
  const [lookupOptionsMap, setLookupOptionsMap] = createSignal<Record<string, UiSelectOption[]>>({});
  const [uploadErrors, setUploadErrors] = createSignal<Record<string, string>>({});
  const rowKeysMap = new Map<string, string[]>();
  let rowKeySeq = 0;

  const getOrSyncRowKeys = (pathKey: string, len: number): string[] => {
    let keys = rowKeysMap.get(pathKey);
    if (!keys) {
      keys = [];
      rowKeysMap.set(pathKey, keys);
    }
    while (keys.length < len) {
      rowKeySeq += 1;
      keys.push(`${pathKey}-row-${rowKeySeq}`);
    }
    if (keys.length > len) {
      keys.length = len;
    }
    return keys;
  };

  createEffect(() => {
    const ctrl = props.controller;
    setFormState({ ...ctrl.state });
    const unsub = ctrl.subscribe((s) => setFormState({ ...s }));
    onCleanup(unsub);
  });

  createEffect(() => {
    const ctrl = props.controller;
    const fields = props.descriptor.fields;
    setLookupOptionsMap({});
    setUploadErrors({});
    const lookups = collectLookupFields(fields);
    let alive = true;
    onCleanup(() => {
      alive = false;
    });
    for (const entry of lookups) {
      void loadFieldLookupOptions(ctrl.runtime, entry.field)
        .then((opts) => {
          if (!alive) return;
          setLookupOptionsMap((prev) => ({ ...prev, [entry.key]: opts }));
        })
        .catch(() => {
          // Keep static fallback options if lookup fails
        });
    }
  });

  const loc = () => props.locale ?? 'en';
  const t = () => I18N[loc()];
  const resolvedDir = () => props.dir ?? (loc() === 'ar' ? 'rtl' : 'ltr');
  const isClasses = () => (props.stylingMode ?? 'inline') === 'classes';
  const tok = () => resolveComponentStyleTokens(props.theme);
  const fieldsMemo = createMemo(() => props.descriptor.fields);

  const handleFieldChange = (field: UiFieldDescriptor, rawValue: unknown) => {
    props.controller.setFieldValue(field.name as any, coerceFieldValue(field, rawValue) as any);
  };

  const handleSubmit = async (e: Event) => {
    e.preventDefault();
    if (isPending()) return;
    try {
      const result = props.descriptor.mutates
        ? await props.controller.dryRun()
        : await props.controller.execute();
      if (!result) return;
      props.onSubmit?.(props.controller.state.values);
    } catch {
      // Controller state is updated to 'error' and onError callback is dispatched
    }
  };

  const buttonLabel = () => {
    const s = formState().status;
    if (s === 'validating') return t().validating;
    if (s === 'dry_running') return t().preparingPreview;
    if (s === 'executing') return t().executing;
    return props.descriptor.mutates ? t().reviewChanges : t().runAction;
  };

  const isPending = () => {
    const s = formState().status;
    return (
      s === 'validating' ||
      s === 'dry_running' ||
      s === 'executing' ||
      Boolean(props.disabled)
    );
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

  const fieldGroupStyle: JSX.CSSProperties = {
    'margin-bottom': '18px',
    display: 'flex',
    'flex-direction': 'column',
  };

  const labelRowStyle = (): JSX.CSSProperties => ({
    display: 'flex',
    'align-items': 'center',
    'margin-bottom': '6px',
    'font-size': '13px',
    'font-weight': '600',
    color: tok().textSecondary,
    gap: '6px',
  });

  const inputBaseStyle = (hasError: boolean, isMono = false): JSX.CSSProperties => {
    const k = tok();
    return {
      background: k.bgSubtle,
      border: `1px solid ${hasError ? k.statusError : k.border}`,
      color: k.textPrimary,
      'border-radius': '6px',
      padding: '10px 12px',
      'font-size': '14px',
      'font-family': isMono ? k.fontMono : k.fontUi,
      width: '100%',
      'min-height': k.targetMin,
      'box-sizing': 'border-box',
      ...(isMono ? { direction: 'ltr', 'unicode-bidi': 'isolate' } : {}),
    };
  };

  const primaryBtnStyle = (): JSX.CSSProperties => {
    const k = tok();
    return {
      background: k.accent,
      color: k.accentFg,
      border: 'none',
      'border-radius': '6px',
      padding: '12px 20px',
      'min-height': 'var(--taac-target-min, 44px)',
      'font-size': '14px',
      'font-weight': '700',
      cursor: isPending() ? 'not-allowed' : 'pointer',
      'font-family': k.fontUi,
      width: '100%',
      'text-align': 'center',
      'margin-top': '8px',
      opacity: isPending() ? '0.7' : '1',
      transition: 'background 0.2s ease',
    };
  };

  const secondaryBtnStyle = (danger = false): JSX.CSSProperties => {
    const k = tok();
    return {
      padding: '8px 14px',
      'min-height': 'var(--taac-target-min, 44px)',
      background: k.bgSubtle,
      color: danger ? k.statusError : k.textPrimary,
      border: `1px solid ${k.border}`,
      'border-radius': '6px',
      'font-size': '13px',
      'font-weight': '600',
      cursor: isPending() ? 'not-allowed' : 'pointer',
      'font-family': k.fontUi,
    };
  };

  const getFieldDescribedBy = (
    f: UiFieldDescriptor,
    suffix: string,
    hasErr: boolean
  ): string | undefined => (hasErr ? `field-${suffix}-err` : f.description ? `field-${suffix}-desc` : undefined);

  const isStructuredGroupField = (f: UiFieldDescriptor): boolean =>
    (f.type === 'array' && Boolean(f.items)) || (f.type === 'object' && Boolean(f.fields?.length));

  const renderPdplBadge = () => {
    if (props.components?.Badge) {
      let badgeHost: any;
      const badgeNode = () =>
        props.components!.Badge!({
          label: t().pdplProtected,
          tone: 'info',
          testId: 'pdpl-badge',
          className: 'taac-badge taac-pdpl-badge taac-mono',
          dataAttributes: {
            'data-taac-part': 'pdpl-badge',
            'data-taac-tone': 'info',
            'data-taac-mono': 'true',
          },
        });
      createEffect(() => {
        badgeNode();
        syncSlotTestId(badgeHost, 'pdpl-badge');
      });
      return (
        <span
          class="taac-slot-host"
          ref={(el: any) => {
            badgeHost = el;
            syncSlotTestId(el, 'pdpl-badge');
          }}
          style={() => (isClasses() ? undefined : { display: 'inline-flex' })}
        >
          {() => badgeNode()}
        </span>
      );
    }
    return (
      <span
        class="taac-badge taac-pdpl-badge taac-mono"
        data-testid="pdpl-badge"
        data-taac-part="pdpl-badge"
        data-taac-tone="info"
        data-taac-mono="true"
        style={() =>
          isClasses()
            ? undefined
            : {
                'font-size': '11px',
                color: tok().textPrimary,
                background: tok().accentSubtle,
                border: `1px solid ${tok().border}`,
                padding: '1px 5px',
                'border-radius': '4px',
                'font-family': tok().fontMono,
              }
        }
      >
        {() => t().pdplProtected}
      </span>
    );
  };

  const renderSecondaryButton = (
    labelFn: () => string,
    testId: string,
    onClick: () => void,
    variant: 'secondary' | 'danger' = 'secondary'
  ) => {
    const btnClassName = joinTaacClasses(
      'taac-btn',
      variant === 'danger' ? 'taac-btn-danger' : 'taac-btn-secondary'
    );
    if (props.components?.Button) {
      let btnHost: any;
      const btnNode = () =>
        props.components!.Button!({
          type: 'button',
          variant,
          label: labelFn(),
          disabled: isPending(),
          testId,
          ctaRole: 'secondary',
          className: btnClassName,
          dataAttributes: {
            'data-taac-part': 'btn',
            'data-taac-variant': variant,
            'data-taac-cta': 'secondary',
          },
          onClick,
        });
      createEffect(() => {
        btnNode();
        syncSlotTestId(btnHost, testId);
      });
      return (
        <span
          class="taac-slot-host"
          ref={(el: any) => {
            btnHost = el;
            syncSlotTestId(el, testId);
          }}
          style={() => (isClasses() ? undefined : { display: 'inline-flex' })}
        >
          {() => btnNode()}
        </span>
      );
    }
    return (
      <button
        type="button"
        class={btnClassName}
        data-testid={testId}
        data-taac-part="btn"
        data-taac-variant={variant}
        data-taac-cta="secondary"
        disabled={() => isPending()}
        style={() => (isClasses() ? undefined : secondaryBtnStyle(variant === 'danger'))}
        onClick={onClick}
      >
        {() => labelFn()}
      </button>
    );
  };

  const mountInputSlot = (
    getVal: () => unknown,
    hasErrorFn: () => boolean,
    describedByFn: () => string | undefined,
    buildProps: (
      valStr: string,
      hasErr: boolean,
      pending: boolean,
      describedBy: string | undefined
    ) => TaacInputSlotProps
  ) => {
    const valStr = () => {
      const v = getVal();
      return v !== undefined && v !== null ? String(v) : '';
    };
    const hasErrMemo = createMemo(() => Boolean(hasErrorFn()));
    const pendingMemo = createMemo(() => Boolean(isPending()));
    const describedByMemo = createMemo(() => describedByFn());
    const nodeMemo = createMemo(() => {
      const hasErr = hasErrMemo();
      const pending = pendingMemo();
      const describedBy = describedByMemo();
      return untrack(() => {
        const slotProps = buildProps(valStr(), hasErr, pending, describedBy);
        Object.defineProperties(slotProps, {
          value: { get: valStr, enumerable: true, configurable: true },
          disabled: { get: pendingMemo, enumerable: true, configurable: true },
          hasError: { get: hasErrMemo, enumerable: true, configurable: true },
          ariaDescribedBy: { get: describedByMemo, enumerable: true, configurable: true },
        });
        return props.components!.Input!(slotProps);
      });
    });
    let hostEl: HTMLDivElement | undefined;
    createEffect(() => {
      const root = hostEl ?? (nodeMemo() as any);
      const nextVal = valStr();
      const pending = pendingMemo();
      const hasErr = hasErrMemo();
      const describedBy = describedByMemo();
      const inputEl: HTMLInputElement | null =
        root && typeof root === 'object' && 'tagName' in root
          ? root.tagName === 'INPUT' || root.tagName === 'TEXTAREA'
            ? (root as HTMLInputElement)
            : typeof root.querySelector === 'function'
            ? root.querySelector('input, textarea')
            : null
          : null;
      if (inputEl) {
        if (inputEl.value !== nextVal) inputEl.value = nextVal;
        inputEl.disabled = pending;
        if (hasErr) inputEl.setAttribute('aria-invalid', 'true');
        else inputEl.removeAttribute('aria-invalid');
        if (describedBy) inputEl.setAttribute('aria-describedby', describedBy);
        else inputEl.removeAttribute('aria-describedby');
      }
    });
    return <div class="taac-slot-host taac-slot-host-block" ref={(el: any) => { hostEl = el; }}>{() => nodeMemo()}</div>;
  };

  const mountCheckboxSlot = (
    getVal: () => unknown,
    hasErrorFn: () => boolean,
    describedByFn: () => string | undefined,
    buildProps: (
      checked: boolean,
      hasErr: boolean,
      pending: boolean,
      describedBy: string | undefined
    ) => TaacCheckboxSlotProps
  ) => {
    const checkedMemo = () => parseCheckboxBoolean(getVal());
    const hasErrMemo = createMemo(() => Boolean(hasErrorFn()));
    const pendingMemo = createMemo(() => Boolean(isPending()));
    const describedByMemo = createMemo(() => describedByFn());
    const locMemo = createMemo(() => loc());
    const nodeMemo = createMemo(() => {
      const hasErr = hasErrMemo();
      const pending = pendingMemo();
      const describedBy = describedByMemo();
      locMemo();
      return untrack(() => {
        const slotProps = buildProps(checkedMemo(), hasErr, pending, describedBy);
        Object.defineProperties(slotProps, {
          checked: { get: checkedMemo, enumerable: true, configurable: true },
          disabled: { get: pendingMemo, enumerable: true, configurable: true },
          hasError: { get: hasErrMemo, enumerable: true, configurable: true },
          ariaDescribedBy: { get: describedByMemo, enumerable: true, configurable: true },
        });
        return props.components!.Checkbox!(slotProps);
      });
    });
    let hostEl: HTMLDivElement | undefined;
    createEffect(() => {
      const root = hostEl ?? (nodeMemo() as any);
      const checked = checkedMemo();
      const pending = pendingMemo();
      const hasErr = hasErrMemo();
      const describedBy = describedByMemo();
      const inputEl: HTMLInputElement | null =
        root && typeof root === 'object' && 'tagName' in root
          ? root.tagName === 'INPUT'
            ? (root as HTMLInputElement)
            : typeof root.querySelector === 'function'
            ? root.querySelector('input[type="checkbox"], input')
            : null
          : null;
      if (inputEl) {
        if (inputEl.checked !== checked) inputEl.checked = checked;
        inputEl.disabled = pending;
        if (hasErr) inputEl.setAttribute('aria-invalid', 'true');
        else inputEl.removeAttribute('aria-invalid');
        if (describedBy) inputEl.setAttribute('aria-describedby', describedBy);
        else inputEl.removeAttribute('aria-describedby');
      }
    });
    return <div class="taac-slot-host taac-slot-host-block" ref={(el: any) => { hostEl = el; }}>{() => nodeMemo()}</div>;
  };

  const mountSelectSlot = (
    getVal: () => unknown,
    resolvedOpts: () => UiSelectOption[],
    hasErrorFn: () => boolean,
    describedByFn: () => string | undefined,
    buildProps: (
      valStr: string,
      opts: UiSelectOption[],
      hasErr: boolean,
      pending: boolean,
      describedBy: string | undefined
    ) => TaacSelectSlotProps
  ) => {
    const valStr = () => {
      const v = getVal();
      return v !== undefined && v !== null ? String(v) : '';
    };
    const hasErrMemo = createMemo(() => Boolean(hasErrorFn()));
    const pendingMemo = createMemo(() => Boolean(isPending()));
    const describedByMemo = createMemo(() => describedByFn());
    const locMemo = createMemo(() => loc());
    const nodeMemo = createMemo(() => {
      const opts = resolvedOpts();
      const hasErr = hasErrMemo();
      const pending = pendingMemo();
      const describedBy = describedByMemo();
      locMemo();
      return untrack(() => {
        const slotProps = buildProps(valStr(), opts, hasErr, pending, describedBy);
        Object.defineProperties(slotProps, {
          value: { get: valStr, enumerable: true, configurable: true },
          disabled: { get: pendingMemo, enumerable: true, configurable: true },
          hasError: { get: hasErrMemo, enumerable: true, configurable: true },
          ariaDescribedBy: { get: describedByMemo, enumerable: true, configurable: true },
        });
        return props.components!.Select!(slotProps);
      });
    });
    let hostEl: HTMLDivElement | undefined;
    createEffect(() => {
      const root = hostEl ?? (nodeMemo() as any);
      const nextVal = valStr();
      const pending = pendingMemo();
      const hasErr = hasErrMemo();
      const describedBy = describedByMemo();
      const selectEl: HTMLSelectElement | null =
        root && typeof root === 'object' && 'tagName' in root
          ? root.tagName === 'SELECT'
            ? (root as HTMLSelectElement)
            : typeof root.querySelector === 'function'
            ? root.querySelector('select')
            : null
          : null;
      if (selectEl) {
        if (selectEl.value !== nextVal) selectEl.value = nextVal;
        selectEl.disabled = pending;
        if (hasErr) selectEl.setAttribute('aria-invalid', 'true');
        else selectEl.removeAttribute('aria-invalid');
        if (describedBy) selectEl.setAttribute('aria-describedby', describedBy);
        else selectEl.removeAttribute('aria-describedby');
      }
    });
    return <div class="taac-slot-host taac-slot-host-block" ref={(el: any) => { hostEl = el; }}>{() => nodeMemo()}</div>;
  };

  const rewriteRowIndexAttrs = (rootEl: any, idSuffix: string, oldIdx: number, newIdx: number) => {
    if (!rootEl || typeof rootEl.querySelectorAll !== 'function') return;
    const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const escapedSuffix = esc(idSuffix);
    const rowExactRe = new RegExp(`^array-row-${escapedSuffix}-${oldIdx}$`);
    const rmExactRe = new RegExp(`^array-remove-${escapedSuffix}-${oldIdx}$`);
    const pathIndexRe = new RegExp(
      `(^|\\s|(?:field-wrapper|field|error|label|blob-field|blob-handle|blob-error|object-group|object-raw|array-items|array-add|array-row|array-remove)-)${escapedSuffix}\\.${oldIdx}(?=\\.|-|$)`,
      'g'
    );
    const nodes = [rootEl, ...Array.from(rootEl.querySelectorAll('*'))] as Element[];
    for (const el of nodes) {
      for (const attr of ['data-testid', 'id', 'name', 'for', 'aria-labelledby', 'aria-describedby']) {
        const val = el.getAttribute?.(attr);
        if (!val) continue;
        const next = val
          .replace(rowExactRe, `array-row-${idSuffix}-${newIdx}`)
          .replace(rmExactRe, `array-remove-${idSuffix}-${newIdx}`)
          .replace(pathIndexRe, `$1${idSuffix}.${newIdx}`);
        if (next !== val) el.setAttribute(attr, next);
      }
    }
  };

  const renderControl = (
    rawField: UiFieldDescriptor,
    getVal: () => unknown,
    onValueChange: (val: unknown) => void,
    idSuffix: string,
    lookupKey: string,
    hasErrorFn: () => boolean,
    describedByFn: () => string | undefined = () => undefined
  ): any => {
    const field: UiFieldDescriptor =
      rawField.lookupToolId && rawField.type !== 'select'
        ? { ...rawField, type: 'select' }
        : rawField;

    const isMono = field.type === 'number' || Boolean(field.isPii);
    const bidiStyle: Record<string, string> | undefined = isMono
      ? { direction: 'ltr', 'unicode-bidi': 'isolate' }
      : undefined;

    const placeholder = field.isPii
      ? field.maskedPlaceholder || '••••••••'
      : field.placeholder ?? '';

    switch (field.type) {
      case 'number': {
        if (props.components?.Input) {
          return mountInputSlot(
            getVal,
            hasErrorFn,
            describedByFn,
            (valStr, hasErr, pending, describedBy) => ({
              id: `field-${idSuffix}`,
              name: idSuffix,
              type: 'number',
              value: valStr,
              placeholder,
              disabled: pending,
              hasError: hasErr,
              monospace: true,
              ariaDescribedBy: describedBy,
              min: field.constraints?.min,
              max: field.constraints?.max,
              step: field.constraints?.step ?? 'any',
              className: 'taac-input taac-input-number taac-mono',
              dataAttributes: compactTaacDataAttributes({
                'data-taac-part': 'input',
                'data-taac-mono': 'true',
                'data-taac-invalid': hasErr ? 'true' : undefined,
              }),
              onChange: (v) => onValueChange(v),
              ...(isClasses() ? {} : { style: { direction: 'ltr', 'unicode-bidi': 'isolate' } }),
            })
          );
        }
        return (
          <input
            id={`field-${idSuffix}`}
            name={idSuffix}
            type="number"
            class="taac-input taac-input-number taac-mono"
            data-taac-part="input"
            data-taac-mono="true"
            data-taac-invalid={() => (hasErrorFn() ? 'true' : undefined)}
            style={() => (isClasses() ? undefined : inputBaseStyle(hasErrorFn(), true))}
            value={() => (getVal() !== undefined && getVal() !== null ? String(getVal()) : '')}
            min={field.constraints?.min}
            max={field.constraints?.max}
            step={field.constraints?.step ?? 'any'}
            placeholder={placeholder}
            disabled={() => isPending()}
            aria-describedby={() => describedByFn()}
            aria-invalid={() => (hasErrorFn() ? 'true' : undefined)}
            onInput={(e: any) => onValueChange(e.target.value)}
          />
        );
      }

      case 'boolean': {
        if (props.components?.Checkbox) {
          return mountCheckboxSlot(
            getVal,
            hasErrorFn,
            describedByFn,
            (checked, hasErr, pending, describedBy) => ({
              id: `field-${idSuffix}`,
              name: idSuffix,
              checked,
              label: loc() === 'ar' && field.labelAr ? field.labelAr : field.label,
              disabled: pending,
              hasError: hasErr,
              ariaDescribedBy: describedBy,
              className: 'taac-checkbox',
              dataAttributes: compactTaacDataAttributes({
                'data-taac-part': 'checkbox',
                'data-taac-invalid': hasErr ? 'true' : undefined,
              }),
              onChange: (c) => onValueChange(c),
            })
          );
        }
        return (
          <label
            class="taac-checkbox-label"
            data-taac-part="checkbox-label"
            data-taac-invalid={() => (hasErrorFn() ? 'true' : undefined)}
            style={() =>
              isClasses()
                ? undefined
                : {
                    display: 'inline-flex',
                    'align-items': 'center',
                    cursor: 'pointer',
                    gap: '8px',
                    'min-height': 'var(--taac-target-min, 44px)',
                  }
            }
          >
            <input
              id={`field-${idSuffix}`}
              name={idSuffix}
              type="checkbox"
              class="taac-input taac-input-checkbox taac-checkbox"
              data-taac-part="checkbox"
              data-taac-invalid={() => (hasErrorFn() ? 'true' : undefined)}
              checked={() => parseCheckboxBoolean(getVal())}
              disabled={() => isPending()}
              aria-describedby={() => describedByFn()}
              aria-invalid={() => (hasErrorFn() ? 'true' : undefined)}
              style={() => (isClasses() ? undefined : { 'accent-color': tok().accent })}
              onChange={(e: any) => onValueChange(Boolean(e.target.checked))}
            />
            <span
              class="taac-checkbox-text"
              style={() => (isClasses() ? undefined : { 'font-size': '14px', color: tok().textPrimary })}
            >
              {() => (loc() === 'ar' && field.labelAr ? field.labelAr : field.label)}
            </span>
          </label>
        );
      }

      case 'select': {
        const resolvedOpts = () => lookupOptionsMap()[lookupKey] ?? field.options ?? [];
        if (props.components?.Select) {
          return mountSelectSlot(
            getVal,
            resolvedOpts,
            hasErrorFn,
            describedByFn,
            (valStr, opts, hasErr, pending, describedBy) => ({
              id: `field-${idSuffix}`,
              name: idSuffix,
              value: valStr,
              options: opts.map((o) => ({
                value: String(o.value),
                label: loc() === 'ar' && o.labelAr ? o.labelAr : o.label,
              })),
              placeholder: t().selectPlaceholder,
              disabled: pending,
              hasError: hasErr,
              ariaDescribedBy: describedBy,
              className: 'taac-select',
              dataAttributes: compactTaacDataAttributes({
                'data-taac-part': 'select',
                'data-taac-invalid': hasErr ? 'true' : undefined,
              }),
              onChange: (v) => onValueChange(v),
            })
          );
        }
        return (
          <select
            id={`field-${idSuffix}`}
            name={idSuffix}
            class="taac-input taac-select"
            data-taac-part="select"
            data-taac-invalid={() => (hasErrorFn() ? 'true' : undefined)}
            style={() => (isClasses() ? undefined : inputBaseStyle(hasErrorFn()))}
            value={() => (getVal() !== undefined && getVal() !== null ? String(getVal()) : '')}
            disabled={() => isPending()}
            aria-describedby={() => describedByFn()}
            aria-invalid={() => (hasErrorFn() ? 'true' : undefined)}
            onChange={(e: any) => onValueChange(e.target.value)}
          >
            <option value="">{() => t().selectPlaceholder}</option>
            {() =>
              resolvedOpts().map((opt) => (
                <option
                  value={String(opt.value)}
                  selected={
                    getVal() !== undefined &&
                    getVal() !== null &&
                    String(getVal()) === String(opt.value)
                  }
                >
                  {loc() === 'ar' && opt.labelAr ? opt.labelAr : opt.label}
                </option>
              ))
            }
          </select>
        );
      }

      case 'date': {
        if (props.components?.Input) {
          return mountInputSlot(
            getVal,
            hasErrorFn,
            describedByFn,
            (valStr, hasErr, pending, describedBy) => ({
              id: `field-${idSuffix}`,
              name: idSuffix,
              type: 'date',
              value: valStr,
              disabled: pending,
              hasError: hasErr,
              ariaDescribedBy: describedBy,
              className: 'taac-input taac-input-date',
              dataAttributes: compactTaacDataAttributes({
                'data-taac-part': 'input',
                'data-taac-invalid': hasErr ? 'true' : undefined,
              }),
              onChange: (v) => onValueChange(v),
            })
          );
        }
        return (
          <input
            id={`field-${idSuffix}`}
            name={idSuffix}
            type="date"
            class="taac-input taac-input-date"
            data-taac-part="input"
            data-taac-invalid={() => (hasErrorFn() ? 'true' : undefined)}
            style={() => (isClasses() ? undefined : inputBaseStyle(hasErrorFn()))}
            value={() => (getVal() !== undefined && getVal() !== null ? String(getVal()) : '')}
            disabled={() => isPending()}
            aria-describedby={() => describedByFn()}
            aria-invalid={() => (hasErrorFn() ? 'true' : undefined)}
            onInput={(e: any) => onValueChange(e.target.value)}
          />
        );
      }

      case 'blob': {
        return (
          <div
            class="taac-blob-field"
            data-testid={`blob-field-${idSuffix}`}
            data-taac-part="blob-field"
            style={() =>
              isClasses() ? undefined : { display: 'flex', 'flex-direction': 'column', gap: '8px' }
            }
          >
            <input
              id={`field-${idSuffix}`}
              name={idSuffix}
              type="file"
              class="taac-input taac-input-file"
              data-taac-part="input"
              data-taac-invalid={() =>
                hasErrorFn() || Boolean(uploadErrors()[idSuffix]) ? 'true' : undefined
              }
              accept={field.accept}
              disabled={() => isPending()}
              aria-describedby={() => {
                const descId = describedByFn();
                const hasUpErr = Boolean(uploadErrors()[idSuffix]);
                if (!hasUpErr) return descId;
                return descId ? `${descId} blob-error-${idSuffix}` : `blob-error-${idSuffix}`;
              }}
              aria-invalid={() => (hasErrorFn() || Boolean(uploadErrors()[idSuffix]) ? 'true' : undefined)}
              style={() => (isClasses() ? undefined : inputBaseStyle(hasErrorFn()))}
              onChange={(e: any) => {
                const target = e.target as HTMLInputElement & { __taacMockFile?: unknown };
                const selected = target.files?.[0] ?? target.__taacMockFile;
                if (!selected) return;
                void uploadFieldBlob(
                  props.blobUpload ?? props.controller.blobUpload,
                  selected,
                  field
                )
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
            />
            <div>
              {() => {
                const v = getVal();
                return typeof v === 'string' && v.startsWith('blob:sha256:') ? (
                  <div
                    class="taac-blob-handle taac-mono"
                    data-testid={`blob-handle-${idSuffix}`}
                    data-taac-part="blob-handle"
                    data-taac-mono="true"
                    style={() =>
                      isClasses()
                        ? undefined
                        : {
                            'font-size': '12px',
                            'font-family': tok().fontMono,
                            color: tok().accent,
                            direction: 'ltr',
                            'unicode-bidi': 'isolate',
                            'word-break': 'break-all',
                          }
                    }
                  >
                    {v}
                  </div>
                ) : null;
              }}
            </div>
            <div>
              {() => {
                const errMsg = uploadErrors()[idSuffix];
                return errMsg ? (
                  <div
                    id={`blob-error-${idSuffix}`}
                    role="alert"
                    class="taac-blob-error taac-field-error"
                    data-testid={`blob-error-${idSuffix}`}
                    data-taac-part="blob-error"
                    style={() =>
                      isClasses() ? undefined : { 'font-size': '12px', color: tok().statusError }
                    }
                  >
                    {errMsg}
                  </div>
                ) : null;
              }}
            </div>
          </div>
        );
      }

      case 'array': {
        if (field.items) {
          const itemSpec = field.items;
          const getArr = (): unknown[] => {
            const v = getVal();
            return Array.isArray(v) ? v : [];
          };
          const rowCount = createMemo(() => getArr().length);
          const rowCache = new Map<string, { el: any; getIdx: () => number; setIdx: (i: number) => void }>();

          const buildRowNode = (rowKey: string, initialIdx: number) => {
            const [idxSig, setIdxSig] = createSignal(initialIdx);
            const rawEl: any = (
              <div
                class="taac-array-row"
                data-row-key={rowKey}
                data-testid={`array-row-${idSuffix}-${initialIdx}`}
                data-taac-part="array-row"
                style={() =>
                  isClasses()
                    ? undefined
                    : {
                        display: 'flex',
                        'flex-direction': 'column',
                        gap: '10px',
                        padding: '12px',
                        border: `1px solid ${tok().border}`,
                        'border-radius': '6px',
                        background: tok().bgSubtle,
                      }
                }
              >
                {itemSpec.type === 'object' &&
                itemSpec.fields &&
                itemSpec.fields.length > 0 ? (
                  <div
                    class="taac-array-grid"
                    data-taac-part="array-grid"
                    style={() =>
                      isClasses()
                        ? undefined
                        : {
                            display: 'grid',
                            'grid-template-columns': 'repeat(auto-fit, minmax(160px, 1fr))',
                            gap: '10px',
                          }
                    }
                  >
                    {itemSpec.fields.map((sub) => {
                      const subIdFn = () => `${idSuffix}.${idxSig()}.${sub.name}`;
                      const subError = () => getFieldErrors(formState().errors, subIdFn())?.join(', ');
                      const getRowObj = (): Record<string, unknown> => {
                        const rowVal = getArr()[idxSig()];
                        return rowVal && typeof rowVal === 'object' && !Array.isArray(rowVal)
                          ? (rowVal as Record<string, unknown>)
                          : {};
                      };
                      return (
                        <div
                          class="taac-field-group"
                          data-testid={`field-wrapper-${idSuffix}.${initialIdx}.${sub.name}`}
                          data-taac-part="field-group"
                          data-taac-invalid={() => (Boolean(subError()) ? 'true' : undefined)}
                        >
                          {sub.type !== 'boolean' ? (
                            <div
                              class="taac-label-row"
                              data-taac-part="label-row"
                              style={() =>
                                isClasses()
                                  ? undefined
                                  : {
                                      display: 'flex',
                                      'align-items': 'center',
                                      gap: '6px',
                                      'margin-bottom': '4px',
                                    }
                              }
                            >
                              {isStructuredGroupField(sub) ? (
                                <span
                                  id={`label-${idSuffix}.${initialIdx}.${sub.name}`}
                                  class="taac-label"
                                  data-taac-part="label"
                                  style={() =>
                                    isClasses()
                                      ? undefined
                                      : {
                                          'font-size': '12px',
                                          'font-weight': '600',
                                          color: tok().textSecondary,
                                        }
                                  }
                                >
                                  {() => (loc() === 'ar' && sub.labelAr ? sub.labelAr : sub.label)}
                                </span>
                              ) : (
                                <label
                                  for={`field-${idSuffix}.${initialIdx}.${sub.name}`}
                                  class="taac-label"
                                  data-taac-part="label"
                                  style={() =>
                                    isClasses()
                                      ? undefined
                                      : {
                                          'font-size': '12px',
                                          'font-weight': '600',
                                          color: tok().textSecondary,
                                        }
                                  }
                                >
                                  {() => (loc() === 'ar' && sub.labelAr ? sub.labelAr : sub.label)}
                                </label>
                              )}
                              {sub.required ? (
                                <span
                                  class="taac-required-mark"
                                  data-taac-part="required-mark"
                                  style={() => (isClasses() ? undefined : { color: tok().statusError })}
                                >
                                  {t().requiredMark}
                                </span>
                              ) : null}
                              {sub.isPii ? renderPdplBadge() : null}
                            </div>
                          ) : null}
                          {renderControl(
                            sub,
                            () => getRowObj()[sub.name],
                            (nextSubVal) => {
                              const curIdx = idxSig();
                              const currentArr = [...getArr()];
                              currentArr[curIdx] = {
                                ...getRowObj(),
                                [sub.name]: coerceFieldValue(sub, nextSubVal),
                              };
                              onValueChange(currentArr);
                            },
                            `${idSuffix}.${initialIdx}.${sub.name}`,
                            `${lookupKey}.*.${sub.name}`,
                            () => Boolean(subError()),
                            () => getFieldDescribedBy(sub, subIdFn(), Boolean(subError()))
                          )}
                          <div>
                            {() =>
                              Boolean(sub.description) && !subError() ? (
                                <span
                                  id={`field-${subIdFn()}-desc`}
                                  class="taac-field-desc"
                                  data-taac-part="field-desc"
                                  style={() =>
                                    isClasses()
                                      ? undefined
                                      : {
                                          display: 'block',
                                          'font-size': '12px',
                                          color: tok().textMuted,
                                          'margin-top': '4px',
                                        }
                                  }
                                >
                                  {sub.description}
                                </span>
                              ) : null
                            }
                          </div>
                          <div>
                            {() => {
                              const err = subError();
                              return err ? (
                                <span
                                  id={`field-${subIdFn()}-err`}
                                  role="alert"
                                  class="taac-field-error"
                                  data-testid={`error-${subIdFn()}`}
                                  data-taac-part="field-error"
                                  style={() =>
                                    isClasses()
                                      ? undefined
                                      : {
                                          display: 'block',
                                          'font-size': '12px',
                                          color: tok().statusError,
                                          'margin-top': '4px',
                                          'font-weight': '500',
                                        }
                                  }
                                >
                                  {err}
                                </span>
                              ) : null;
                            }}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  (() => {
                    const itemIdFn = () => `${idSuffix}.${idxSig()}`;
                    const itemError = () => getFieldErrors(formState().errors, itemIdFn())?.join(', ');
                    return (
                      <div
                        class="taac-field-group"
                        data-taac-part="field-group"
                        data-taac-invalid={() => (Boolean(itemError()) ? 'true' : undefined)}
                      >
                        {renderControl(
                          itemSpec,
                          () => getArr()[idxSig()],
                          (nextItemVal) => {
                            const curIdx = idxSig();
                            const currentArr = [...getArr()];
                            currentArr[curIdx] = coerceFieldValue(itemSpec, nextItemVal);
                            onValueChange(currentArr);
                          },
                          `${idSuffix}.${initialIdx}`,
                          `${lookupKey}.*`,
                          () => Boolean(itemError()),
                          () => getFieldDescribedBy(itemSpec, itemIdFn(), Boolean(itemError()))
                        )}
                        <div>
                          {() =>
                            Boolean(itemSpec.description) && !itemError() ? (
                              <span
                                id={`field-${itemIdFn()}-desc`}
                                class="taac-field-desc"
                                data-taac-part="field-desc"
                                style={() =>
                                  isClasses()
                                    ? undefined
                                    : {
                                        display: 'block',
                                        'font-size': '12px',
                                        color: tok().textMuted,
                                        'margin-top': '4px',
                                      }
                                }
                              >
                                {itemSpec.description}
                              </span>
                            ) : null
                          }
                        </div>
                        <div>
                          {() => {
                            const err = itemError();
                            return err ? (
                              <span
                                id={`field-${itemIdFn()}-err`}
                                role="alert"
                                class="taac-field-error"
                                data-testid={`error-${itemIdFn()}`}
                                data-taac-part="field-error"
                                style={() =>
                                  isClasses()
                                    ? undefined
                                    : {
                                        display: 'block',
                                        'font-size': '12px',
                                        color: tok().statusError,
                                        'margin-top': '4px',
                                        'font-weight': '500',
                                      }
                                }
                              >
                                {err}
                              </span>
                            ) : null;
                          }}
                        </div>
                      </div>
                    );
                  })()
                )}
                <div
                  class="taac-array-row-actions"
                  data-taac-part="array-row-actions"
                  style={() => (isClasses() ? undefined : { display: 'flex', 'justify-content': 'flex-end' })}
                >
                  {renderSecondaryButton(
                    () => t().removeItem,
                    `array-remove-${idSuffix}-${initialIdx}`,
                    () => {
                      const rmIdx = idxSig();
                      const existingKeys = rowKeysMap.get(idSuffix);
                      if (existingKeys && rmIdx < existingKeys.length) {
                        const [removedKey] = existingKeys.splice(rmIdx, 1);
                        if (removedKey) rowCache.delete(removedKey);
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
                          const rowIdxNum = Number(rowIdxStr);
                          if (Number.isInteger(rowIdxNum)) {
                            if (rowIdxNum === rmIdx) continue;
                            if (rowIdxNum > rmIdx) {
                              const tail = dotIdx >= 0 ? rest.slice(dotIdx) : '';
                              next[`${prefix}${rowIdxNum - 1}${tail}`] = v;
                              continue;
                            }
                          }
                          next[k] = v;
                        }
                        return next;
                      });
                      const nextArr = getArr().filter((_, i) => i !== rmIdx);
                      onValueChange(nextArr);
                    },
                    'danger'
                  )}
                </div>
              </div>
            );
            const el = typeof document !== 'undefined' && typeof rawEl === 'function' ? rawEl() : rawEl;
            return { el, getIdx: idxSig, setIdx: setIdxSig };
          };

          return (
            <div
              role="group"
              aria-labelledby={`label-${idSuffix}`}
              class="taac-array-group"
              data-testid={`array-items-${idSuffix}`}
              data-taac-part="array-group"
              data-taac-invalid={() => (hasErrorFn() ? 'true' : undefined)}
              style={() =>
                isClasses()
                  ? undefined
                  : {
                      display: 'flex',
                      'flex-direction': 'column',
                      gap: '10px',
                      padding: '12px',
                      border: `1px solid ${tok().border}`,
                      'border-radius': '6px',
                      background: tok().surface,
                    }
              }
            >
              <div
                class="taac-array-rows"
                data-taac-part="array-rows"
                style={() =>
                  isClasses() ? undefined : { display: 'flex', 'flex-direction': 'column', gap: '10px' }
                }
              >
                {() => {
                  const len = rowCount();
                  const keys = getOrSyncRowKeys(idSuffix, len);
                  const activeSet = new Set(keys);
                  for (const cachedKey of rowCache.keys()) {
                    if (!activeSet.has(cachedKey)) rowCache.delete(cachedKey);
                  }
                  return keys.map((rowKey, idx) => {
                    let entry = rowCache.get(rowKey);
                    if (!entry) {
                      entry = untrack(() => buildRowNode(rowKey, idx));
                      rowCache.set(rowKey, entry);
                    } else {
                      const prevIdx = untrack(entry.getIdx);
                      if (prevIdx !== idx) {
                        rewriteRowIndexAttrs(entry.el, idSuffix, prevIdx, idx);
                        entry.setIdx(idx);
                      }
                    }
                    return entry.el;
                  });
                }}
              </div>
              <div class="taac-array-actions">
                {renderSecondaryButton(
                  () => t().addItem,
                  `array-add-${idSuffix}`,
                  () => {
                    onValueChange([...getArr(), createEmptyArrayItem(itemSpec)]);
                  }
                )}
              </div>
            </div>
          );
        }

        return (
          <textarea
            id={`field-${idSuffix}`}
            name={idSuffix}
            rows={3}
            class="taac-input taac-input-json taac-textarea taac-mono"
            data-taac-part="textarea"
            data-taac-mono="true"
            data-taac-invalid={() => (hasErrorFn() ? 'true' : undefined)}
            style={() => (isClasses() ? undefined : inputBaseStyle(hasErrorFn(), true))}
            value={() =>
              typeof getVal() === 'object' && getVal() !== null
                ? JSON.stringify(getVal(), null, 2)
                : getVal() !== undefined && getVal() !== null
                ? String(getVal())
                : ''
            }
            placeholder={placeholder}
            disabled={() => isPending()}
            aria-describedby={() => describedByFn()}
            aria-invalid={() => (hasErrorFn() ? 'true' : undefined)}
            onInput={(e: any) => {
              try {
                onValueChange(JSON.parse(e.target.value));
              } catch {
                onValueChange(e.target.value);
              }
            }}
          />
        );
      }

      case 'object': {
        if (field.fields && field.fields.length > 0) {
          const getObj = (): Record<string, unknown> => {
            const v = getVal();
            return v && typeof v === 'object' && !Array.isArray(v)
              ? (v as Record<string, unknown>)
              : {};
          };
          return (
            <fieldset
              role="group"
              aria-labelledby={`label-${idSuffix}`}
              class="taac-object-fieldset"
              data-testid={`object-group-${idSuffix}`}
              data-taac-part="object-fieldset"
              data-taac-invalid={() => (hasErrorFn() ? 'true' : undefined)}
              style={() =>
                isClasses()
                  ? undefined
                  : {
                      margin: '0',
                      padding: '12px',
                      border: `1px solid ${tok().border}`,
                      'border-radius': '6px',
                      display: 'flex',
                      'flex-direction': 'column',
                      gap: '12px',
                    }
              }
            >
              {field.fields.map((sub) => {
                const subId = `${idSuffix}.${sub.name}`;
                const subError = () => getFieldErrors(formState().errors, subId)?.join(', ');
                return (
                  <div
                    class="taac-field-group"
                    data-testid={`field-wrapper-${subId}`}
                    data-taac-part="field-group"
                    data-taac-invalid={() => (Boolean(subError()) ? 'true' : undefined)}
                  >
                    {sub.type !== 'boolean' ? (
                      <div
                        class="taac-label-row"
                        data-taac-part="label-row"
                        style={() =>
                          isClasses()
                            ? undefined
                            : {
                                display: 'flex',
                                'align-items': 'center',
                                gap: '6px',
                                'margin-bottom': '4px',
                              }
                        }
                      >
                        {isStructuredGroupField(sub) ? (
                          <span
                            id={`label-${subId}`}
                            class="taac-label"
                            data-taac-part="label"
                            style={() =>
                              isClasses()
                                ? undefined
                                : {
                                    'font-size': '12px',
                                    'font-weight': '600',
                                    color: tok().textSecondary,
                                  }
                            }
                          >
                            {() => (loc() === 'ar' && sub.labelAr ? sub.labelAr : sub.label)}
                          </span>
                        ) : (
                          <label
                            for={`field-${subId}`}
                            class="taac-label"
                            data-taac-part="label"
                            style={() =>
                              isClasses()
                                ? undefined
                                : {
                                    'font-size': '12px',
                                    'font-weight': '600',
                                    color: tok().textSecondary,
                                  }
                            }
                          >
                            {() => (loc() === 'ar' && sub.labelAr ? sub.labelAr : sub.label)}
                          </label>
                        )}
                        {sub.required ? (
                          <span
                            class="taac-required-mark"
                            data-taac-part="required-mark"
                            style={() => (isClasses() ? undefined : { color: tok().statusError })}
                          >
                            {t().requiredMark}
                          </span>
                        ) : null}
                        {sub.isPii ? renderPdplBadge() : null}
                      </div>
                    ) : null}
                    {renderControl(
                      sub,
                      () => getObj()[sub.name],
                      (nextSubVal) => {
                        onValueChange({
                          ...getObj(),
                          [sub.name]: coerceFieldValue(sub, nextSubVal),
                        });
                      },
                      subId,
                      `${lookupKey}.${sub.name}`,
                      () => Boolean(subError()),
                      () => getFieldDescribedBy(sub, subId, Boolean(subError()))
                    )}
                    <div>
                      {() =>
                        Boolean(sub.description) && !subError() ? (
                          <span
                            id={`field-${subId}-desc`}
                            class="taac-field-desc"
                            data-taac-part="field-desc"
                            style={() =>
                              isClasses()
                                ? undefined
                                : {
                                    display: 'block',
                                    'font-size': '12px',
                                    color: tok().textMuted,
                                    'margin-top': '4px',
                                  }
                            }
                          >
                            {sub.description}
                          </span>
                        ) : null
                      }
                    </div>
                    <div>
                      {() => {
                        const err = subError();
                        return err ? (
                          <span
                            id={`field-${subId}-err`}
                            role="alert"
                            class="taac-field-error"
                            data-testid={`error-${subId}`}
                            data-taac-part="field-error"
                            style={() =>
                              isClasses()
                                ? undefined
                                : {
                                    display: 'block',
                                    'font-size': '12px',
                                    color: tok().statusError,
                                    'margin-top': '4px',
                                    'font-weight': '500',
                                  }
                            }
                          >
                            {err}
                          </span>
                        ) : null;
                      }}
                    </div>
                  </div>
                );
              })}
              <details
                class="taac-details"
                data-testid={`object-raw-${idSuffix}`}
                data-taac-part="details"
              >
                <summary
                  class="taac-details-summary"
                  data-taac-part="details-summary"
                  style={() =>
                    isClasses()
                      ? undefined
                      : {
                          display: 'inline-flex',
                          'align-items': 'center',
                          'min-height': tok().targetMin,
                          'font-size': '12px',
                          color: tok().textMuted,
                          cursor: 'pointer',
                          'user-select': 'none',
                        }
                  }
                >
                  {() => t().rawData}
                </summary>
                <textarea
                  id={`field-${idSuffix}`}
                  name={idSuffix}
                  rows={3}
                  class="taac-input taac-input-json taac-textarea taac-mono"
                  data-taac-part="textarea"
                  data-taac-mono="true"
                  data-taac-invalid={() => (hasErrorFn() ? 'true' : undefined)}
                  style={() =>
                    isClasses() ? undefined : { ...inputBaseStyle(hasErrorFn(), true), 'margin-top': '6px' }
                  }
                  value={() =>
                    typeof getVal() === 'object' && getVal() !== null
                      ? JSON.stringify(getVal(), null, 2)
                      : getVal() !== undefined && getVal() !== null
                      ? String(getVal())
                      : ''
                  }
                  placeholder={placeholder}
                  disabled={() => isPending()}
                  aria-describedby={() => describedByFn()}
                  aria-invalid={() => (hasErrorFn() ? 'true' : undefined)}
                  onInput={(e: any) => {
                    try {
                      onValueChange(JSON.parse(e.target.value));
                    } catch {
                      onValueChange(e.target.value);
                    }
                  }}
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
            class="taac-input taac-input-json taac-textarea taac-mono"
            data-taac-part="textarea"
            data-taac-mono="true"
            data-taac-invalid={() => (hasErrorFn() ? 'true' : undefined)}
            style={() => (isClasses() ? undefined : inputBaseStyle(hasErrorFn(), true))}
            value={() =>
              typeof getVal() === 'object' && getVal() !== null
                ? JSON.stringify(getVal(), null, 2)
                : getVal() !== undefined && getVal() !== null
                ? String(getVal())
                : ''
            }
            placeholder={placeholder}
            disabled={() => isPending()}
            aria-describedby={() => describedByFn()}
            aria-invalid={() => (hasErrorFn() ? 'true' : undefined)}
            onInput={(e: any) => {
              try {
                onValueChange(JSON.parse(e.target.value));
              } catch {
                onValueChange(e.target.value);
              }
            }}
          />
        );
      }

      case 'string':
      default: {
        if (props.components?.Input) {
          return mountInputSlot(
            getVal,
            hasErrorFn,
            describedByFn,
            (valStr, hasErr, pending, describedBy) => ({
              id: `field-${idSuffix}`,
              name: idSuffix,
              type: 'text',
              value: valStr,
              placeholder,
              pattern: field.constraints?.pattern,
              disabled: pending,
              hasError: hasErr,
              monospace: isMono,
              ariaDescribedBy: describedBy,
              className: joinTaacClasses('taac-input taac-input-text', isMono && 'taac-mono'),
              dataAttributes: compactTaacDataAttributes({
                'data-taac-part': 'input',
                'data-taac-mono': isMono ? 'true' : undefined,
                'data-taac-invalid': hasErr ? 'true' : undefined,
              }),
              onChange: (v) => onValueChange(v),
              ...(isClasses() ? {} : { style: bidiStyle }),
            })
          );
        }
        return (
          <input
            id={`field-${idSuffix}`}
            name={idSuffix}
            type="text"
            class={joinTaacClasses('taac-input taac-input-text', isMono && 'taac-mono')}
            data-taac-part="input"
            data-taac-mono={isMono ? 'true' : undefined}
            data-taac-invalid={() => (hasErrorFn() ? 'true' : undefined)}
            style={() => (isClasses() ? undefined : inputBaseStyle(hasErrorFn(), isMono))}
            value={() => (getVal() !== undefined && getVal() !== null ? String(getVal()) : '')}
            placeholder={placeholder}
            pattern={field.constraints?.pattern}
            disabled={() => isPending()}
            aria-describedby={() => describedByFn()}
            aria-invalid={() => (hasErrorFn() ? 'true' : undefined)}
            onInput={(e: any) => onValueChange(e.target.value)}
          />
        );
      }
    }
  };

  const renderFormBody = () => (
    <div>
      <div
        class="taac-header"
        data-taac-part="header"
        style={() => (isClasses() ? undefined : { 'margin-bottom': '16px' })}
      >
        <h3
          class="taac-title"
          data-taac-part="title"
          style={() =>
            isClasses()
              ? undefined
              : {
                  margin: '0 0 4px 0',
                  'font-size': '18px',
                  'font-weight': '700',
                  color: tok().textPrimary,
                }
          }
        >
          {props.descriptor.name}
        </h3>
        <div>
          {() => {
            const summary =
              loc() === 'ar' && props.descriptor.summaryAr
                ? props.descriptor.summaryAr
                : props.descriptor.summary;
            return summary ? (
              <p
                class="taac-summary"
                data-taac-part="summary"
                style={() =>
                  isClasses()
                    ? undefined
                    : {
                        margin: 0,
                        'font-size': '13px',
                        color: tok().textSecondary,
                        'line-height': '1.5',
                      }
                }
              >
                {summary}
              </p>
            ) : null;
          }}
        </div>
      </div>

      <div class="taac-form-error-slot">
        {() =>
          formState().status === 'error' && Boolean(formState().errorMessage) ? (
            <div
              role="alert"
              class="taac-error-banner"
              data-testid="form-error-banner"
              data-taac-part="error-banner"
              data-taac-tone="danger"
              style={() =>
                isClasses()
                  ? undefined
                  : {
                      background:
                        props.theme === undefined
                          ? tok().badgeErrorBg
                          : tok().theme.riskBadges.critical.background,
                      border: `1px solid ${tok().statusError}`,
                      color: tok().statusError,
                      padding: '10px 14px',
                      'border-radius': '6px',
                      'font-size': '13px',
                      'margin-bottom': '16px',
                    }
              }
            >
              {formState().errorMessage}
            </div>
          ) : null
        }
      </div>

      <div class="taac-fields" data-taac-part="fields">
        {() => {
          const fs = fieldsMemo();
          return untrack(() =>
            fs.map((field) => {
              const fieldLabel = () => (loc() === 'ar' && field.labelAr ? field.labelAr : field.label);
              const error = () => getFieldErrors(formState().errors, field.name)?.join(', ');

              return (
                <div
                  class={`taac-field-group taac-field-${field.name}`}
                  data-testid={`field-wrapper-${field.name}`}
                  data-taac-part="field-group"
                  data-taac-invalid={() => (Boolean(error()) ? 'true' : undefined)}
                  style={() => (isClasses() ? undefined : fieldGroupStyle)}
                >
                  {field.type !== 'boolean' ? (
                    <div
                      class="taac-label-row"
                      data-taac-part="label-row"
                      style={() => (isClasses() ? undefined : labelRowStyle())}
                    >
                      {isStructuredGroupField(field) ? (
                        <span id={`label-${field.name}`} class="taac-label" data-taac-part="label">
                          {() => fieldLabel()}
                        </span>
                      ) : (
                        <label for={`field-${field.name}`} class="taac-label" data-taac-part="label">
                          {() => fieldLabel()}
                        </label>
                      )}
                      {field.required ? (
                        <span
                          class="taac-required-mark"
                          data-taac-part="required-mark"
                          style={() => (isClasses() ? undefined : { color: tok().statusError })}
                        >
                          {t().requiredMark}
                        </span>
                      ) : null}
                      {field.isPii ? renderPdplBadge() : null}
                    </div>
                  ) : null}

                  {renderControl(
                    field,
                    () => (formState().values as Record<string, unknown>)[field.name],
                    (nextVal) => handleFieldChange(field, nextVal),
                    field.name,
                    field.name,
                    () => Boolean(error()),
                    () => getFieldDescribedBy(field, field.name, Boolean(error()))
                  )}

                  <div class="taac-field-desc-slot">
                    {() =>
                      Boolean(field.description) && !error() ? (
                        <span
                          id={`field-${field.name}-desc`}
                          class="taac-field-desc"
                          data-taac-part="field-desc"
                          style={() =>
                            isClasses()
                              ? undefined
                              : { 'font-size': '12px', color: tok().textMuted, 'margin-top': '4px' }
                          }
                        >
                          {field.description}
                        </span>
                      ) : null
                    }
                  </div>

                  <div class="taac-field-error-slot">
                    {() => {
                      const err = error();
                      return err ? (
                        <span
                          id={`field-${field.name}-err`}
                          role="alert"
                          class="taac-field-error"
                          data-testid={`error-${field.name}`}
                          data-taac-part="field-error"
                          style={() =>
                            isClasses()
                              ? undefined
                              : {
                                  'font-size': '12px',
                                  color: tok().statusError,
                                  'margin-top': '4px',
                                  'font-weight': '500',
                                }
                          }
                        >
                          {err}
                        </span>
                      ) : null;
                    }}
                  </div>
                </div>
              );
            })
          );
        }}
      </div>

      <div
        class="taac-submit-row"
        data-taac-part="submit-row"
        style={() => (isClasses() ? undefined : { 'margin-top': '24px' })}
      >
        {props.components?.Button ? (
          () => {
            let submitHost: any;
            const submitNode = props.components!.Button!({
              type: 'submit',
              variant: 'primary',
              label: buttonLabel(),
              disabled: isPending(),
              testId: 'form-submit-btn',
              ctaRole: 'primary',
              className: 'taac-btn taac-primary-cta',
              dataAttributes: {
                'data-taac-part': 'btn',
                'data-taac-variant': 'primary',
                'data-taac-cta': 'primary',
              },
              ...(isClasses() ? {} : { style: { width: '100%' } }),
            });
            createEffect(() => {
              syncSlotTestId(submitHost, 'form-submit-btn');
            });
            return (
              <span
                class="taac-slot-host taac-slot-host-block"
                ref={(el: any) => {
                  submitHost = el;
                  syncSlotTestId(el, 'form-submit-btn');
                }}
                style={() => (isClasses() ? undefined : { display: 'block', width: '100%' })}
              >
                {submitNode}
              </span>
            );
          }
        ) : (
          <button
            type="submit"
            class="taac-btn taac-primary-cta"
            data-testid="form-submit-btn"
            data-taac-part="btn"
            data-taac-variant="primary"
            data-taac-cta="primary"
            style={() => (isClasses() ? undefined : primaryBtnStyle())}
            disabled={() => isPending()}
          >
            {() => buttonLabel()}
          </button>
        )}
      </div>
    </div>
  );

  const formBodyNode = renderFormBody();
  const hasCardSlot = Boolean(props.components?.Card);

  return (
    <form
      data-testid="tool-action-form"
      data-taac-part="action-form"
      data-taac-has-card-slot={hasCardSlot ? 'true' : undefined}
      dir={() => resolvedDir()}
      class={joinTaacClasses('taac-action-form', 'taac-form-container', props.className)}
      style={() => (isClasses() ? props.style : containerStyle())}
      onSubmit={handleSubmit}
      noValidate
    >
      {props.components?.Card
        ? () =>
            props.components!.Card!({
              testId: 'tool-action-form-card',
              dir: resolvedDir(),
              className: 'taac-action-form-card',
              dataAttributes: { 'data-taac-part': 'action-form-card' },
              children: formBodyNode,
            })
        : formBodyNode}
    </form>
  ) as unknown as JSX.Element;
}
