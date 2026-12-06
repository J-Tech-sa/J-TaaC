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
