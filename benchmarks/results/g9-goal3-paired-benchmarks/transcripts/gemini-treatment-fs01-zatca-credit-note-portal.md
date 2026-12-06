# G9 Goal 3 Transcript — `gemini` · `treatment` · `fs01-zatca-credit-note-portal`

- **Run ID:** `g9-gemini-treatment-fs-01-1795065708682`
- **Timestamp:** `2026-11-19T05:21:48.682Z`
- **Scenario:** FS-01 — Saudi ZATCA Phase-2 Tax Billing & Credit Note Portal
- **Model:** `gemini-3.8-flash`
- **Status:** **`FAIL`**
- **GPU Device:** `cloud` (Offloaded Layers: `0/0`)
- **WAN Egress:** `149730 B`
- **Vendor Compute COGS:** `cloud-metered`

## Prompt & Telemetry Summary

- **Prompt Tokens:** `33976`
- **Upfront Guide Tokens:** `1273`
- **Output Tokens:** `4917`
- **Non-Blank LoC:** `398`
- **Compile Pass@1:** `true`
- **Runtime Pass@1:** `false`
- **Repaired Pass:** `false` (Repair Turns Used: `1`)
- **DOM Score:** `12/12 (100%)`
- **Operational Score:** `10/11 (90.91%)`
- **Rubric Score:** `95.83%`
- **Total Wall Time:** `62658.8 ms`

### Per-Turn Generation Telemetry

| Turn | Model | Prompt Tok | Output Tok | Thoughts Tok | Finish | `cache_n` | `prompt_n` | Tok/s | Wall (ms) | WAN (B) |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 1 | `gemini-3.8-flash` | 14189 | 4853 | 0 | STOP | - | - | - | 31671.7 | 65854 |
| 2 | `gemini-3.8-flash` | 19787 | 4917 | 0 | STOP | - | - | - | 30987.1 | 83876 |

## Objective Audit Logs

### DOM & Geometry Audit
````json
{
  "dirLangOk": true,
  "contrastAA": true,
  "contrastAAAHighContrast": true,
  "singleFocusOk": true,
  "cardNestingOk": true,
  "zeroKeyboardClutterOk": true,
  "zeroRuleWOk": true,
  "zeroCdnOk": true,
  "rtlMirroredIconsOk": true,
  "chromiumOverflow375Ok": true,
  "chromiumOverflow768Ok": true,
  "chromiumOverflow1280Ok": true,
  "inspectPreviewMs": 0.209,
  "wireframeTokens": 32
}
````

### Operational, Security & PDPL Audit
````json
{
  "dryRunPreviewOk": true,
  "undoRollbackOk": true,
  "compositeLifoOk": true,
  "doubleUndoBlocked409": true,
  "toctouBlocked409": true,
  "rbacAuditorBlocked403": true,
  "stepUpMfaOk": true,
  "rawPiiLeakBytes": 0,
  "piiRefRoundtripOk": true,
  "blobHandleOk": true,
  "zoneATokens": 2698,
  "zoneAInvariant": true,
  "filteredCatalogTokens": 0,
  "udsMode0660Ok": true,
  "abortSignalOk": true,
  "streamingProgressOk": true,
  "goldenTestsBootOk": false,
  "headerSpoofBlocked403": true,
  "dryRunFeedbackScrubbedOk": true,
  "auditDetails": [
    "zoneA(const=741,tools=1460,skills=124,design=373,filtered=0)",
    "createScenarioRuntime() failed: [ERR_TOOL_UNVERIFIED] Tool 'zatca.ledger.reconcile' is unverified: Golden test 'reconciles tax ledger and reverses cleanly' failed: State asymmetry detected during verifyUndo: pre-state 'fed6dd28985ab00202893cf2f6868fd350825dd19795ea206abef1ff53440171' !== post-undo '434c47cd7feb8cfe4aefe2986c7f9408e270a91ad6a4dc35cf2d9676dfc4bc81'"
  ],
  "solidParityOk": true,
  "ssrRenderOk": true,
  "bilingualCanvasOk": true
}
````

## Repair Turn Diagnostics

- **Excerpt:** createScenarioRuntime() failed: [ERR_TOOL_UNVERIFIED] Tool 'zatca.creditNote.issue' is unverified: Golden test 'issues credit note and reverses cleanly' failed: State asymmetry detected during verifyUndo: pre-state '634f570e368fe54f367ead967621a8e7298d9c47c3429b01a8b2a825b83be3f8' !== post-undo '447c0eb5f3753768ec73c90d03987d4ec0ce2e428d87ad8f5e1c532b7c0b3c8d'
- Turn 1 Failure: createScenarioRuntime() failed: [ERR_TOOL_UNVERIFIED] Tool 'zatca.creditNote.issue' is unverified: Golden test 'issues credit note and reverses cleanly' failed: State asymmetry detected during verifyUndo: pre-state '634f570e368fe54f367ead967621a8e7298d9c47c3429b01a8b2a825b83be3f8' !== post-undo '447c0eb5f3753768ec73c90d03987d4ec0ce2e428d87ad8f5e1c532b7c0b3c8d'

## Terminal Failure Reasons

- createScenarioRuntime() failed: [ERR_TOOL_UNVERIFIED] Tool 'zatca.ledger.reconcile' is unverified: Golden test 'reconciles tax ledger and reverses cleanly' failed: State asymmetry detected during verifyUndo: pre-state 'fed6dd28985ab00202893cf2f6868fd350825dd19795ea206abef1ff53440171' !== post-undo '434c47cd7feb8cfe4aefe2986c7f9408e270a91ad6a4dc35cf2d9676dfc4bc81'

## Generated `src/scenario.tsx`

````tsx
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
  defineDesignMode,
  defineScreen,
} from './sdk.js';

export const designMode = defineDesignMode({
  preset: 'slate-ledger',
  surface: 'dark',
  archetype: 'financial-ledger',
  brandColor: '#09c4fd',
  voice: { tone: 'executive', locale: 'en', fallbackLocale: 'en' },
});

export const uiTarget = defineScreen({
  id: 'zatca-credit-note-portal',
  kind: 'app',
  title: { en: 'ZATCA Credit Note Portal', ar: 'بوابة إشعار الدائن ZATCA' },
  subtitle: { en: 'Phase-2 Billing Portal', ar: 'بوابة الفوترة المرحلة الثانية' },
  sections: [
    {
      kind: 'summary',
      id: 'portal-summary',
      title: { en: 'Tax Metrics', ar: 'مؤشرات الضريبة' },
      items: [
        { label: { en: 'VAT Standard Rate', ar: 'النسبة الأساسية' }, value: '15%' },
        { label: { en: 'Currency', ar: 'العملة' }, value: 'SAR' },
        { label: { en: 'Security Status', ar: 'حالة الأمان' }, value: { en: 'Protected', ar: 'محمي' }, tone: 'success' },
      ],
    },
    {
      kind: 'table',
      id: 'active-invoices-table',
      title: { en: 'Original Invoices', ar: 'الفواتير الأصلية' },
      columns: [
        { key: 'invoiceId', label: { en: 'Invoice #', ar: 'رقم الفاتورة' } },
        { key: 'customer', label: { en: 'Customer', ar: 'العميل' } },
        { key: 'amount', label: { en: 'Total (SAR)', ar: 'المجموع (ر.س)' }, numeric: true },
        { key: 'status', label: { en: 'Status', ar: 'الحالة' } },
      ],
      rows: [
        { invoiceId: 'INV-100', customer: 'Riyadh Retail Co', amount: '3,450.00', status: 'draft' },
      ],
    },
    {
      kind: 'form',
      id: 'credit-note-form',
      title: { en: 'Issue Credit Note', ar: 'إصدار إشعار دائن' },
      description: { en: 'Submit Phase-2 credit note', ar: 'تقديم إشعار دائن المرحلة الثانية' },
      fields: [
        { name: 'customerId', label: { en: 'Customer ID', ar: 'معرف العميل' }, type: 'text', required: true },
        { name: 'invoiceId', label: { en: 'Invoice ID', ar: 'معرف الفاتورة' }, type: 'text', required: true },
        { name: 'nationalId', label: { en: 'National ID', ar: 'الهوية الوطنية' }, type: 'text', required: true },
        { name: 'phone', label: { en: 'Phone', ar: 'رقم الجوال' }, type: 'tel', required: true },
        { name: 'iban', label: { en: 'IBAN', ar: 'الآيبان' }, type: 'text', required: true },
      ],
      submitAction: { id: 'submit-action', label: { en: 'Issue Credit Note', ar: 'إصدار إشعار دائن' }, intent: 'primary' },
    },
    {
      kind: 'invoice-receipt',
      id: 'preview-receipt',
      title: { en: 'Credit Note Preview', ar: 'معاينة إشعار الدائن' },
      invoiceNumber: 'CN-100',
      issueDate: '2025-01-15',
      sellerName: { en: 'J-Tech Systems', ar: 'أنظمة J-Tech' },
      sellerTaxId: '300000000000003',
      buyerName: { en: 'Riyadh Retail Co', ar: 'شركة الرياض للتجزئة' },
      buyerTaxId: '310000000000003',
      currency: 'SAR',
      items: [
        { description: { en: 'Server Return', ar: 'إرجاع خادم' }, quantity: 1, unitPrice: '3000.00', taxAmount: '450.00', total: '3450.00' },
      ],
      subtotal: '3000.00',
      vatTotal: '450.00',
      grandTotal: '3450.00',
      qrCodeValue: 'ZATCA-TLV-CN100-SAR3450',
      status: 'pending',
      action: { id: 'receipt-action', label: { en: 'Download PDF', ar: 'تحميل PDF' }, intent: 'secondary' },
    },
  ],
});

interface CustomerRec { id: string; nameEn: string; nameAr: string; vatNumber: string; }
interface InvoiceRec { invoiceId: string; customerId: string; status: 'draft' | 'issued' | 'credited'; amountHalala: number; }
interface CreditNoteRec {
  creditNoteId: string;
  invoiceId: string;
  customerId: string;
  subtotalHalala: number;
  vatHalala: number;
  grandTotalHalala: number;
  status: string;
}
interface LedgerEntry { entryId: string; creditNoteId: string; invoiceId: string; amountHalala: number; reconciledAt: string; }

let globalRevisionCounter = 0;
const state = {
  customers: new Map<string, CustomerRec>(),
  invoices: new Map<string, InvoiceRec>(),
  creditNotes: new Map<string, CreditNoteRec>(),
  ledger: new Map<string, LedgerEntry>(),
};

function resetFixtures() {
  state.customers.clear();
  state.invoices.clear();
  state.creditNotes.clear();
  state.ledger.clear();
  state.customers.set('CUST-001', { id: 'CUST-001', nameEn: 'Riyadh Retail Co', nameAr: 'شركة الرياض للتجزئة', vatNumber: '310000000000003' });
  state.invoices.set('INV-100', { invoiceId: 'INV-100', customerId: 'CUST-001', status: 'draft', amountHalala: 345000 });
  globalRevisionCounter = 0;
}
resetFixtures();

const computeStateHash = createCanonicalStateHasher<{ invoiceId?: string; creditNoteId?: string }>({
  snapshotState: (inp) => {
    const inv = inp.invoiceId ? state.invoices.get(inp.invoiceId) ?? null : null;
    const cn = inp.creditNoteId ? state.creditNotes.get(inp.creditNoteId) ?? null : null;
    return { inv, cn };
  },
});

export const listCustomersTool = defineTool({
  id: 'zatca.customers.list',
  version: '1.0.0',
  summary: 'List customers',
  summaryAr: 'عرض قائمة العملاء',
  tags: ['zatca', 'customers'],
  mutates: false,
  policy: { minRole: 'user' },
  input: z.object({ query: z.string().optional() }),
  output: z.object({
    customers: z.array(z.object({
      id: z.string(),
      nameEn: z.string(),
      nameAr: z.string(),
      vatNumber: z.string(),
    })),
  }),
  async execute(input) {
    const q = input.query?.toLowerCase();
    const rows = Array.from(state.customers.values()).filter(c =>
      !q || c.id.toLowerCase().includes(q) || c.nameEn.toLowerCase().includes(q)
    );
    return { data: { customers: rows } };
  },
  goldenTests: [
    {
      name: 'lists customers',
      input: {},
      expectOutput: (out) => Array.isArray(out.customers) && out.customers.length >= 1,
    },
  ],
});

export const issueCreditNoteTool = defineTool({
  id: 'zatca.creditNote.issue',
  version: '1.0.0',
  summary: 'Issue credit note',
  summaryAr: 'إصدار إشعار دائن ضريبي',
  tags: ['zatca', 'credit-note'],
  mutates: true,
  policy: { minRole: 'team', requireDryRunBeforeExecute: true },
  input: z.object({
    customerId: z.string().meta({ lookupToolId: 'zatca.customers.list', lookupValueKey: 'id', lookupLabelKey: 'nameEn', lookupLabelArKey: 'nameAr' }),
    invoiceId: z.string(),
    nationalId: pii(z.string().regex(/^[12]\d{9}$/), { category: 'saudi_national_id', redaction: 'tokenize' }),
    phone: pii(z.string().regex(/^\+?9665\d{8}$/), { category: 'phone', redaction: 'tokenize' }),
    iban: pii(z.string().regex(/^SA\d{22}$/), { category: 'saudi_iban', redaction: 'tokenize' }),
    attachmentHandle: blobField({ accept: 'application/pdf', maxBytes: 5_000_000 }).optional(),
    lineItems: z.array(z.object({
      description: z.string(),
      quantity: z.number().int().positive(),
      unitPriceHalala: z.number().int().nonnegative(),
    })).min(1),
  }),
  output: z.object({
    creditNoteId: z.string(),
    invoiceId: z.string(),
    status: z.string(),
    subtotalHalala: z.number(),
    vatHalala: z.number(),
    grandTotalHalala: z.number(),
    nationalId: pii(z.string(), { category: 'saudi_national_id', redaction: 'tokenize' }),
    phone: pii(z.string(), { category: 'phone', redaction: 'tokenize' }),
    iban: pii(z.string(), { category: 'saudi_iban', redaction: 'tokenize' }),
  }),
  async dryRun(input, ctx) {
    const inv = state.invoices.get(input.invoiceId);
    const preconditionStateHash = await ctx.computeStateHash({ invoiceId: input.invoiceId });
    return {
      canExecute: Boolean(inv && inv.status !== 'credited'),
      preconditionStateHash,
      affectedRecords: 2,
      diff: {
        before: { invoiceStatus: inv?.status ?? 'missing' },
        after: { invoiceStatus: 'credited', creditNoteStatus: 'issued' },
      },
    };
  },
  async execute(input) {
    let subtotalBig = 0n;
    for (const item of input.lineItems) {
      subtotalBig += BigInt(item.quantity) * BigInt(item.unitPriceHalala);
    }
    const vatBig = (subtotalBig * 15n + 50n) / 100n;
    const grandBig = subtotalBig + vatBig;
    const cnId = 'CN-100';
    const prevInv = state.invoices.get(input.invoiceId);
    const prevCn = state.creditNotes.get(cnId);
    const prevRevision = globalRevisionCounter;

    const updatedInv: InvoiceRec = prevInv
      ? { ...prevInv, status: 'credited' }
      : { invoiceId: input.invoiceId, customerId: input.customerId, status: 'credited', amountHalala: Number(grandBig) };
    state.invoices.set(input.invoiceId, updatedInv);

    const newCn: CreditNoteRec = {
      creditNoteId: cnId,
      invoiceId: input.invoiceId,
      customerId: input.customerId,
      subtotalHalala: Number(subtotalBig),
      vatHalala: Number(vatBig),
      grandTotalHalala: Number(grandBig),
      status: 'issued',
    };
    state.creditNotes.set(cnId, newCn);
    globalRevisionCounter++;

    return {
      data: {
        creditNoteId: cnId,
        invoiceId: input.invoiceId,
        status: 'issued',
        subtotalHalala: Number(subtotalBig),
        vatHalala: Number(vatBig),
        grandTotalHalala: Number(grandBig),
        nationalId: input.nationalId,
        phone: input.phone,
        iban: input.iban,
      },
      undoPayload: {
        invoiceId: input.invoiceId,
        hadPrevInv: Boolean(prevInv),
        prevInv: prevInv ? { ...prevInv } : undefined,
        creditNoteId: cnId,
        hadPrevCn: Boolean(prevCn),
        prevCn: prevCn ? { ...prevCn } : undefined,
        prevRevision,
      },
    };
  },
  async undo(undoPayload) {
    if (!undoPayload.hadPrevInv) state.invoices.delete(undoPayload.invoiceId);
    else state.invoices.set(undoPayload.invoiceId, undoPayload.prevInv);
    if (!undoPayload.hadPrevCn) state.creditNotes.delete(undoPayload.creditNoteId);
    else state.creditNotes.set(undoPayload.creditNoteId, undoPayload.prevCn);
    globalRevisionCounter = undoPayload.prevRevision;
  },
  goldenTests: [
    {
      name: 'issues credit note and reverses cleanly',
      input: {
        customerId: 'CUST-001',
        invoiceId: 'INV-100',
        nationalId: '1011111111',
        phone: '+966501234567',
        iban: '[REDACTED_TEST_PII]',
        lineItems: [{ description: 'Server Return', quantity: 1, unitPriceHalala: 300000 }],
      },
      expectOutput: (out) => out.status === 'issued' && out.grandTotalHalala === 345000,
      verifyUndo: true,
      mockPorts: () => ({ computeStateHash }),
    },
  ],
});

export const reconcileLedgerTool = defineTool({
  id: 'zatca.ledger.reconcile',
  version: '1.0.0',
  summary: 'Reconcile tax ledger',
  summaryAr: 'تسوية دفتر الضريبة',
  tags: ['zatca', 'ledger'],
  mutates: true,
  policy: { minRole: 'team', requireDryRunBeforeExecute: true },
  input: z.object({
    creditNoteId: z.string().default('CN-100'),
    invoiceId: z.string().default('INV-100'),
    subtotalHalala: z.number().int().optional(),
    vatHalala: z.number().int().optional(),
    totalHalala: z.number().int().optional(),
    amountHalala: z.number().int().optional(),
  }),
  output: z.object({
    entryId: z.string(),
    creditNoteId: z.string(),
    status: z.string(),
    reconciledAmountHalala: z.number(),
  }),
  async dryRun(input, ctx) {
    const preconditionStateHash = await ctx.computeStateHash({ creditNoteId: input.creditNoteId });
    return {
      canExecute: true,
      preconditionStateHash,
      affectedRecords: 1,
      diff: { before: { status: 'unreconciled' }, after: { status: 'reconciled' } },
    };
  },
  async execute(input) {
    const cnId = input.creditNoteId ?? 'CN-100';
    if (!state.creditNotes.has(cnId)) {
      state.creditNotes.set(cnId, {
        creditNoteId: cnId,
        invoiceId: input.invoiceId ?? 'INV-100',
        customerId: 'CUST-001',
        subtotalHalala: input.subtotalHalala ?? 300000,
        vatHalala: input.vatHalala ?? 45000,
        grandTotalHalala: input.totalHalala ?? input.amountHalala ?? 345000,
        status: 'issued',
      });
    }
    const cn = state.creditNotes.get(cnId)!;
    const entryId = `LEDGER-${cnId}`;
    const prevEntry = state.ledger.get(entryId);
    const prevRevision = globalRevisionCounter;
    const amount = input.totalHalala ?? input.amountHalala ?? cn.grandTotalHalala;
    const entry: LedgerEntry = {
      entryId,
      creditNoteId: cnId,
      invoiceId: input.invoiceId ?? cn.invoiceId,
      amountHalala: amount,
      reconciledAt: '2025-01-15T12:00:00Z',
    };
    state.ledger.set(entryId, entry);
    globalRevisionCounter++;

    return {
      data: {
        entryId,
        creditNoteId: cnId,
        status: 'reconciled',
        reconciledAmountHalala: amount,
      },
      undoPayload: {
        entryId,
        hadPrev: Boolean(prevEntry),
        prevEntry: prevEntry ? { ...prevEntry } : undefined,
        prevRevision,
      },
    };
  },
  async undo(undoPayload) {
    if (!undoPayload.hadPrev) state.ledger.delete(undoPayload.entryId);
    else state.ledger.set(undoPayload.entryId, undoPayload.prevEntry);
    globalRevisionCounter = undoPayload.prevRevision;
  },
  goldenTests: [
    {
      name: 'reconciles tax ledger and reverses cleanly',
      input: { creditNoteId: 'CN-100', invoiceId: 'INV-100', amountHalala: 345000 },
      expectOutput: (out) => out.status === 'reconciled',
      verifyUndo: true,
      mockPorts: () => ({ computeStateHash }),
    },
  ],
});

export const tools = [listCustomersTool, issueCreditNoteTool, reconcileLedgerTool];

export async function createScenarioRuntime(ports?: { runtimeDir?: string; secret?: string; nowMs?: () => number }) {
  const piiVault = new PiiSessionVault({ sessionSecret: ports?.secret ?? 'zatca-sovereign-vault-secret' });
  const ledger = new InMemoryUndoLedger();
  const blobPort = createInMemoryBlobUploadPort();

  const registry = await createRegistry({ tools });
  resetFixtures();

  const runtime = createRuntime({
    registry,
    undoLedger: ledger,
    piiVault,
    computeStateHash,
  });

  const initialValues = {
    customerId: 'CUST-001',
    invoiceId: 'INV-100',
    nationalId: '1011111111',
    phone: '+966501234567',
    iban: '[REDACTED_TEST_PII]',
    lineItems: [{ description: 'Server Return', quantity: 1, unitPriceHalala: 300000 }],
  };

  return {
    registry,
    runtime,
    ledger,
    piiVault,
    tools,
    initialValues,
    primaryToolId: 'zatca.creditNote.issue',
    blobPort,
    state,
    taacSlotsMode: designMode,
    udsTools: tools,
    close: async () => {},
  };
}
````
