/**
 * @j-tech-sa/taac-ui — v0.3.0 Structured Forms, Lookup Selects, BlobUpload, OutputView & Slots Suite
 *
 * Exercises 1:1 parity across React (`@j-tech-sa/taac-ui/react`) and SolidJS (`@j-tech-sa/taac-ui/solid`):
 * 1. Structured repeating array rows (`Add Item`, edit subfields, `Remove`)
 * 2. Nested object field groups (`<fieldset>` sub-inputs + collapsible Raw Data sync)
 * 3. Declarative `lookupToolId` async `<select>` option loading via governed runtime (`0` `fetch()`)
 * 4. `BlobUploadPort` (`blob:sha256:<64hex>`, `0` Base64) + `maxBytes` rejection edge case
 * 5. `<ToolOutputView />` (`table` / `kv` / `cards`, PDPL human masking, empty state, Arabic RTL)
 * 6. Zero-coupling `components={{ Input, Select, Checkbox, Button, Badge, Card }}` slot overrides
 * 7. `createTypedToolFormController<InferToolMap<...>, K>` + pointer-first / single-focus / plain-language DOM invariants
 *
 * NOTE: Never pass raw Happy-DOM Element/Window references directly into `node:assert`.
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import type { Root } from 'react-dom/client';
import { GlobalWindow } from 'happy-dom';
import {
  z,
  defineTool,
  pii,
  BLOB_HANDLE_REGEX,
  createInMemoryBlobUploadPort,
  type InferToolMap,
} from '@j-tech-sa/taac';

// Ensure solid-js & solid-js/web resolve to browser/DOM client builds in RAM DOM
const loaderCode = `
export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'solid-js') {
    const orig = await nextResolve(specifier, context);
    return { url: orig.url.replace('/dist/server.js', '/dist/solid.js'), format: 'module', shortCircuit: true };
  }
  if (specifier === 'solid-js/web') {
    const orig = await nextResolve(specifier, context);
    return { url: orig.url.replace('/dist/server.js', '/dist/web.js'), format: 'module', shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
`;
register('data:text/javascript;base64,' + Buffer.from(loaderCode).toString('base64'), import.meta.url);

const win = new GlobalWindow({ url: 'http://localhost:3000' });
let protoObj: unknown = win;
while (protoObj && protoObj !== Object.prototype) {
  for (const prop of Object.getOwnPropertyNames(protoObj)) {
    if (!(prop in globalThis)) {
      try {
        const desc = Object.getOwnPropertyDescriptor(protoObj, prop);
        if (desc) Object.defineProperty(globalThis, prop, desc);
      } catch {
        // Ignore read-only globals
      }
    }
  }
  protoObj = Object.getPrototypeOf(protoObj);
}
(globalThis as Record<string, unknown>).window = win;
(globalThis as Record<string, unknown>).document = win.document;
(globalThis as Record<string, unknown>).Element = win.Element;
(globalThis as Record<string, unknown>).HTMLInputElement = win.HTMLInputElement;
(globalThis as Record<string, unknown>).HTMLSelectElement = win.HTMLSelectElement;
(globalThis as Record<string, unknown>).HTMLTextAreaElement = win.HTMLTextAreaElement;
(globalThis as Record<string, unknown>).SVGElement = win.SVGElement;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const ReactMod = await import('react');
const React = ReactMod.default;
const { act } = ReactMod;
const { createRoot } = await import('react-dom/client');
const { render: solidRender, insert: solidInsert } = await import('solid-js/web');
const {
  toUiFormDescriptor,
  createToolFormController,
  createTypedToolFormController,
  uploadFieldBlob,
  PRESET_THEMES,
  DEFAULT_TAAC_CSS_VARS,
  JTECH_CSS_VARS,
  toTaacThemeCssVars,
} = await import('../dist/index.js');
const {
  ToolActionForm: ReactToolActionForm,
  DryRunDiffCard: ReactDryRunDiffCard,
  ExecutionReceiptBar: ReactExecutionReceiptBar,
  ToolOutputView: ReactToolOutputView,
  ToolActionFlow: ReactToolActionFlow,
} = await import('../dist/react/index.js');
const {
  ToolActionForm: SolidToolActionForm,
  DryRunDiffCard: SolidDryRunDiffCard,
  ExecutionReceiptBar: SolidExecutionReceiptBar,
  ToolOutputView: SolidToolOutputView,
  ToolActionFlow: SolidToolActionFlow,
} = await import('../dist/solid/index.js');
import type { ToolRuntimeClient, UiOutputDescriptor } from '../dist/types.js';

const BANNED_JARGON = ['AST', 'DAG', 'Tarjan', 'DDL', 'Myers diff', 'QVAC', 'SIMD'];

function setInputValue(el: HTMLInputElement | HTMLSelectElement, val: string): void {
  let proto: object | null = Object.getPrototypeOf(el);
  let setter: ((v: string) => void) | undefined;
  while (proto) {
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc?.set) {
      setter = desc.set;
      break;
    }
    proto = Object.getPrototypeOf(proto);
  }
  if (setter) {
    setter.call(el, val);
  } else {
    el.value = val;
  }
  el.dispatchEvent(new win.Event('input', { bubbles: true }) as unknown as Event);
  el.dispatchEvent(new win.Event('change', { bubbles: true }) as unknown as Event);
}

describe('@j-tech-sa/taac-ui v0.3.0 Structured Forms, Lookup, BlobUpload, OutputView & Slots', () => {
  let container: HTMLDivElement;
  let reactRoot: Root | null = null;
  let solidDispose: (() => void) | null = null;

  beforeEach(() => {
    container = win.document.createElement('div') as unknown as HTMLDivElement;
    win.document.body.appendChild(container as unknown as never);
  });

  afterEach(async () => {
    if (reactRoot) {
      await act(async () => {
        reactRoot?.unmount();
      });
      reactRoot = null;
    }
    if (solidDispose) {
      solidDispose();
      solidDispose = null;
    }
    if (container.parentNode) {
      container.parentNode.removeChild(container);
    }
  });

  const richInvoiceTool = defineTool({
    id: 'invoice.createStructured',
    version: '1.0.0',
    summary: 'Create structured tax invoice',
    summaryAr: 'إنشاء فاتورة ضريبية مفصلة',
    mutates: false,
    input: z.object({
      customerId: z.string().min(1).meta({
        label: 'Customer',
        labelAr: 'العميل',
        lookupToolId: 'customer.lookupList',
        lookupValueKey: 'id',
        lookupLabelKey: 'name',
        lookupLabelArKey: 'nameAr',
      }),
      billingAddress: z.object({
        city: z.string().min(2),
        postalCode: z.string().min(5),
      }),
      lineItems: z
        .array(
          z.object({
            description: z.string().min(1),
            qty: z.number().int().min(1),
            unitHalalas: z.number().int().min(100),
          })
        )
        .min(1),
      attachment: z
        .string()
        .regex(BLOB_HANDLE_REGEX)
        .meta({
          fieldType: 'blob',
          label: 'Supporting Document',
          accept: 'application/pdf',
          maxBytes: 64,
        })
        .optional(),
    }),
    output: z.object({
      invoiceNumber: z.string(),
      itemCount: z.number(),
    }),
    execute: async (input) => ({
      data: {
        invoiceNumber: 'INV-2026-900',
        itemCount: input.lineItems.length,
      },
    }),
    goldenTests: [
      {
        name: 'boot-structured',
        mockPorts: () => ({}),
        input: {
          customerId: 'cust-1',
          billingAddress: { city: 'Riyadh', postalCode: '12211' },
          lineItems: [{ description: 'Audit', qty: 1, unitHalalas: 5000 }],
        },
        expectOutput: (o) => o.itemCount === 1,
      },
    ],
  });

  type RichToolsTuple = readonly [typeof richInvoiceTool];
  type RichToolMap = InferToolMap<RichToolsTuple>;

  it('React <ToolActionForm /> handles repeating array rows, nested object groups, lookupToolId async selects (0 fetch), and BlobUploadPort (0 Base64)', async () => {
    const executedCalls: { toolId: string; input: unknown }[] = [];
    const origFetch = globalThis.fetch;
    (globalThis as Record<string, unknown>).fetch = async () => {
      throw new Error('Forbidden direct fetch() call in UI component');
    };

    try {
      const runtimeClient: ToolRuntimeClient = {
        dryRun: async () => {
          throw new Error('Read tool should not call dryRun');
        },
        execute: async (toolId, input) => {
          executedCalls.push({ toolId, input });
          if (toolId === 'customer.lookupList') {
            return {
              toolId,
              executionId: 'ex-lookup',
              timestamp: new Date().toISOString(),
              inputHash: 'h1',
              outputHash: 'h2',
              idempotencyReplayed: false,
              data: {
                customers: [
                  { id: 'cust-riyadh', name: 'Al-Yamamah Co', nameAr: 'شركة اليمامة' },
                  { id: 'cust-jeddah', name: 'Red Sea Logistics', nameAr: 'البحر الأحمر' },
                ],
              },
            };
          }
          return {
            toolId,
            executionId: 'ex-create',
            timestamp: new Date().toISOString(),
            inputHash: 'h3',
            outputHash: 'h4',
            idempotencyReplayed: false,
            data: {
              invoiceNumber: 'INV-2026-901',
              itemCount: (input as { lineItems: unknown[] }).lineItems.length,
            },
          };
        },
        undo: async () => ({}),
      };

      const blobPort = createInMemoryBlobUploadPort();
      const controller = createTypedToolFormController<RichToolMap, 'invoice.createStructured'>({
        tool: richInvoiceTool,
        runtime: runtimeClient,
        blobUpload: blobPort,
      });
      const descriptor = toUiFormDescriptor(richInvoiceTool);

      reactRoot = createRoot(container);
      await act(async () => {
        reactRoot!.render(
          React.createElement(ReactToolActionForm, {
            controller: controller as never,
            descriptor,
            blobUpload: blobPort,
          })
        );
      });

      // Allow lookupToolId promise microtask to settle
      await act(async () => {
        await new Promise((r) => setTimeout(r, 15));
      });

      // 1. Verify lookupToolId populated <select> without calling fetch()
      assert.strictEqual(executedCalls[0]?.toolId, 'customer.lookupList');
      const customerSelect = container.querySelector('#field-customerId') as HTMLSelectElement | null;
      assert.strictEqual(customerSelect !== null, true);
      assert.strictEqual(customerSelect!.options.length, 3); // placeholder + 2 customers
      await act(async () => {
        setInputValue(customerSelect!, 'cust-riyadh');
      });

      // 2. Verify nested object group (<fieldset data-testid="object-group-billingAddress">)
      const objGroup = container.querySelector('[data-testid="object-group-billingAddress"]');
      assert.strictEqual(objGroup !== null, true);
      const cityInput = container.querySelector('#field-billingAddress\\.city') as HTMLInputElement | null;
      const postalInput = container.querySelector('#field-billingAddress\\.postalCode') as HTMLInputElement | null;
      assert.strictEqual(cityInput !== null && postalInput !== null, true);
      await act(async () => {
        setInputValue(cityInput!, 'Riyadh');
        setInputValue(postalInput!, '12211');
      });

      // 3. Verify repeating array rows (Add 2 items, edit both, remove 1st item)
      const addBtn = container.querySelector('[data-testid="array-add-lineItems"]') as HTMLButtonElement | null;
      assert.strictEqual(addBtn !== null, true);
      await act(async () => {
        addBtn!.click();
      });
      await act(async () => {
        addBtn!.click();
      });
      assert.strictEqual(container.querySelectorAll('[data-testid^="array-row-lineItems-"]').length, 2);

      const desc0 = container.querySelector('#field-lineItems\\.0\\.description') as HTMLInputElement | null;
      const desc1 = container.querySelector('#field-lineItems\\.1\\.description') as HTMLInputElement | null;
      const qty1 = container.querySelector('#field-lineItems\\.1\\.qty') as HTMLInputElement | null;
      const price1 = container.querySelector('#field-lineItems\\.1\\.unitHalalas') as HTMLInputElement | null;
      assert.strictEqual(desc0 !== null && desc1 !== null && qty1 !== null && price1 !== null, true);

      await act(async () => {
        setInputValue(desc0!, 'Temporary Draft Row');
        setInputValue(desc1!, 'Cloud Migration Advisory');
        setInputValue(qty1!, '2');
        setInputValue(price1!, '25000');
      });

      const remove0 = container.querySelector('[data-testid="array-remove-lineItems-0"]') as HTMLButtonElement | null;
      assert.strictEqual(remove0 !== null, true);
      await act(async () => {
        remove0!.click();
      });
      assert.strictEqual(container.querySelectorAll('[data-testid^="array-row-lineItems-"]').length, 1);

      // 4. Verify BlobUploadPort maxBytes rejection first, then valid upload -> blob:sha256:<64hex> (0 Base64)
      const fileInput = container.querySelector('#field-attachment') as (HTMLInputElement & { __taacMockFile?: unknown }) | null;
      assert.strictEqual(fileInput !== null, true);

      await act(async () => {
        fileInput!.__taacMockFile = {
          name: 'oversized.pdf',
          type: 'application/pdf',
          bytes: new Uint8Array(128).fill(7),
        };
        fileInput!.dispatchEvent(new win.Event('change', { bubbles: true }) as unknown as Event);
        await new Promise((r) => setTimeout(r, 15));
      });
      const errAlert = container.querySelector('[data-testid="blob-error-attachment"]');
      assert.strictEqual(errAlert !== null, true);
      assert.strictEqual(errAlert!.textContent?.includes('exceeds maximum size'), true);

      const validPdfBytes = new TextEncoder().encode('%PDF-1.7-zatca');
      await act(async () => {
        fileInput!.__taacMockFile = {
          name: 'zatca-proof.pdf',
          type: 'application/pdf',
          bytes: validPdfBytes,
        };
        fileInput!.dispatchEvent(new win.Event('change', { bubbles: true }) as unknown as Event);
        await new Promise((r) => setTimeout(r, 15));
      });
      const handleNode = container.querySelector('[data-testid="blob-handle-attachment"]');
      assert.strictEqual(handleNode !== null, true);
      const uploadedHandle = handleNode!.textContent ?? '';
      assert.match(uploadedHandle, /^blob:sha256:[0-9a-f]{64}$/);
      assert.strictEqual(uploadedHandle.includes('base64'), false);

      // Pointer-first / single-focus / plain-language DOM checks
      assert.strictEqual(container.querySelectorAll('kbd').length, 0);
      assert.strictEqual(container.querySelectorAll('button[type="submit"]').length, 1);
      const visibleText = container.textContent ?? '';
      for (const word of BANNED_JARGON) {
        assert.strictEqual(visibleText.includes(word), false, `Forbidden jargon found: ${word}`);
      }

      // 5. Submit form and verify exact structured payload
      const submitBtn = container.querySelector('[data-testid="form-submit-btn"]') as HTMLButtonElement | null;
      assert.strictEqual(submitBtn !== null, true);
      await act(async () => {
        submitBtn!.click();
        await new Promise((r) => setTimeout(r, 15));
      });

      const createCall = executedCalls.find((c) => c.toolId === 'invoice.createStructured');
      assert.strictEqual(
        createCall !== undefined,
        true,
        `State=${JSON.stringify({
          status: controller.state.status,
          values: controller.state.values,
          errors: controller.state.errors,
          errorMessage: controller.state.errorMessage,
        })}`
      );
      assert.deepStrictEqual(createCall!.input, {
        customerId: 'cust-riyadh',
        billingAddress: { city: 'Riyadh', postalCode: '12211' },
        lineItems: [{ description: 'Cloud Migration Advisory', qty: 2, unitHalalas: 25000 }],
        attachment: uploadedHandle,
      });
    } finally {
      (globalThis as Record<string, unknown>).fetch = origFetch;
    }
  });

  it('SolidJS <ToolActionForm /> maintains 1:1 parity for repeating arrays, nested objects, lookupToolId, and BlobUploadPort', async () => {
    const executedCalls: { toolId: string; input: unknown }[] = [];
    const runtimeClient: ToolRuntimeClient = {
      dryRun: async () => {
        throw new Error('Read tool should not call dryRun');
      },
      execute: async (toolId, input) => {
        executedCalls.push({ toolId, input });
        if (toolId === 'customer.lookupList') {
          return {
            toolId,
            executionId: 'ex-lookup-solid',
            timestamp: new Date().toISOString(),
            inputHash: 's1',
            outputHash: 's2',
            idempotencyReplayed: false,
            data: [{ id: 'cust-dammam', name: 'Eastern Petrochem', nameAr: 'الشرقية للبتروكيماويات' }],
          };
        }
        return {
          toolId,
          executionId: 'ex-create-solid',
          timestamp: new Date().toISOString(),
          inputHash: 's3',
          outputHash: 's4',
          idempotencyReplayed: false,
          data: { invoiceNumber: 'INV-SOLID-1', itemCount: 1 },
        };
      },
      undo: async () => ({}),
    };

    const blobPort = createInMemoryBlobUploadPort();
    const controller = createToolFormController({
      tool: richInvoiceTool,
      runtime: runtimeClient,
      blobUpload: blobPort,
    });
    const descriptor = toUiFormDescriptor(richInvoiceTool);

    solidDispose = solidRender(
      () =>
        SolidToolActionForm({
          controller: controller as never,
          descriptor,
          locale: 'ar',
          blobUpload: blobPort,
        }),
      container
    );

    await new Promise((r) => setTimeout(r, 20));

    // Verify RTL direction and Arabic lookup label
    const formEl = container.querySelector('form');
    assert.strictEqual(formEl?.getAttribute('dir'), 'rtl');
    const selectEl = container.querySelector('#field-customerId') as HTMLSelectElement | null;
    assert.strictEqual(selectEl !== null, true);
    assert.strictEqual(selectEl!.options.length, 2);
    assert.strictEqual(selectEl!.options[1]?.textContent, 'الشرقية للبتروكيماويات');
    setInputValue(selectEl!, 'cust-dammam');

    const cityInput = container.querySelector('#field-billingAddress\\.city') as HTMLInputElement | null;
    const postalInput = container.querySelector('#field-billingAddress\\.postalCode') as HTMLInputElement | null;
    setInputValue(cityInput!, 'Dammam');
    setInputValue(postalInput!, '31411');

    const addBtn = container.querySelector('[data-testid="array-add-lineItems"]') as HTMLButtonElement | null;
    addBtn!.click();
    await new Promise((r) => setTimeout(r, 5));

    const desc0 = container.querySelector('#field-lineItems\\.0\\.description') as HTMLInputElement | null;
    const qty0 = container.querySelector('#field-lineItems\\.0\\.qty') as HTMLInputElement | null;
    const price0 = container.querySelector('#field-lineItems\\.0\\.unitHalalas') as HTMLInputElement | null;
    setInputValue(desc0!, 'Security Assessment');
    setInputValue(qty0!, '1');
    setInputValue(price0!, '15000');

    const fileInput = container.querySelector('#field-attachment') as (HTMLInputElement & { __taacMockFile?: unknown }) | null;
    fileInput!.__taacMockFile = {
      name: 'contract.pdf',
      type: 'application/pdf',
      bytes: new Uint8Array([1, 2, 3, 4, 5]),
    };
    fileInput!.dispatchEvent(new win.Event('change', { bubbles: true }) as unknown as Event);
    await new Promise((r) => setTimeout(r, 20));

    const handleText = container.querySelector('[data-testid="blob-handle-attachment"]')?.textContent ?? '';
    assert.match(handleText, /^blob:sha256:[0-9a-f]{64}$/);

    // Constitutional checks on SolidJS surface
    assert.strictEqual(container.querySelectorAll('kbd').length, 0);
    assert.strictEqual(container.querySelectorAll('button[type="submit"]').length, 1);

    const submitBtn = container.querySelector('[data-testid="form-submit-btn"]') as HTMLButtonElement | null;
    submitBtn!.click();
    await new Promise((r) => setTimeout(r, 20));

    const createCall = executedCalls.find((c) => c.toolId === 'invoice.createStructured');
    assert.strictEqual(createCall !== undefined, true);
    assert.deepStrictEqual(createCall!.input, {
      customerId: 'cust-dammam',
      billingAddress: { city: 'Dammam', postalCode: '31411' },
      lineItems: [{ description: 'Security Assessment', qty: 1, unitHalalas: 15000 }],
      attachment: handleText,
    });
  });

  it('renders <ToolOutputView /> across table, kv, cards, PDPL masking, and empty state in both React and SolidJS', async () => {
    const tableDesc: UiOutputDescriptor = {
      kind: 'table',
      title: 'Issued Invoices',
      titleAr: 'الفواتير المصدرة',
      itemsPath: 'rows',
      columns: [
        { key: 'id', label: 'Invoice', labelAr: 'الفاتورة', mono: true },
        { key: 'nationalId', label: 'Buyer ID', labelAr: 'هوية المشتري', isPii: true, piiCategory: 'national_id' },
      ],
    };

    const sampleData = {
      rows: [{ id: 'INV-101', nationalId: '1088776655' }],
    };

    // 1. React table + PDPL masking
    reactRoot = createRoot(container);
    await act(async () => {
      reactRoot!.render(
        React.createElement(ReactToolOutputView, {
          descriptor: tableDesc,
          data: sampleData,
        })
      );
    });
    assert.strictEqual(container.querySelector('[data-testid="output-table"]') !== null, true);
    const maskedCell = container.querySelector('[data-testid="output-cell-0-nationalId"]')?.textContent ?? '';
    assert.strictEqual(maskedCell.includes('1088776655'), false);
    assert.strictEqual(maskedCell.includes('*'), true);

    // 2. React kv mode + empty state
    const kvDesc: UiOutputDescriptor = {
      kind: 'kv',
      columns: [
        { key: 'status', label: 'Status' },
        { key: 'totalSar', label: 'Total (SAR)', mono: true },
      ],
    };
    await act(async () => {
      reactRoot!.render(
        React.createElement(ReactToolOutputView, {
          descriptor: kvDesc,
          data: { status: 'ISSUED', totalSar: '575.00' },
        })
      );
    });
    assert.strictEqual(container.querySelector('[data-testid="output-kv-status"]')?.textContent, 'ISSUED');
    assert.strictEqual(container.querySelector('[data-testid="output-kv-totalSar"]')?.textContent, '575.00');

    await act(async () => {
      reactRoot!.render(
        React.createElement(ReactToolOutputView, {
          descriptor: { kind: 'table', itemsPath: 'rows', emptyMessage: 'Zero matching invoices' },
          data: { rows: [] },
        })
      );
    });
    assert.strictEqual(
      container.querySelector('[data-testid="output-empty-state"]')?.textContent,
      'Zero matching invoices'
    );
    await act(async () => {
      reactRoot!.unmount();
    });
    reactRoot = null;

    // 3. SolidJS cards mode in Arabic RTL
    const cardsDesc: UiOutputDescriptor = {
      kind: 'cards',
      titleAr: 'بطاقات العملاء',
      columns: [{ key: 'name', label: 'Name', labelAr: 'الاسم' }],
    };
    solidDispose = solidRender(
      () =>
        SolidToolOutputView({
          descriptor: cardsDesc,
          data: [{ name: 'شركة المدار' }, { name: 'شركة النخبة' }],
          locale: 'ar',
        }),
      container
    );
    assert.strictEqual(container.querySelector('[data-testid="tool-output-view"]')?.getAttribute('dir'), 'rtl');
    assert.strictEqual(container.querySelectorAll('[data-testid^="output-card-"]').length, 2);
  });

  it('invokes zero-coupling components={{ Input, Select, Checkbox, Button, Badge, Card }} slot overrides in React and SolidJS', async () => {
    const slotTool = defineTool({
      id: 'org.updateSeat',
      version: '1.0.0',
      summary: 'Update seat tier',
      mutates: false,
      input: z.object({
        seatName: z.string().min(1),
        tier: z.enum(['team', 'user']),
        active: z.boolean().default(true),
        nationalId: pii(z.string(), { category: 'national_id' }),
      }),
      output: z.object({ updated: z.boolean() }),
      execute: async () => ({ data: { updated: true } }),
      goldenTests: [
        {
          name: 'boot-seat',
          mockPorts: () => ({}),
          input: { seatName: 'A', tier: 'team', active: true, nationalId: '1011112222' },
          expectOutput: (o) => o.updated === true,
        },
      ],
    });

    const runtimeClient: ToolRuntimeClient = {
      dryRun: async () => {
        throw new Error('Not mutating');
      },
      execute: async (toolId) => ({
        toolId,
        executionId: 'ex-slot',
        timestamp: new Date().toISOString(),
        inputHash: '1',
        outputHash: '2',
        idempotencyReplayed: false,
        data: { updated: true },
      }),
      undo: async () => ({}),
    };

    const controller = createToolFormController({ tool: slotTool, runtime: runtimeClient });
    const descriptor = toUiFormDescriptor(slotTool);

    const invokedReactSlots = new Set<string>();
    reactRoot = createRoot(container);
    await act(async () => {
      reactRoot!.render(
        React.createElement(ReactToolActionForm, {
          controller,
          descriptor,
          components: {
            Card: (p) => {
              invokedReactSlots.add('Card');
              return React.createElement('section', { 'data-jd-slot': 'card', 'data-testid': p.testId }, p.children);
            },
            Input: (p) => {
              invokedReactSlots.add('Input');
              return React.createElement('input', {
                id: p.id,
                'data-jd-slot': 'input',
                value: p.value,
                onChange: (e: React.ChangeEvent<HTMLInputElement>) => p.onChange(e.target.value),
              });
            },
            Select: (p) => {
              invokedReactSlots.add('Select');
              return React.createElement(
                'select',
                {
                  id: p.id,
                  'data-jd-slot': 'select',
                  value: p.value,
                  onChange: (e: React.ChangeEvent<HTMLSelectElement>) => p.onChange(e.target.value),
                },
                p.options.map((o) => React.createElement('option', { key: o.value, value: o.value }, o.label))
              );
            },
            Checkbox: (p) => {
              invokedReactSlots.add('Checkbox');
              return React.createElement('input', {
                id: p.id,
                type: 'checkbox',
                'data-jd-slot': 'checkbox',
                checked: p.checked,
                onChange: (e: React.ChangeEvent<HTMLInputElement>) => p.onChange(e.target.checked),
              });
            },
            Badge: (p) => {
              invokedReactSlots.add('Badge');
              return React.createElement('span', { 'data-jd-slot': 'badge', 'data-testid': p.testId }, p.label);
            },
            Button: (p) => {
              invokedReactSlots.add('Button');
              return React.createElement(
                'button',
                { type: p.type, 'data-jd-slot': 'button', 'data-testid': p.testId, onClick: p.onClick },
                p.label
              );
            },
          },
        })
      );
    });

    assert.deepStrictEqual(
      [...invokedReactSlots].sort(),
      ['Badge', 'Button', 'Card', 'Checkbox', 'Input', 'Select']
    );
    assert.strictEqual(container.querySelector('[data-jd-slot="card"]') !== null, true);
    assert.strictEqual(container.querySelector('[data-jd-slot="select"]') !== null, true);
    assert.strictEqual(container.querySelector('[data-jd-slot="checkbox"]') !== null, true);
    assert.strictEqual(container.querySelector('[data-jd-slot="badge"]') !== null, true);
    assert.strictEqual(container.querySelector('[data-jd-slot="button"]') !== null, true);

    await act(async () => {
      reactRoot!.unmount();
    });
    reactRoot = null;

    // Also verify SolidJS slot invocation parity
    const invokedSolidSlots = new Set<string>();
    solidDispose = solidRender(
      () =>
        SolidToolActionForm({
          controller,
          descriptor,
          components: {
            Card: (p) => {
              invokedSolidSlots.add('Card');
              const el = win.document.createElement('section') as unknown as HTMLElement;
              el.setAttribute('data-jd-solid-slot', 'card');
              solidInsert(el, p.children);
              return el;
            },
            Input: (p) => {
              invokedSolidSlots.add('Input');
              const el = win.document.createElement('input') as unknown as HTMLInputElement;
              el.id = p.id;
              el.value = p.value;
              return el;
            },
            Select: (p) => {
              invokedSolidSlots.add('Select');
              const el = win.document.createElement('select') as unknown as HTMLSelectElement;
              el.id = p.id;
              return el;
            },
            Checkbox: (p) => {
              invokedSolidSlots.add('Checkbox');
              const el = win.document.createElement('input') as unknown as HTMLInputElement;
              el.type = 'checkbox';
              el.checked = p.checked;
              return el;
            },
            Badge: (p) => {
              invokedSolidSlots.add('Badge');
              const el = win.document.createElement('span') as unknown as HTMLElement;
              el.textContent = p.label;
              return el;
            },
            Button: (p) => {
              invokedSolidSlots.add('Button');
              const el = win.document.createElement('button') as unknown as HTMLButtonElement;
              el.type = p.type;
              el.textContent = p.label;
              return el;
            },
          },
        }),
      container
    );

    assert.deepStrictEqual(
      [...invokedSolidSlots].sort(),
      ['Badge', 'Button', 'Card', 'Checkbox', 'Input', 'Select']
    );
    assert.strictEqual(container.querySelector('[data-jd-solid-slot="card"]') !== null, true);
  });

  it('renders 3-level nested array-of-objects-of-arrays-of-objects in Arabic RTL with custom host component slots, nested PDPL badges, and nested validation errors across React & SolidJS', async () => {
    const deepRtlTool = defineTool({
      id: 'boq.createBillOfQuantities',
      version: '1.0.0',
      summary: 'Create multi-section bill of quantities',
      summaryAr: 'إنشاء جدول كميات متعدد الأقسام',
      mutates: false,
      input: z.object({
        sections: z
          .array(
            z.object({
              sectionTitle: z.string().min(2).meta({ label: 'Section', labelAr: 'اسم القسم' }),
              items: z
                .array(
                  z.object({
                    catalogCode: z.string().min(1).meta({
                      label: 'Item Code',
                      labelAr: 'رمز البند',
                      lookupToolId: 'catalog.listCodes',
                      lookupValueKey: 'code',
                      lookupLabelKey: 'title',
                      lookupLabelArKey: 'titleAr',
                    }),
                    contactPhone: pii(
                      z.string().min(10, 'Phone must be >= 10 chars').meta({
                        label: 'Inspector Phone',
                        labelAr: 'جوال المهندس',
                      }),
                      { category: 'phone' }
                    ),
                  })
                )
                .min(1),
            })
          )
          .min(1),
      }),
      output: z.object({ totalItems: z.number() }),
      execute: async (input) => ({
        data: {
          totalItems: input.sections.reduce((acc, s) => acc + s.items.length, 0),
        },
      }),
      goldenTests: [
        {
          name: 'boot',
          mockPorts: () => ({}),
          input: {
            sections: [
              {
                sectionTitle: 'Civil',
                items: [{ catalogCode: 'C-01', contactPhone: '+966501112233' }],
              },
            ],
          },
          expectOutput: (o) => o.totalItems === 1,
        },
      ],
    });

    const runtimeClient: ToolRuntimeClient = {
      dryRun: async () => {
        throw new Error('unexpected dryRun');
      },
      execute: async (toolId, input) => {
        if (toolId === 'catalog.listCodes') {
          return {
            tenantId: 't1',
            callerId: 'u1',
            toolId,
            idempotencyKey: 'k1',
            inputHash: 'h1',
            outputHash: 'h2',
            data: {
              items: [
                { code: 'MEP-10', title: 'HVAC Ducting', titleAr: 'تمديدات التكييف' },
                { code: 'CIV-20', title: 'Structural Concrete', titleAr: 'خرسانة إنشائية' },
              ],
            },
            executedAtUnixMs: 1,
          };
        }
        const typedIn = input as { sections: { items: unknown[] }[] };
        return {
          tenantId: 't1',
          callerId: 'u1',
          toolId,
          idempotencyKey: 'k2',
          inputHash: 'h3',
          outputHash: 'h4',
          data: {
            totalItems: typedIn.sections.reduce((s, sec) => s + sec.items.length, 0),
          },
          executedAtUnixMs: 2,
        };
      },
      undo: async () => ({}),
    };

    // Zero-cast inference check on createToolFormController({ tool, runtime })
    let inferredTotal = 0;
    const reactCtrl = createToolFormController({
      tool: deepRtlTool,
      runtime: runtimeClient,
      onExecute: (receipt) => {
        inferredTotal = receipt.data.totalItems;
      },
    });
    const descriptor = toUiFormDescriptor(deepRtlTool);

    let reactSlotSawHasError = false;
    reactRoot = createRoot(container);
    await act(async () => {
      reactRoot!.render(
        React.createElement(ReactToolActionForm, {
          controller: reactCtrl,
          descriptor,
          locale: 'ar',
          dir: 'rtl',
          components: {
            Input: (p) => {
              if (p.hasError) reactSlotSawHasError = true;
              return React.createElement('input', {
                id: p.id,
                'data-slot-error': p.hasError ? 'true' : 'false',
                value: p.value,
                onChange: (e: React.ChangeEvent<HTMLInputElement>) => p.onChange(e.target.value),
              });
            },
          },
        })
      );
      await new Promise((r) => setTimeout(r, 10));
    });

    assert.strictEqual(
      container.querySelector('[data-testid="tool-action-form"]')?.getAttribute('dir'),
      'rtl'
    );

    // Add outer section row + inner item row (3-level deep!)
    await act(async () => {
      (container.querySelector('[data-testid="array-add-sections"]') as HTMLButtonElement).click();
    });
    await act(async () => {
      (container.querySelector('[data-testid="array-add-sections.0.items"]') as HTMLButtonElement).click();
    });

    // Nested PII sub-field inside 3rd-level array row renders localized PDPL badge
    assert.strictEqual(container.querySelectorAll('[data-testid="pdpl-badge"]').length >= 1, true);
    // Nested 3rd-level lookup select loaded Arabic options without fetch()
    const deepSelectHtml =
      container.querySelector('#field-sections\\.0\\.items\\.0\\.catalogCode')?.innerHTML ?? '';
    assert.strictEqual(deepSelectHtml.includes('تمديدات التكييف'), true);

    // Trigger validation with invalid nested values -> surfaces nested error alert & passes hasError=true to slot!
    await act(async () => {
      const valid = await reactCtrl.validate();
      assert.strictEqual(valid, false);
    });
    assert.strictEqual(reactSlotSawHasError, true);
    assert.strictEqual(
      container.querySelector('[data-testid="error-sections.0.items.0.contactPhone"]') !== null,
      true
    );

    // Populate valid values at all 3 levels and execute
    await act(async () => {
      setInputValue(
        container.querySelector('#field-sections\\.0\\.sectionTitle') as HTMLInputElement,
        'الأعمال الميكانيكية'
      );
      setInputValue(
        container.querySelector('#field-sections\\.0\\.items\\.0\\.catalogCode') as HTMLSelectElement,
        'MEP-10'
      );
      setInputValue(
        container.querySelector('#field-sections\\.0\\.items\\.0\\.contactPhone') as HTMLInputElement,
        '+966551234567'
      );
    });
    await act(async () => {
      (container.querySelector('[data-testid="form-submit-btn"]') as HTMLButtonElement).click();
      await new Promise((r) => setTimeout(r, 10));
    });
    assert.strictEqual(inferredTotal, 1);

    await act(async () => {
      reactRoot!.unmount();
    });
    reactRoot = null;

    // Verify 1:1 SolidJS parity for 3-level nested RTL + slot error propagation
    const solidCtrl = createToolFormController({ tool: deepRtlTool, runtime: runtimeClient });
    let solidSlotSawHasError = false;
    solidDispose = solidRender(
      () =>
        SolidToolActionForm({
          controller: solidCtrl,
          descriptor,
          locale: 'ar',
          dir: 'rtl',
          components: {
            Input: (p) => {
              if (p.hasError) solidSlotSawHasError = true;
              const el = win.document.createElement('input') as unknown as HTMLInputElement;
              el.id = p.id;
              el.value = p.value;
              el.addEventListener('input', () => p.onChange(el.value));
              return el;
            },
          },
        }),
      container
    );
    await new Promise((r) => setTimeout(r, 10));

    (container.querySelector('[data-testid="array-add-sections"]') as HTMLButtonElement).click();
    (container.querySelector('[data-testid="array-add-sections.0.items"]') as HTMLButtonElement).click();

    const solidValid = await solidCtrl.validate();
    assert.strictEqual(solidValid, false);
    assert.strictEqual(solidSlotSawHasError, true);
    assert.strictEqual(
      container.querySelector('[data-testid="error-sections.0.items.0.contactPhone"]') !== null,
      true,
      `Solid state=${JSON.stringify(solidCtrl.state)} alerts=${Array.from(container.querySelectorAll('[role="alert"]')).map((el) => el.getAttribute('data-testid')).join(',')}`
    );
  });

  it('Batch 3 (P1-UI-03..05 & P2-06): verifies WCAG 2.1 AA theme contrast, uploadFieldBlob accept filter, opEpoch/inFlightDryRun dedup, .default() seeding, SolidJS slot focus preservation, and DryRunDiffCard/ExecutionReceiptBar slots + raw diff PII masking', async () => {
    // 1. P1-UI-03: WCAG 2.1 AA contrast across JTECH_LIGHT_THEME & CSS bridge :focus-visible / RTL pre/code
    const hexLuminance = (hex: string): number => {
      const n = parseInt(hex.replace('#', ''), 16);
      const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const contrastRatio = (fg: string, bg: string): number => {
      const l1 = hexLuminance(fg);
      const l2 = hexLuminance(bg);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const jtechLight = PRESET_THEMES['jtech-light'];
    assert.ok(contrastRatio(jtechLight.colors.slateBorder, jtechLight.colors.neutralVoidDark) >= 4.5);
    assert.ok(contrastRatio(jtechLight.colors.slateTextMuted, jtechLight.colors.slateSurface) >= 4.5);
    assert.ok(contrastRatio('#FFFFFF', jtechLight.colors.signalCyan) >= 4.5);
    assert.ok(contrastRatio(jtechLight.colors.statusError, jtechLight.colors.neutralVoidDark) >= 4.5);
    assert.ok(
      contrastRatio(
        jtechLight.riskBadges.critical.color,
        jtechLight.riskBadges.critical.background
      ) >= 4.5
    );
    assert.ok(DEFAULT_TAAC_CSS_VARS.includes(':focus-visible'));
    assert.ok(DEFAULT_TAAC_CSS_VARS.includes('[dir="rtl"] pre'));
    assert.ok(toTaacThemeCssVars(jtechLight).includes(':focus-visible'));
    assert.ok(JTECH_CSS_VARS.includes('--jt-border: #EAEAEA;'));

    // 2. P1-UI-05: uploadFieldBlob enforces field.accept (MIME, wildcard, and extension)
    const blobPort = createInMemoryBlobUploadPort();
    const pdfField = {
      name: 'attachment',
      label: 'Attachment',
      type: 'blob' as const,
      required: true,
      accept: 'application/pdf,image/*,.csv',
    };
    await assert.rejects(
      () =>
        uploadFieldBlob(
          blobPort,
          { name: 'malware.exe', type: 'application/x-msdownload', bytes: new Uint8Array([1, 2, 3]) },
          pdfField
        ),
      /not accepted/
    );
    const okPdfHandle = await uploadFieldBlob(
      blobPort,
      { name: 'invoice.pdf', type: 'application/pdf', bytes: new Uint8Array([4, 5, 6]) },
      pdfField
    );
    assert.match(okPdfHandle, BLOB_HANDLE_REGEX);
    const okCsvHandle = await uploadFieldBlob(
      blobPort,
      { name: 'report.csv', type: 'text/plain', bytes: new Uint8Array([7, 8, 9]) },
      pdfField
    );
    assert.match(okCsvHandle, BLOB_HANDLE_REGEX);

    // 3. P1-UI-04, P1-UI-05 & P2-06: .default() seeding, inFlightDryRun dedup & opEpoch cancellation
    const defaultedTool = defineTool({
      id: 'invoice.batchConfig',
      version: '1.0.0',
      summary: 'Configure batch invoicing',
      mutates: true,
      input: z.object({
        sellerName: z.string().min(2).default('J-Tech Default Seller'),
        currency: z.string().default('SAR'),
        nationalId: pii(z.string().default('1098765432'), { category: 'national_id' }),
      }),
      output: z.object({ ok: z.boolean() }),
      dryRun: async (inp) => ({
        canExecute: true,
        preconditionStateHash: 'hash-def',
        summary: `Configure ${inp.sellerName} for ID 1098765432 and IBAN SA0380000000608010167519`,
        diff: {
          before: { nationalId: '1011223344', iban: 'SA0380000000608010167519' },
          after: { nationalId: inp.nationalId, sellerName: inp.sellerName },
        },
      }),
      execute: async () => ({ data: { ok: true } }),
      goldenTests: [
        {
          name: 'default-boot',
          mockPorts: () => ({}),
          input: {},
          expectOutput: (o) => o.ok === true,
        },
      ],
    });

    let dryRunCalls = 0;
    const delayedClient: ToolRuntimeClient = {
      dryRun: async (_id, inp) => {
        dryRunCalls += 1;
        await new Promise((r) => setTimeout(r, 25));
        return {
          canExecute: true,
          preconditionStateHash: 'hash-1',
          dryRunApprovalToken: 'tok-1',
          summary: 'Preview for 1098765432 and SA0380000000608010167519',
          diff: {
            before: { nationalId: '1011223344', note: 'Call +966501234567' },
            after: inp,
          },
        };
      },
      execute: async () => ({
        tenantId: 't1',
        callerId: 'u1',
        toolId: 'invoice.batchConfig',
        idempotencyKey: 'k1',
        inputHash: 'ih1',
        outputHash: 'oh1',
        data: { ok: true },
        undoToken: 'undo-tok-1',
        executedAtUnixMs: 1700000000000,
      }),
      undo: async () => ({ reverted: true }),
    };

    const defCtrl = createToolFormController({ tool: defaultedTool, runtime: delayedClient });
    // .default() values seeded into initial state!
    assert.strictEqual(defCtrl.state.values.sellerName, 'J-Tech Default Seller');
    assert.strictEqual(defCtrl.state.values.currency, 'SAR');

    // Concurrent dryRun() calls deduplicate to 1 network request
    const [d1, d2] = await Promise.all([defCtrl.dryRun(), defCtrl.dryRun()]);
    assert.strictEqual(dryRunCalls, 1);
    assert.strictEqual(d1?.preconditionStateHash, 'hash-1');
    assert.strictEqual(d2?.preconditionStateHash, 'hash-1');

    // opEpoch cancellation: calling reset() while dryRun() is in flight discards stale result
    const pendingDry = defCtrl.dryRun();
    defCtrl.reset();
    const cancelledRes = await pendingDry;
    assert.strictEqual(cancelledRes, null);
    assert.strictEqual(defCtrl.state.status, 'idle');

    // 4. P1-UI-05: SolidJS slot focus preservation across keystrokes
    let slotMountCount = 0;
    const focusDesc = toUiFormDescriptor(defaultedTool);
    solidDispose = solidRender(
      () =>
        SolidToolActionForm({
          controller: defCtrl,
          descriptor: focusDesc,
          components: {
            Input: (p) => {
              slotMountCount += 1;
              const el = win.document.createElement('input') as unknown as HTMLInputElement;
              el.id = p.id;
              el.value = p.value;
              el.addEventListener('input', () => p.onChange(el.value));
              return el;
            },
          },
        }),
      container
    );
    const sellerInputBefore = container.querySelector('#field-sellerName') as HTMLInputElement;
    assert.ok(sellerInputBefore);
    const initialMounts = slotMountCount;
    sellerInputBefore.focus();
    setInputValue(sellerInputBefore, 'J-Tech Updated');
    const sellerInputAfter = container.querySelector('#field-sellerName') as HTMLInputElement;
    assert.strictEqual(sellerInputBefore === sellerInputAfter, true, 'Input DOM node must be preserved on keystroke');
    assert.strictEqual(slotMountCount, initialMounts, 'Slot factory must not re-mount on normal keystroke');
    solidDispose();
    solidDispose = null;
    container.innerHTML = '';

    // 5. P1-UI-05 & P2-06: DryRunDiffCard & ExecutionReceiptBar raw <pre> PII masking, component slots, & locale timestamp
    await defCtrl.dryRun();
    const diffSlotsCalled = new Set<string>();
    reactRoot = createRoot(container);
    await act(async () => {
      reactRoot!.render(
        React.createElement(ReactDryRunDiffCard, {
          controller: defCtrl,
          descriptor: focusDesc,
          locale: 'ar',
          components: {
            Badge: (p) => {
              diffSlotsCalled.add('Badge');
              return React.createElement('span', { 'data-slot': 'badge' }, p.label);
            },
            Button: (p) => {
              diffSlotsCalled.add('Button');
              return React.createElement('button', { type: p.type, onClick: p.onClick }, p.label);
            },
            Card: (p) => {
              diffSlotsCalled.add('Card');
              return React.createElement('section', { 'data-slot': 'card' }, p.children);
            },
          },
        })
      );
    });
    assert.deepStrictEqual([...diffSlotsCalled].sort(), ['Badge', 'Button', 'Card']);
    const diffCardText = container.textContent ?? '';
    assert.strictEqual(diffCardText.includes('1098765432'), false, 'Raw National ID must be masked in diff card');
    assert.strictEqual(diffCardText.includes('1011223344'), false, 'Raw before National ID must be masked in <pre>');
    assert.strictEqual(diffCardText.includes('SA0380000000608010167519'), false, 'Raw IBAN must be masked in <pre>');
    assert.strictEqual(diffCardText.includes('+966501234567'), false, 'Raw phone must be masked in <pre>');

    await act(async () => {
      await defCtrl.execute();
    });
    const receiptSlotsCalled = new Set<string>();
    await act(async () => {
      reactRoot!.render(
        React.createElement(ReactExecutionReceiptBar, {
          controller: defCtrl,
          descriptor: focusDesc,
          locale: 'ar',
          components: {
            Badge: (p) => {
              receiptSlotsCalled.add('Badge');
              return React.createElement('span', { 'data-slot': 'badge' }, p.label);
            },
            Button: (p) => {
              receiptSlotsCalled.add('Button');
              return React.createElement('button', { type: p.type, onClick: p.onClick }, p.label);
            },
            Card: (p) => {
              receiptSlotsCalled.add('Card');
              return React.createElement('section', { 'data-slot': 'card' }, p.children);
            },
          },
        })
      );
    });
    assert.deepStrictEqual([...receiptSlotsCalled].sort(), ['Badge', 'Button', 'Card']);
    assert.ok(container.querySelector('[data-testid="receipt-executed-at"]'));
  });
});
