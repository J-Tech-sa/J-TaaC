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
      iban: 'SA0380000000608010167519',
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
        { name: 'iban', label: { en: 'IBAN', ar: 'آيبان' }, type: 'text', required: true, placeholder: { en: 'SA0380000000608010167519', ar: 'SA0380000000608010167519' } },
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
      iban: 'SA0380000000608010167519',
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
