# G9 Goal 3 Transcript — `j-agent-12b` · `treatment` · `fs01-zatca-credit-note-portal`

- **Run ID:** `g9-j-agent-12b-treatment-fs-01-1795066485829`
- **Timestamp:** `2026-11-19T05:34:45.829Z`
- **Scenario:** FS-01 — Saudi ZATCA Phase-2 Tax Billing & Credit Note Portal
- **Model:** `j-star-12b (google/gemma-4-12b-it)`
- **Status:** **`FAIL`**
- **GPU Device:** `Vulkan1` (Offloaded Layers: `48/49`)
- **WAN Egress:** `0 B`
- **Vendor Compute COGS:** `$0.00`
- **GGUF SHA-256:** `8ee0e717b6a1a615134e9c0d23a09bbf4699179fa4777857fb7b87f348abbd0d`

## Prompt & Telemetry Summary

- **Prompt Tokens:** `33721`
- **Upfront Guide Tokens:** `1273`
- **Output Tokens:** `4642`
- **Non-Blank LoC:** `309`
- **Compile Pass@1:** `false`
- **Runtime Pass@1:** `false`
- **Repaired Pass:** `false` (Repair Turns Used: `1`)
- **DOM Score:** `0/12 (0%)`
- **Operational Score:** `0/11 (0%)`
- **Rubric Score:** `0%`
- **Total Wall Time:** `466384.7 ms`

### Per-Turn Generation Telemetry

| Turn | Model | Prompt Tok | Output Tok | Thoughts Tok | Finish | `cache_n` | `prompt_n` | Tok/s | Wall (ms) | WAN (B) |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 1 | `j-star-12b (google/gemma-4-12b-it)` | 14281 | 4648 | 0 | stop | 0 | 14281 | 21.72 | 238371.6 | 0 |
| 2 | `j-star-12b (google/gemma-4-12b-it)` | 19440 | 4642 | 0 | stop | 14276 | 5164 | 21.52 | 228013.1 | 0 |

## Objective Audit Logs

### DOM & Geometry Audit
````json
{
  "dirLangOk": false,
  "contrastAA": false,
  "contrastAAAHighContrast": false,
  "singleFocusOk": false,
  "cardNestingOk": false,
  "zeroKeyboardClutterOk": false,
  "zeroRuleWOk": false,
  "zeroCdnOk": false,
  "rtlMirroredIconsOk": false,
  "chromiumOverflow375Ok": false,
  "chromiumOverflow768Ok": false,
  "chromiumOverflow1280Ok": false,
  "inspectPreviewMs": null,
  "wireframeTokens": null
}
````

### Operational, Security & PDPL Audit
````json
{
  "dryRunPreviewOk": false,
  "undoRollbackOk": false,
  "compositeLifoOk": false,
  "doubleUndoBlocked409": false,
  "toctouBlocked409": false,
  "rbacAuditorBlocked403": false,
  "stepUpMfaOk": false,
  "rawPiiLeakBytes": 0,
  "piiRefRoundtripOk": false,
  "blobHandleOk": false,
  "zoneATokens": 0,
  "zoneAInvariant": false,
  "filteredCatalogTokens": 0,
  "udsMode0660Ok": false,
  "solidParityOk": false,
  "ssrRenderOk": false,
  "abortSignalOk": false,
  "streamingProgressOk": false,
  "goldenTestsBootOk": false,
  "headerSpoofBlocked403": false,
  "dryRunFeedbackScrubbedOk": false,
  "bilingualCanvasOk": false,
  "auditDetails": [
    "src/__eval_2006549_mwn4ilcs_26.tsx(21,3): error TS2305: Module '\"./sdk.js\"' has no exported member 'DesignModeProvider'.\nCode context:\n  20 |   createTaacDesignSlots,\n> 21 |   DesignModeProvider,\n  22 |   ReactToolActionFlow,",
    "src/__eval_2006549_mwn4ilcs_26.tsx(127,60): error TS2365: Operator '+' cannot be applied to types 'bigint' and 'number'.\nCode context:\n  126 |     const preconditionStateHash = await ctx.computeStateHash(input);\n> 127 |     const subtotal = input.lineItems.reduce((acc, item) => acc + (item.quantity * item.unitPriceHalala), 0n);\n  128 |     const vat = Number((subtotal * 15n) / 100n);",
    "src/__eval_2006549_mwn4ilcs_26.tsx(141,9): error TS2769: No overload matches this call.\n  Overload 1 of 2, '(def: Omit<ToolDefinition<{ customerId: string; invoiceId: string; nationalId: string; phone: string; iban: string; lineItems: { description: string; quantity: number; unitPriceHalala: number; }[]; attachmentHandle?: string | undefined; }, { ...; }, Record<...>, \"zatca.creditNote.issue\">, \"input\" | ... 2 more ... | \"policy\"> & { ...; }): ToolDefinition<...>', gave the following error.\n    Type '(input: { customerId: string; invoiceId: string; nationalId: string; phone: string; iban: string; l...\nCode context:\n  140 |   },\n> 141 |   async execute(input, ctx) {\n  142 |     const prev = invoices.get(input.invoiceId);",
    "src/__eval_2006549_mwn4ilcs_26.tsx(143,60): error TS2365: Operator '+' cannot be applied to types 'bigint' and 'number'.\nCode context:\n  142 |     const prev = invoices.get(input.invoiceId);\n> 143 |     const subtotal = input.lineItems.reduce((acc, item) => acc + (item.quantity * item.unitPriceHalala), 0n);\n  144 |     const vat = Number((subtotal * 15n) / 100n);",
    "src/__eval_2006549_mwn4ilcs_26.tsx(148,35): error TS2345: Argument of type '{ status: string; invoiceId: string; amountHalala: number; nationalId: string; vatNumber: string; } | { invoiceId: string; status: string; }' is not assignable to parameter of type '{ invoiceId: string; status: string; amountHalala: number; nationalId: string; vatNumber: string; }'.\n  Type '{ invoiceId: string; status: string; }' is missing the following properties from type '{ invoiceId: string; status: string; amountHalala: number; nationalId: string; vatNumber: string; }': amountHalala, nationalId, vatNumber\nCode context:\n  147 |     const next = prev ? { ...prev, status: 'issued' } : { invoiceId: input.invoiceId, status: 'issued' };\n> 148 |     invoices.set(input.invoiceId, next);\n  149 |     ",
    "src/__eval_2006549_mwn4ilcs_26.tsx(338,24): error TS2339: Property 'getZoneACatalog' does not exist on type 'ToolRegistry<(ToolDefinition<{ query?: string | undefined; }, { customers: { id: string; nameEn: string; nameAr: string; vatNumber: string; }[]; }, Record<string, any>, \"zatca.customers.list\"> | ToolDefinition<...> | ToolDefinition<...>)[]>'.\nCode context:\n  337 |     taacSlotsMode: designMode,\n> 338 |     udsTools: registry.getZoneACatalog(registry),\n  339 |     close: () => {",
    "src/__eval_2006549_mwn4ilcs_26.tsx(340,15): error TS2339: Property 'dispose' does not exist on type 'Runtime<(ToolDefinition<{ query?: string | undefined; }, { customers: { id: string; nameEn: string; nameAr: string; vatNumber: string; }[]; }, Record<string, any>, \"zatca.customers.list\"> | ToolDefinition<...> | ToolDefinition<...>)[]>'.\nCode context:\n  339 |     close: () => {\n> 340 |       runtime.dispose();\n  341 |       piiVault.dispose();",
    "src/__eval_2006549_mwn4ilcs_26.tsx(341,16): error TS2339: Property 'dispose' does not exist on type 'PiiSessionVault'.\nCode context:\n  340 |       runtime.dispose();\n> 341 |       piiVault.dispose();\n  342 |     },"
  ]
}
````

## Repair Turn Diagnostics

- **Excerpt:** src/__eval_2006549_mwn4dox5_25.tsx(128,35): error TS1353: A bigint literal must be an integer.
Code context:
  127 |     const subtotal = input.lineItems.reduce((acc, item) => acc + (item.quantity * item.unitPriceHalala), 0n);
> 128 |     const vat = Number(subtotal * 0.15n);
  129 |     const total = Number(subtotal + BigInt(vat)); | src/__eval_2006549_mwn4dox5_25.tsx(144,35): error TS1353: A bigint literal must be an integer.
Code context:
  143 |     const subtotal = input.lineItems.reduce((acc, item) => acc + (item.quantity * item.unitPriceHalala), 0n);
> 144 |     const vat = Number(subtotal * 0.15n);
  145 |     const total = Number(subtotal + BigInt(vat));
- Turn 1 Failure: src/__eval_2006549_mwn4dox5_25.tsx(128,35): error TS1353: A bigint literal must be an integer.
Code context:
  127 |     const subtotal = input.lineItems.reduce((acc, item) => acc + (item.quantity * item.unitPriceHalala), 0n);
> 128 |     const vat = Number(subtotal * 0.15n);
  129 |     const total = Number(subtotal + BigInt(vat));
- Turn 1 Failure: src/__eval_2006549_mwn4dox5_25.tsx(144,35): error TS1353: A bigint literal must be an integer.
Code context:
  143 |     const subtotal = input.lineItems.reduce((acc, item) => acc + (item.quantity * item.unitPriceHalala), 0n);
> 144 |     const vat = Number(subtotal * 0.15n);
  145 |     const total = Number(subtotal + BigInt(vat));

## Terminal Failure Reasons

- src/__eval_2006549_mwn4ilcs_26.tsx(21,3): error TS2305: Module '"./sdk.js"' has no exported member 'DesignModeProvider'.
Code context:
  20 |   createTaacDesignSlots,
> 21 |   DesignModeProvider,
  22 |   ReactToolActionFlow,
- src/__eval_2006549_mwn4ilcs_26.tsx(127,60): error TS2365: Operator '+' cannot be applied to types 'bigint' and 'number'.
Code context:
  126 |     const preconditionStateHash = await ctx.computeStateHash(input);
> 127 |     const subtotal = input.lineItems.reduce((acc, item) => acc + (item.quantity * item.unitPriceHalala), 0n);
  128 |     const vat = Number((subtotal * 15n) / 100n);
- src/__eval_2006549_mwn4ilcs_26.tsx(141,9): error TS2769: No overload matches this call.
  Overload 1 of 2, '(def: Omit<ToolDefinition<{ customerId: string; invoiceId: string; nationalId: string; phone: string; iban: string; lineItems: { description: string; quantity: number; unitPriceHalala: number; }[]; attachmentHandle?: string | undefined; }, { ...; }, Record<...>, "zatca.creditNote.issue">, "input" | ... 2 more ... | "policy"> & { ...; }): ToolDefinition<...>', gave the following error.
    Type '(input: { customerId: string; invoiceId: string; nationalId: string; phone: string; iban: string; l...
Code context:
  140 |   },
> 141 |   async execute(input, ctx) {
  142 |     const prev = invoices.get(input.invoiceId);
- src/__eval_2006549_mwn4ilcs_26.tsx(143,60): error TS2365: Operator '+' cannot be applied to types 'bigint' and 'number'.
Code context:
  142 |     const prev = invoices.get(input.invoiceId);
> 143 |     const subtotal = input.lineItems.reduce((acc, item) => acc + (item.quantity * item.unitPriceHalala), 0n);
  144 |     const vat = Number((subtotal * 15n) / 100n);
- src/__eval_2006549_mwn4ilcs_26.tsx(148,35): error TS2345: Argument of type '{ status: string; invoiceId: string; amountHalala: number; nationalId: string; vatNumber: string; } | { invoiceId: string; status: string; }' is not assignable to parameter of type '{ invoiceId: string; status: string; amountHalala: number; nationalId: string; vatNumber: string; }'.
  Type '{ invoiceId: string; status: string; }' is missing the following properties from type '{ invoiceId: string; status: string; amountHalala: number; nationalId: string; vatNumber: string; }': amountHalala, nationalId, vatNumber
Code context:
  147 |     const next = prev ? { ...prev, status: 'issued' } : { invoiceId: input.invoiceId, status: 'issued' };
> 148 |     invoices.set(input.invoiceId, next);
  149 |     
- src/__eval_2006549_mwn4ilcs_26.tsx(338,24): error TS2339: Property 'getZoneACatalog' does not exist on type 'ToolRegistry<(ToolDefinition<{ query?: string | undefined; }, { customers: { id: string; nameEn: string; nameAr: string; vatNumber: string; }[]; }, Record<string, any>, "zatca.customers.list"> | ToolDefinition<...> | ToolDefinition<...>)[]>'.
Code context:
  337 |     taacSlotsMode: designMode,
> 338 |     udsTools: registry.getZoneACatalog(registry),
  339 |     close: () => {
- src/__eval_2006549_mwn4ilcs_26.tsx(340,15): error TS2339: Property 'dispose' does not exist on type 'Runtime<(ToolDefinition<{ query?: string | undefined; }, { customers: { id: string; nameEn: string; nameAr: string; vatNumber: string; }[]; }, Record<string, any>, "zatca.customers.list"> | ToolDefinition<...> | ToolDefinition<...>)[]>'.
Code context:
  339 |     close: () => {
> 340 |       runtime.dispose();
  341 |       piiVault.dispose();
- src/__eval_2006549_mwn4ilcs_26.tsx(341,16): error TS2339: Property 'dispose' does not exist on type 'PiiSessionVault'.
Code context:
  340 |       runtime.dispose();
> 341 |       piiVault.dispose();
  342 |     },

## Generated `src/scenario.tsx`

````tsx
import {
  defineDesignMode,
  defineScreen,
  toTaacCssVars,
  toTaacUiTheme,
} from './sdk.js';
import {
  z,
  pii,
  blobField,
  defineTool,
  createRegistry,
  createRuntime,
  InMemoryUndoLedger,
  PiiSessionVault,
  createCanonicalStateHasher,
  createInMemoryBlobUploadPort,
  toUiFormDescriptor,
  createToolFormController,
  createTaacDesignSlots,
  DesignModeProvider,
  ReactToolActionFlow,
  ReactToolOutputView,
} from './sdk.js';

/**
 * FS-01: Saudi ZATCA Phase-2 Tax Billing & Credit Note Portal
 * J-Tech Sovereign Intelligence - J-Agent
 */

// 1. Design Mode Configuration
export const designMode = defineDesignMode({
  preset: 'slate-ledger',
  surface: 'dark',
  archetype: 'financial-ledger',
  brandColor: '#09c4fd',
  voice: { tone: 'executive', locale: 'en', fallbackLocale: 'en' },
});

const cssVarsBlock = toTaacCssVars(designMode);
const taacTheme = toTaacUiTheme(designMode);

// 2. Domain State & Mock Data
const customers = new Map<string, { id: string; nameEn: string; nameAr: string; vatNumber: string }>([
  ['CUST-001', { id: 'CUST-001', nameEn: 'Al-Futtaim Group', nameAr: 'مجموعة الفطيم', vatNumber: '310000000000003' }],
]);

const invoices = new Map<string, { 
  invoiceId: string; 
  status: string; 
  amountHalala: number; 
  nationalId: string; 
  vatNumber: string;
}>([
  ['INV-100', { invoiceId: 'INV-100', status: 'draft', amountHalala: 345000, nationalId: '1234567890', vatNumber: '310000000000003' }],
]);

const ledger = new Map<string, { creditNoteId: string; invoiceId: string; totalHalala: number }>();
let ledgerVersion = 0;

// 3. State Hashers & Runtime Helpers
const computeInvoiceHash = createCanonicalStateHasher<{ invoiceId: string }>({
  snapshotState: (inp) => invoices.get(inp.invoiceId) ?? null,
  getRevisionHash: () => String(ledgerVersion),
});

// 4. Tool Definitions
const customersListTool = defineTool({
  id: 'zatca.customers.list',
  version: '1.0.0',
  summary: 'List customers',
  summaryAr: 'قائمة العملاء',
  tags: ['customer', 'lookup'],
  mutates: false,
  input: z.object({ query: z.string().optional() }),
  output: z.object({ customers: z.array(z.object({
    id: z.string(),
    nameEn: z.string(),
    nameAr: z.string(),
    vatNumber: z.string(),
  })) }),
  async execute(input, ctx) {
    const list = Array.from(customers.values());
    return { data: { customers: list } };
  },
  goldenTests: [{
    name: 'list customers',
    input: {},
    expectOutput: (out) => out.customers.length > 0,
  }],
});

const creditNoteIssueTool = defineTool({
  id: 'zatca.creditNote.issue',
  version: '1.0.0',
  summary: 'Issue credit note',
  summaryAr: 'إصدار إشعار دائن',
  tags: ['zatca', 'credit-note'],
  mutates: true,
  policy: { minRole: 'team', requireDryRunBeforeExecute: true },
  input: z.object({
    customerId: z.string(),
    invoiceId: z.string(),
    nationalId: pii(z.string().regex(/^[12]\d{9}$/), { category: 'saudi_national_id', redaction: 'tokenize' }),
    phone: pii(z.string().regex(/^\+?9665\d{8}$/), { category: 'phone', redaction: 'tokenize' }),
    iban: pii(z.string().regex(/^SA\d{22}$/), { category: 'saudi_iban', redaction: 'tokenize' }),
    attachmentHandle: blobField({ accept: 'application/pdf', maxBytes: 5_000_000 }).optional(),
    lineItems: z.array(z.object({
      description: z.string(),
      quantity: z.number(),
      unitPriceHalala: z.number(),
    })),
  }).meta({ lookupToolId: 'zatca.customers.list', lookupValueKey: 'id', lookupLabelKey: 'nameEn', lookupLabelArKey: 'nameAr' }),
  output: z.object({
    creditNoteId: z.string(),
    status: z.string(),
    nationalId: pii(z.string(), { category: 'saudi_national_id', redaction: 'tokenize' }),
    phone: pii(z.string(), { category: 'phone', redaction: 'tokenize' }),
    iban: pii(z.string(), { category: 'saudi_iban', redaction: 'tokenize' }),
    subtotalHalala: z.number(),
    vatHalala: z.number(),
    grandTotalHalala: z.number(),
  }),
  async dryRun(input, ctx) {
    const current = invoices.get(input.invoiceId);
    const preconditionStateHash = await ctx.computeStateHash(input);
    const subtotal = input.lineItems.reduce((acc, item) => acc + (item.quantity * item.unitPriceHalala), 0n);
    const vat = Number((subtotal * 15n) / 100n);
    const total = Number(subtotal + BigInt(vat));

    return {
      canExecute: current?.status === 'draft',
      preconditionStateHash,
      affectedRecords: 1,
      diff: { 
        before: { status: current?.status ?? 'missing' }, 
        after: { status: 'issued', subtotalHalala: subtotal, vatHalala: vat, grandTotalHalala: total } 
      },
    };
  },
  async execute(input, ctx) {
    const prev = invoices.get(input.invoiceId);
    const subtotal = input.lineItems.reduce((acc, item) => acc + (item.quantity * item.unitPriceHalala), 0n);
    const vat = Number((subtotal * 15n) / 100n);
    const total = Number(subtotal + BigInt(vat));

    const next = prev ? { ...prev, status: 'issued' } : { invoiceId: input.invoiceId, status: 'issued' };
    invoices.set(input.invoiceId, next);
    
    const cnId = `CN-${Math.floor(Math.random() * 10000)}`;
    
    return {
      data: {
        creditNoteId: cnId,
        status: 'issued',
        nationalId: input.nationalId,
        phone: input.phone,
        iban: input.iban,
        subtotalHalala: subtotal,
        vatHalala: vat,
        grandTotalHalala: total,
      },
      undoPayload: { 
        invoiceId: input.invoiceId, 
        hadPrev: Boolean(prev), 
        prev,
        cnId 
      },
    };
  },
  async undo(undoPayload) {
    if (!undoPayload.hadPrev) invoices.delete(undoPayload.invoiceId);
    else invoices.set(undoPayload.invoiceId, undoPayload.prev);
  },
  goldenTests: [{
    name: 'issue credit note and restore',
    input: { 
      customerId: 'CUST-001', 
      invoiceId: 'INV-100', 
      nationalId: '1234567890', 
      phone: '+966501234567', 
      iban: '[REDACTED_TEST_PII]',
      lineItems: [{ description: 'Service', quantity: 1, unitPriceHalala: 345000 }]
    },
    expectOutput: (out) => out.status === 'issued',
    verifyUndo: true,
    mockPorts: () => ({
      computeStateHash: async (inp) => JSON.stringify(invoices.get(inp.invoiceId) ?? null),
    }),
  }],
});

const ledgerReconcileTool = defineTool({
  id: 'zatca.ledger.reconcile',
  version: '1.0.0',
  summary: 'Reconcile ledger',
  summaryAr: 'تسوية السجل',
  tags: ['ledger'],
  mutates: true,
  input: z.object({
    creditNoteId: z.string().optional(),
    invoiceId: z.string().optional(),
    subtotalHalala: z.number().optional(),
    vatHalala: z.number().optional(),
    totalHalala: z.number().optional(),
    amountHalala: z.number().optional(),
  }),
  output: z.object({ success: z.boolean() }),
  async execute(input, ctx) {
    const cnId = input.creditNoteId ?? "CN-100";
    const invId = input.invoiceId ?? "INV-100";
    
    if (!ledger.has(cnId)) {
      ledger.set(cnId, { creditNoteId: cnId, invoiceId: invId, totalHalala: input.totalHalala ?? 0 });
    }
    
    ledgerVersion++;
    return { data: { success: true } };
  },
  async undo(undoPayload) {
    ledger.delete(undoPayload.creditNoteId);
  },
  goldenTests: [{
    name: 'reconcile ledger',
    input: { creditNoteId: 'CN-100' },
    expectOutput: (out) => out.success === true,
  }],
});

// 5. UI Target Definition
export const uiTarget = defineScreen({
  id: 'zatca-credit-note-portal',
  title: { en: 'ZATCA Credit Note Portal', ar: 'بوابة إشعار دائن ZATCA' },
  subtitle: { en: 'Manage tax adjustments and ledger reconciliation', ar: 'إدارة التعديلات الضريبية وتسوية السجلات' },
  sections: [
    {
      kind: 'summary',
      title: { en: 'Quick Stats', ar: 'إحصائيات سريعة' },
      items: [
        { label: { en: 'Pending Notes', ar: 'الملاحظات المعلقة' }, value: '0', tone: 'neutral' },
        { label: { en: 'Total VAT', ar: 'إجمالي ضريبة القيمة المضافة' }, value: '0.00 SAR', tone: 'success' },
      ],
    },
    {
      kind: 'table',
      title: { en: 'Recent Transactions', ar: 'المعاملات الأخيرة' },
      columns: [
        { key: 'id', label: { en: 'ID', ar: 'المعرف' }, mono: true },
        { key: 'status', label: { en: 'Status', ar: 'الحالة' }, badgeToneMap: { issued: 'success', draft: 'warning' } },
        { key: 'total', label: { en: 'Total', ar: 'الإجمالي' }, numeric: true, align: 'end' },
      ],
      rows: [
        { id: 'CN-001', status: 'issued', total: '3450.00' },
      ],
      emptyLabel: { en: 'No transactions found', ar: 'لم يتم العثور على معاملات' },
    },
    {
      kind: 'form',
      title: { en: 'Issue New Credit Note', ar: 'إصدار إشعار دائن جديد' },
      description: { en: 'Fill details to generate a ZATCA-compliant credit note', ar: 'أدخل التفاصيل لإنشاء إشعار دائن متوافق مع ZATCA' },
      fields: [
        { name: 'customerId', label: { en: 'Customer ID', ar: 'معرف العميل' }, type: 'text', required: true, placeholder: { en: 'CUST-001', ar: 'CUST-001' } },
        { name: 'invoiceId', label: { en: 'Invoice ID', ar: 'معرف الفاتورة' }, type: 'text', required: true, placeholder: { en: 'INV-100', ar: 'INV-100' } },
        { name: 'nationalId', label: { en: 'National ID', ar: 'الهوية الوطنية' }, type: 'text', required: true, placeholder: { en: '1234567890', ar: '1234567890' } },
        { name: 'phone', label: { en: 'Phone', ar: 'الهاتف' }, type: 'tel', required: true, placeholder: { en: '+966501234567', ar: '+966501234567' } },
        { name: 'iban', label: { en: 'IBAN', ar: 'آيبان' }, type: 'text', required: true, placeholder: { en: '[REDACTED_TEST_PII]', ar: '[REDACTED_TEST_PII]' } },
        { name: 'attachmentHandle', label: { en: 'Attachment', ar: 'المرفق' }, type: 'file', required: false },
        { name: 'lineItems', label: { en: 'Line Items', ar: 'البنود' }, type: 'textarea', required: true, helpText: { en: 'Enter as JSON array', ar: 'أدخل كمصفوفة JSON' } },
      ],
      submitAction: { id: 'submit-cn', label: { en: 'Issue Credit Note', ar: 'إصدار إشعار دائن' }, intent: 'primary' },
      cancelAction: { id: 'cancel-cn', label: { en: 'Cancel', ar: 'إلغاء' }, intent: 'secondary' },
    },
    {
      kind: 'invoice-receipt',
      title: { en: 'Generated Receipt', ar: 'الإيصال الصادر' },
      invoiceNumber: 'CN-100',
      issueDate: new Date().toISOString().split('T')[0],
      sellerName: { en: 'J-Tech Services', ar: 'خدمات J-Tech' },
      sellerTaxId: '310000000000003',
      buyerName: { en: 'Al-Futtaim Group', ar: 'مجموعة الفطيم' },
      buyerTaxId: '310000000000003',
      currency: 'SAR',
      items: [
        { description: { en: 'Service Adjustment', ar: 'تعديل الخدمة' }, quantity: 1, unitPrice: '3450.00', taxAmount: '517.50', total: '3967.50' },
      ],
      subtotal: '3450.00',
      vatTotal: '517.50',
      grandTotal: '3967.50',
      qrCodeValue: 'ZATCA-TLV-CN100-SAR3967',
      status: 'issued',
      action: { id: 'print-receipt', label: { en: 'Print', ar: 'طباعة' }, intent: 'secondary' },
    },
  ],
});

// 6. Runtime Setup
export const tools = [customersListTool, creditNoteIssueTool, ledgerReconcileTool];

export async function createScenarioRuntime(ports?: { runtimeDir?: string; secret?: string; nowMs?: () => number }) {
  const registry = await createRegistry({ tools });
  
  // Reset state for clean boot
  invoices.clear();
  invoices.set('INV-100', { invoiceId: 'INV-100', status: 'draft', amountHalala: 345000, nationalId: '1234567890', vatNumber: '310000000000003' });
  ledger.clear();
  ledgerVersion = 0;

  const ledgerInstance = new InMemoryUndoLedger();
  const piiVault = new PiiSessionVault({ sessionSecret: ports?.secret ?? 'sovereign-secret' });
  
  const runtime = createRuntime({
    registry,
    undoLedger: ledgerInstance,
    piiVault,
    computeStateHash: computeInvoiceHash,
  });

  const blobPort = createInMemoryBlobUploadPort();

  return {
    registry,
    runtime,
    ledger: ledgerInstance,
    piiVault,
    tools,
    initialValues: {
      customerId: 'CUST-001',
      invoiceId: 'INV-100',
      nationalId: '1234567890',
      phone: '+966501234567',
      iban: '[REDACTED_TEST_PII]',
      lineItems: [{ description: 'Service Adjustment', quantity: 1, unitPriceHalala: 345000 }],
    },
    primaryToolId: 'zatca.creditNote.issue',
    blobPort,
    state: invoices,
    taacSlotsMode: designMode,
    udsTools: registry.getZoneACatalog(registry),
    close: () => {
      runtime.dispose();
      piiVault.dispose();
    },
  };
}
````
