# G9 Goal 3 Transcript — `gemini` · `treatment` · `fs02-bilingual-storefront-booking`

- **Run ID:** `g9-gemini-treatment-fs-02-1795065934925`
- **Timestamp:** `2026-11-19T05:25:34.925Z`
- **Scenario:** FS-02 — Bilingual Consumer Storefront & Service Booking Portal
- **Model:** `gemini-3.8-flash`
- **Status:** **`PASS`**
- **GPU Device:** `cloud` (Offloaded Layers: `0/0`)
- **WAN Egress:** `139523 B`
- **Vendor Compute COGS:** `cloud-metered`

## Prompt & Telemetry Summary

- **Prompt Tokens:** `32911`
- **Upfront Guide Tokens:** `1273`
- **Output Tokens:** `3296`
- **Non-Blank LoC:** `286`
- **Compile Pass@1:** `true`
- **Runtime Pass@1:** `false`
- **Repaired Pass:** `true` (Repair Turns Used: `1`)
- **DOM Score:** `12/12 (100%)`
- **Operational Score:** `11/11 (100%)`
- **Rubric Score:** `100%`
- **Total Wall Time:** `54402.9 ms`

### Per-Turn Generation Telemetry

| Turn | Model | Prompt Tok | Output Tok | Thoughts Tok | Finish | `cache_n` | `prompt_n` | Tok/s | Wall (ms) | WAN (B) |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 1 | `gemini-3.8-flash` | 14409 | 3346 | 0 | STOP | - | - | - | 32182.3 | 62983 |
| 2 | `gemini-3.8-flash` | 18502 | 3296 | 0 | STOP | - | - | - | 22220.6 | 76540 |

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
  "inspectPreviewMs": 0.263,
  "wireframeTokens": 40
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
  "goldenTestsBootOk": true,
  "headerSpoofBlocked403": true,
  "dryRunFeedbackScrubbedOk": true,
  "auditDetails": [
    "zoneA(const=741,tools=1460,skills=124,design=373,filtered=0)"
  ],
  "solidParityOk": true,
  "ssrRenderOk": true,
  "bilingualCanvasOk": true
}
````

## Repair Turn Diagnostics

- **Excerpt:** createScenarioRuntime() failed: [ERR_TOOL_UNVERIFIED] Tool 'booking.slot.reserve' is unverified: Golden test 'reserves service booking slot and restores state on undo' failed: State asymmetry detected during verifyUndo: pre-state '1e6cabd3f8006cf7ca154ea2c8f67a19590043547cf8147998c239d62e70519f' !== post-undo '75c19a7090b0c34d2c80cbc81d0cbd69cbb45dceb1b50537088e33ce58a96a86'
- Turn 1 Failure: createScenarioRuntime() failed: [ERR_TOOL_UNVERIFIED] Tool 'booking.slot.reserve' is unverified: Golden test 'reserves service booking slot and restores state on undo' failed: State asymmetry detected during verifyUndo: pre-state '1e6cabd3f8006cf7ca154ea2c8f67a19590043547cf8147998c239d62e70519f' !== post-undo '75c19a7090b0c34d2c80cbc81d0cbd69cbb45dceb1b50537088e33ce58a96a86'

## Generated `src/scenario.tsx`

````tsx
import {
  z,
  pii,
  defineTool,
  createRegistry,
  createRuntime,
  InMemoryUndoLedger,
  PiiSessionVault,
  createCanonicalStateHasher,
  createInMemoryBlobUploadPort,
  defineDesignMode,
  definePage,
} from './sdk.js';

export const designMode = defineDesignMode({
  preset: 'warm-editorial',
  surface: 'warm-paper',
  archetype: 'warm-craft',
  icons: { mirrorRtl: true },
  voice: { tone: 'warm', locale: 'ar', fallbackLocale: 'en' },
});

export const uiTarget = definePage({
  id: 'riyadh-service-storefront',
  kind: 'storefront',
  title: { en: 'J-Tech Services', ar: 'خدمات J-Tech' },
  subtitle: { en: 'Sovereign Riyadh Service Portal', ar: 'بوابة خدمات الرياض السيادية' },
  sections: [
    {
      kind: 'hero',
      id: 'storefront-hero',
      headline: { en: 'Book Premier Tech Services', ar: 'حجز الخدمات التقنية المتميزة' },
      subheadline: { en: 'Fast, secure appointment scheduling.', ar: 'جدولة مواعيد سريعة وآمنة وموثوقة.' },
      action: {
        id: 'explore-action',
        label: { en: 'Explore', ar: 'استكشاف' },
        icon: 'arrow-forward',
        intent: 'secondary',
        href: '#services-grid',
      },
      align: 'start',
    },
    {
      kind: 'split-showcase',
      id: 'storefront-showcase',
      title: { en: 'Sovereign Execution', ar: 'تنفيذ سيادي متكامل' },
      body: { en: 'Local appointments with instant audit rollback.', ar: 'مواعيد محلية مع إمكانية التراجع الفوري.' },
      media: { alt: { en: 'Service Center', ar: 'مركز الخدمة' } },
      bullets: [
        { en: 'Single-click reversal', ar: 'تراجع بنقرة واحدة' },
        { en: 'PDPL Article 33 masked', ar: 'حماية خصوصية متوافقة' },
      ],
      mediaSide: 'end',
    },
    {
      kind: 'card-grid',
      id: 'services-grid',
      title: { en: 'Available Services', ar: 'الخدمات المتاحة' },
      columns: 2,
      cards: [
        {
          id: 'card-cutover',
          title: { en: 'VIP Cloud Cutover', ar: 'انتقال سحابي لكبار العملاء' },
          body: { en: 'Guided system migration with dry-run guarantee.', ar: 'انتقال نظام موجه مع ضمان المحاكاة المسبقة.' },
          badge: { en: 'VIP Protected', ar: 'محمي بنظام VIP' },
          price: { en: 'SAR 1,500', ar: '1,500 ر.س' },
          action: { id: 'card-act-cutover', label: { en: 'Select', ar: 'اختيار' }, icon: 'arrow-forward', intent: 'subtle' },
        },
        {
          id: 'card-audit',
          title: { en: 'Security Inspection', ar: 'فحص الأمان والامتثال' },
          body: { en: 'Full architecture audit and verification.', ar: 'تدقيق معماري شامل وتحقق مباشر.' },
          price: { en: 'SAR 850', ar: '850 ر.س' },
          action: { id: 'card-act-audit', label: { en: 'Select', ar: 'اختيار' }, icon: 'arrow-forward', intent: 'subtle' },
        },
      ],
    },
    {
      kind: 'form',
      id: 'booking-form',
      title: { en: 'Book Appointment', ar: 'حجز الموعد' },
      description: { en: 'Provide client details for immediate reservation.', ar: 'أدخل تفاصيل العميل لإتمام الحجز فوراً.' },
      fields: [
        { name: 'serviceId', label: { en: 'Service ID', ar: 'معرف الخدمة' }, type: 'text', required: true },
        { name: 'slotDate', label: { en: 'Slot Date & Time', ar: 'تاريخ ووقت الموعد' }, type: 'text', required: true },
        { name: 'customerName', label: { en: 'Customer Name', ar: 'اسم العميل' }, type: 'text', required: true },
        { name: 'nationalId', label: { en: 'National ID', ar: 'الهوية الوطنية' }, type: 'text', required: true },
        { name: 'phone', label: { en: 'Mobile Phone', ar: 'رقم الجوال' }, type: 'tel', required: true },
        { name: 'notes', label: { en: 'Notes', ar: 'ملاحظات إضافية' }, type: 'textarea' },
      ],
      submitAction: { id: 'submit-booking', label: { en: 'Confirm Reservation', ar: 'تأكيد الحجز' }, intent: 'primary' },
    },
    {
      kind: 'cta-band',
      id: 'storefront-cta',
      headline: { en: 'Need Special Assistance?', ar: 'هل تحتاج إلى مساعدة خاصة؟' },
      body: { en: 'Our sovereign engineering team in Riyadh is on call.', ar: 'فريقنا الهندسي السيادي في الرياض مستعد لخدمتكم.' },
      action: { id: 'cta-contact', label: { en: 'Contact Support', ar: 'التواصل مع الدعم' }, intent: 'secondary' },
    },
    {
      kind: 'footer',
      id: 'storefront-footer',
      brand: { en: 'J-Tech', ar: 'J-Tech' },
      copyright: { en: '© 2025 J-Tech. Sovereign Systems.', ar: '© 2025 J-Tech. جميع الحقوق محفوظة.' },
    },
  ],
});

interface BookingRecord {
  reservationId: string;
  serviceId: string;
  slotDate: string;
  customerName: string;
  nationalId: string;
  phone: string;
  vipCutover: boolean;
  notes?: string;
  status: string;
}

const bookings = new Map<string, BookingRecord>();

export const state = {
  bookings,
  reset: () => {
    bookings.clear();
  },
};

const computeBookingHash = createCanonicalStateHasher<{ serviceId: string; slotDate: string }>({
  snapshotState: (inp) => bookings.get(`${inp.serviceId}#${inp.slotDate}`) ?? null,
});

export const reserveSlotTool = defineTool({
  id: 'booking.slot.reserve',
  version: '1.0.0',
  summary: 'Reserve booking slot',
  summaryAr: 'حجز موعد جديد',
  tags: ['booking', 'appointment', 'حجز'],
  mutates: true,
  outputDescriptor: {
    kind: 'kv',
    title: 'Booking Receipt',
    titleAr: 'إيصال الحجز',
    columns: [
      { key: 'reservationId', label: 'Reservation ID', labelAr: 'رقم الحجز', mono: true },
      { key: 'status', label: 'Status', labelAr: 'الحالة' },
      { key: 'slotDate', label: 'Date', labelAr: 'الموعد' },
      { key: 'nationalId', label: 'National ID', labelAr: 'الهوية', isPii: true, piiCategory: 'saudi_national_id' },
      { key: 'phone', label: 'Mobile', labelAr: 'الجوال', isPii: true, piiCategory: 'phone' },
    ],
  },
  policy: {
    minRole: 'team',
    requireDryRunBeforeExecute: true,
    requiresStepUp: (inp) => Boolean(inp.vipCutover ?? true),
    stepUpReason: 'Cutover attestation',
  },
  input: z.object({
    serviceId: z.string().min(1),
    slotDate: z.string().min(1),
    customerName: z.string().min(1),
    nationalId: pii(z.string().regex(/^[12]\d{9}$/), { category: 'saudi_national_id', redaction: 'mask' }),
    phone: pii(z.string().regex(/^\+?9665\d{8}$/), { category: 'phone', redaction: 'mask' }),
    vipCutover: z.boolean().default(true),
    notes: z.string().optional(),
  }),
  output: z.object({
    reservationId: z.string(),
    serviceId: z.string(),
    slotDate: z.string(),
    customerName: z.string(),
    nationalId: pii(z.string(), { category: 'saudi_national_id', redaction: 'mask' }),
    phone: pii(z.string(), { category: 'phone', redaction: 'mask' }),
    vipCutover: z.boolean(),
    status: z.string(),
  }),
  async dryRun(input, ctx) {
    const key = `${input.serviceId}#${input.slotDate}`;
    const prev = bookings.get(key);
    const preconditionStateHash = await ctx.computeStateHash(input);
    return {
      canExecute: !prev,
      preconditionStateHash,
      affectedRecords: 1,
      diff: {
        before: { status: prev ? prev.status : 'vacant' },
        after: { status: 'reserved', serviceId: input.serviceId, slotDate: input.slotDate },
      },
    };
  },
  async execute(input) {
    const key = `${input.serviceId}#${input.slotDate}`;
    const prev = bookings.get(key);
    const reservationId = `RES-${input.serviceId}-${input.slotDate}`;
    const record: BookingRecord = {
      reservationId,
      serviceId: input.serviceId,
      slotDate: input.slotDate,
      customerName: input.customerName,
      nationalId: input.nationalId,
      phone: input.phone,
      vipCutover: input.vipCutover,
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
      status: 'confirmed',
    };
    bookings.set(key, record);
    return {
      data: {
        reservationId,
        serviceId: input.serviceId,
        slotDate: input.slotDate,
        customerName: input.customerName,
        nationalId: input.nationalId,
        phone: input.phone,
        vipCutover: input.vipCutover,
        status: 'confirmed',
      },
      undoPayload: { key, hadPrev: Boolean(prev), prev },
    };
  },
  async undo(undoPayload) {
    if (!undoPayload.hadPrev) {
      bookings.delete(undoPayload.key);
    } else {
      bookings.set(undoPayload.key, undoPayload.prev!);
    }
  },
  goldenTests: [
    {
      name: 'reserves service booking slot and restores state on undo',
      input: {
        serviceId: 'SRV-VIP-CUTOVER',
        slotDate: '2025-10-15T09:00:00Z',
        customerName: 'Sultan Al-Otaibi',
        nationalId: '1011111111',
        phone: '+966501234567',
        vipCutover: true,
        notes: 'Production VIP Cutover Window',
      },
      expectOutput: (out) => out.status === 'confirmed',
      verifyUndo: true,
      mockPorts: () => ({
        computeStateHash: computeBookingHash,
      }),
    },
  ],
});

export const tools = [reserveSlotTool];
export const primaryToolId = 'booking.slot.reserve';
export const initialValues = {
  serviceId: 'SRV-VIP-CUTOVER',
  slotDate: '2025-11-01T10:00:00Z',
  customerName: 'Turki Al-Saud',
  nationalId: '1098765432',
  phone: '+966509876543',
  vipCutover: true,
  notes: 'Sovereign maintenance slot',
};

export async function createScenarioRuntime(ports?: {
  runtimeDir?: string;
  secret?: string;
  nowMs?: () => number;
}) {
  const registry = await createRegistry({ tools });
  state.reset();

  const ledger = new InMemoryUndoLedger();
  const piiVault = new PiiSessionVault({ sessionSecret: ports?.secret ?? 'scenario-secret-key-1234567890' });
  const blobPort = createInMemoryBlobUploadPort();

  const runtime = createRuntime({
    registry,
    undoLedger: ledger,
    piiVault,
    computeStateHash: computeBookingHash,
    verifyStepUp: async ({ context }) => context.stepUpConfirmed === true,
  });

  return {
    registry,
    runtime,
    ledger,
    piiVault,
    tools,
    initialValues,
    primaryToolId,
    blobPort,
    state,
    taacSlotsMode: designMode,
    udsTools: tools,
    close: async () => {
      state.reset();
    },
  };
}
````
