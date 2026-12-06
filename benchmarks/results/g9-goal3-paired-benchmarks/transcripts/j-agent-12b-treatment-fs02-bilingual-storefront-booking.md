# G9 Goal 3 Transcript — `j-agent-12b` · `treatment` · `fs02-bilingual-storefront-booking`

- **Run ID:** `g9-j-agent-12b-treatment-fs-02-1795067230910`
- **Timestamp:** `2026-11-19T05:47:10.910Z`
- **Scenario:** FS-02 — Bilingual Consumer Storefront & Service Booking Portal
- **Model:** `j-star-12b (google/gemma-4-12b-it)`
- **Status:** **`PASS`**
- **GPU Device:** `Vulkan1` (Offloaded Layers: `48/49`)
- **WAN Egress:** `0 B`
- **Vendor Compute COGS:** `$0.00`
- **GGUF SHA-256:** `8ee0e717b6a1a615134e9c0d23a09bbf4699179fa4777857fb7b87f348abbd0d`

## Prompt & Telemetry Summary

- **Prompt Tokens:** `32558`
- **Upfront Guide Tokens:** `1273`
- **Output Tokens:** `3226`
- **Non-Blank LoC:** `239`
- **Compile Pass@1:** `false`
- **Runtime Pass@1:** `false`
- **Repaired Pass:** `true` (Repair Turns Used: `1`)
- **DOM Score:** `12/12 (100%)`
- **Operational Score:** `11/11 (100%)`
- **Rubric Score:** `100%`
- **Total Wall Time:** `331238.1 ms`

### Per-Turn Generation Telemetry

| Turn | Model | Prompt Tok | Output Tok | Thoughts Tok | Finish | `cache_n` | `prompt_n` | Tok/s | Wall (ms) | WAN (B) |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 1 | `j-star-12b (google/gemma-4-12b-it)` | 14501 | 3220 | 0 | stop | 0 | 14501 | 21.7 | 173078.3 | 0 |
| 2 | `j-star-12b (google/gemma-4-12b-it)` | 18057 | 3226 | 0 | stop | 14496 | 3561 | 21.56 | 158159.9 | 0 |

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
  "inspectPreviewMs": 0.359,
  "wireframeTokens": 39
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
  "zoneATokens": 2714,
  "zoneAInvariant": true,
  "filteredCatalogTokens": 0,
  "udsMode0660Ok": true,
  "abortSignalOk": true,
  "streamingProgressOk": true,
  "goldenTestsBootOk": true,
  "headerSpoofBlocked403": true,
  "dryRunFeedbackScrubbedOk": true,
  "auditDetails": [
    "zoneA(const=741,tools=1460,skills=124,design=389,filtered=0)"
  ],
  "solidParityOk": true,
  "ssrRenderOk": true,
  "bilingualCanvasOk": true
}
````

## Repair Turn Diagnostics

- **Excerpt:** src/__eval_2006549_mwn4s9g5_29.tsx(253,15): error TS2304: Cannot find name 'getZoneACatalog'.
Code context:
  252 |     taacSlotsMode: designMode,
> 253 |     udsTools: getZoneACatalog(registry),
  254 |     close: () => {},
- Turn 1 Failure: src/__eval_2006549_mwn4s9g5_29.tsx(253,15): error TS2304: Cannot find name 'getZoneACatalog'.
Code context:
  252 |     taacSlotsMode: designMode,
> 253 |     udsTools: getZoneACatalog(registry),
  254 |     close: () => {},

## Generated `src/scenario.tsx`

````tsx
import {
  defineDesignMode,
  definePage,
  z,
  pii,
  blobField,
  defineTool,
  createRegistry,
  createRuntime,
  InMemoryUndoLedger,
  PiiSessionVault,
  createCanonicalStateHasher,
  computeDryRunFieldChanges,
  compileDryRunFeedback,
  createInMemoryBlobUploadPort,
  toTaacCssVars,
  toTaacUiTheme,
  getZoneACatalog,
} from './sdk.js';

/**
 * FS-02 — Bilingual Consumer Storefront & Service Booking Portal
 * J-TaaC v0.3.0 + J-Design v0.2.0 Treatment
 */

export const designMode = defineDesignMode({
  preset: 'warm-editorial',
  surface: 'dark',
  archetype: 'warm-craft',
  brandColor: '#09c4fd',
  voice: { tone: 'warm', locale: 'en', fallbackLocale: 'en' },
});

const cssVarsBlock = toTaacCssVars(designMode);
const taacTheme = toTaacUiTheme(designMode);

// Domain State
const bookings = new Map<string, any>();
let ledgerVersion = 0;

const computeBookingHash = createCanonicalStateHasher<{ bookingId: string }>({
  snapshotState: (inp) => bookings.get(inp.bookingId) ?? null,
  getRevisionHash: () => String(ledgerVersion),
});

export const bookingSlotReserveTool = defineTool({
  id: 'booking.slot.reserve',
  version: '1.0.0',
  summary: 'Reserve booking',
  summaryAr: 'حجز موعد',
  tags: ['booking', 'reservation', 'حجز'],
  outputDescriptor: {
    kind: 'kv',
    title: 'Booking Confirmation',
    titleAr: 'تأكيد الحجز',
    columns: [
      { key: 'bookingId', label: 'Booking ID', labelAr: 'رقم الحجز', mono: true },
      { key: 'status', label: 'Status', labelAr: 'الحالة' },
      { key: 'customerName', label: 'Customer', labelAr: 'العميل' },
    ],
  },
  mutates: true,
  policy: {
    minRole: 'team',
    requireDryRunBeforeExecute: true,
    requiresStepUp: (inp) => Boolean(inp.vipCutover),
    stepUpReason: 'Cutover attestation',
  },
  input: z.object({
    bookingId: z.string(),
    slotDate: z.string().min(1), // ISO-8601
    customerName: z.string().min(1),
    nationalId: pii(z.string().regex(/^[12]\d{9}$/), { category: 'saudi_national_id', redaction: 'mask' }),
    phone: pii(z.string().regex(/^\+?9665\d{8}$/), { category: 'phone', redaction: 'mask' }),
    vipCutover: z.boolean().default(true),
    notes: z.string().optional(),
  }),
  output: z.object({
    bookingId: z.string(),
    status: z.string(),
    customerName: z.string(),
    nationalId: pii(z.string(), { category: 'saudi_national_id', redaction: 'mask' }),
  }),
  async dryRun(input, ctx) {
    const current = bookings.get(input.bookingId);
    const preconditionStateHash = await ctx.computeStateHash(input);
    return {
      canExecute: current?.status !== 'confirmed',
      preconditionStateHash,
      affectedRecords: 1,
      diff: {
        before: { status: current?.status ?? 'missing' },
        after: { status: 'confirmed' },
      },
    };
  },
  async execute(input, ctx) {
    const prev = bookings.get(input.bookingId);
    const next = {
      ...input,
      bookingId: input.bookingId,
      status: 'confirmed',
      timestamp: new Date().toISOString(),
    };
    bookings.set(input.bookingId, next);
    ledgerVersion++;
    return {
      data: {
        bookingId: next.bookingId,
        status: next.status,
        customerName: next.customerName,
        nationalId: next.nationalId,
      },
      undoPayload: {
        bookingId: input.bookingId,
        hadPrev: Boolean(prev),
        prev,
      },
    };
  },
  async undo(undoPayload) {
    if (!undoPayload.hadPrev) {
      bookings.delete(undoPayload.bookingId);
    } else {
      bookings.set(undoPayload.bookingId, undoPayload.prev);
    }
  },
  goldenTests: [
    {
      name: 'reserve booking and undo',
      input: {
        bookingId: 'BK-999',
        slotDate: '2024-12-01T10:00:00Z',
        customerName: 'Ahmed Al-Saud',
        nationalId: '1234567890',
        phone: '+966501234567',
        vipCutover: false,
      },
      expectOutput: (out) => out.status === 'confirmed',
      verifyUndo: true,
      mockPorts: () => ({
        computeStateHash: async (inp) => JSON.stringify(bookings.get(inp.bookingId) ?? null),
      }),
    },
  ],
});

export const tools = [bookingSlotReserveTool];

export const uiTarget = definePage({
  id: 'fs-02-storefront',
  title: { en: 'J-Tech Services', ar: 'خدمات J-Tech' },
  subtitle: { en: 'Premium Riyadh Bookings', ar: 'حجوزات الرياض المميزة' },
  sections: [
    {
      kind: 'hero',
      eyebrow: { en: 'Premium Experience', ar: 'تجربة مميزة' },
      headline: { en: 'Book Your Riyadh Service', ar: 'احجز خدمتك في الرياض' },
      subheadline: { en: 'Seamless booking with J-Tech sovereign standards.', ar: 'حجز سلس بمعايير J-Tech السيادية.' },
      action: { id: 'hero-cta', label: { en: 'Explore Services', ar: 'استكشف الخدمات' }, intent: 'secondary', icon: 'arrow-forward' },
      media: { alt: { en: 'Service Preview', ar: 'معاينة الخدمة' }, aspect: '16/9' },
      align: 'center',
    },
    {
      kind: 'split-showcase',
      eyebrow: { en: 'Why Choose Us', ar: 'لماذا تختارنا' },
      title: { en: 'Sovereign Reliability', ar: 'موثوقية سيادية' },
      body: { en: 'J-Agent powered booking ensures PDPL compliance and secure transactions.', ar: 'يضمن الحجز المدعوم من J-Agent الامتثال لـ PDPL والمعاملات الآمنة.' },
      bullets: [
        { en: '100% Local Data', ar: 'بيانات محلية 100%' },
        { en: 'Secure PII Masking', ar: 'قناع PII آمن' },
      ],
      media: { alt: { en: 'Security Shield', ar: 'درع الأمان' }, aspect: '4/3' },
      mediaSide: 'start',
    },
    {
      kind: 'card-grid',
      title: { en: 'Our Services', ar: 'خدماتنا' },
      columns: 3,
      cards: [
        {
          title: { en: 'VIP Concierge', ar: 'كونسيرج VIP' },
          body: { en: 'Exclusive priority booking.', ar: 'حجز أولوية حصري.' },
          action: { id: 'card-1', label: { en: 'Book Now', ar: 'احجز الآن' }, intent: 'secondary', icon: 'arrow-forward' },
        },
        {
          title: { en: 'Standard Care', ar: 'الرعاية القياسية' },
          body: { en: 'Reliable daily services.', ar: 'خدمات يومية موثوقة.' },
          action: { id: 'card-2', label: { en: 'Book Now', ar: 'احجز الآن' }, intent: 'secondary', icon: 'arrow-forward' },
        },
      ],
    },
    {
      kind: 'cta-band',
      headline: { en: 'Ready to Start?', ar: 'هل أنت مستعد للبدء؟' },
      body: { en: 'Join J-Tech users today.', ar: 'انضم إلى مستخدمي J-Tech اليوم.' },
      action: { id: 'cta-band-action', label: { en: 'Get Started', ar: 'ابدأ الآن' }, intent: 'secondary', icon: 'arrow-forward' },
    },
    {
      kind: 'form',
      title: { en: 'Reserve Your Slot', ar: 'احجز موعدك' },
      description: { en: 'Complete the form below to secure your appointment.', ar: 'أكمل النموذج أدناه لتأمين موعدك.' },
      fields: [
        { name: 'bookingId', label: { en: 'Reference ID', ar: 'رقم المرجع' }, type: 'text', required: true },
        { name: 'slotDate', label: { en: 'Date & Time', ar: 'التاريخ والوقت' }, type: 'date', required: true, placeholder: { en: 'YYYY-MM-DDTHH:mm:ssZ', ar: 'التاريخ والوقت' } },
        { name: 'customerName', label: { en: 'Full Name', ar: 'الاسم الكامل' }, type: 'text', required: true },
        { name: 'nationalId', label: { en: 'National ID', ar: 'الهوية الوطنية' }, type: 'text', required: true },
        { name: 'phone', label: { en: 'Mobile Number', ar: 'رقم الجوال' }, type: 'tel', required: true, placeholder: { en: '+9665XXXXXXXX', ar: '+9665XXXXXXXX' } },
        { name: 'vipCutover', label: { en: 'VIP Cutover', ar: 'تحويل VIP' }, type: 'checkbox', required: false },
        { name: 'notes', label: { en: 'Additional Notes', ar: 'ملاحظات إضافية' }, type: 'textarea', required: false },
      ],
      submitAction: { id: 'form-submit', label: { en: 'Confirm Reservation', ar: 'تأكيد الحجز' }, intent: 'primary' },
    },
    {
      kind: 'footer',
      brand: { en: 'J-Tech Sovereign', ar: 'J-Tech السيادي' },
      copyright: { en: '© 2024 J-Tech. All rights reserved.', ar: '© 2024 J-Tech. جميع الحقوق محفوظة.' },
    },
  ],
});

export async function createScenarioRuntime(ports?: { runtimeDir?: string; secret?: string; nowMs?: () => number }) {
  const registry = await createRegistry({ tools });
  const ledger = new InMemoryUndoLedger();
  const piiVault = new PiiSessionVault({ sessionSecret: ports?.secret ?? 'sovereign-default-secret' });
  
  const runtime = createRuntime({
    registry,
    undoLedger: ledger,
    piiVault,
    computeStateHash: computeBookingHash,
  });

  // Reset state after registry boot
  bookings.clear();
  ledgerVersion = 0;

  return {
    registry,
    runtime,
    ledger,
    piiVault,
    tools,
    initialValues: {
      bookingId: 'BK-000',
      customerName: 'Guest',
      phone: '+966500000000',
      nationalId: '1234567890',
    },
    primaryToolId: 'booking.slot.reserve',
    blobPort: createInMemoryBlobUploadPort(),
    state: bookings,
    taacSlotsMode: designMode,
    udsTools: getZoneACatalog(registry),
    close: () => {},
  };
}
````
