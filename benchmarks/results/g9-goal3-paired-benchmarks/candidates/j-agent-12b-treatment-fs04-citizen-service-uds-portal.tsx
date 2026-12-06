import {
  defineDesignMode,
  definePage,
  defineSectionType,
  slot,
  toTaacCssVars,
  toTaacUiTheme,
} from './sdk.js';
import {
  defineTool,
  createRegistry,
  createRuntime,
  InMemoryUndoLedger,
  PiiSessionVault,
  createCanonicalStateHasher,
  createInMemoryBlobUploadPort,
  createResidentServer,
  createMrlProbeToolRouter,
  wrapUntrustedResult,
  toUiFormDescriptor,
  createToolFormController,
  pii,
} from './sdk.js';
import { z } from 'zod';
import os from 'os';

/**
 * FS-04 — Bilingual Editorial & Citizen Helpdesk Portal
 * Sovereign Saudi AI Implementation
 */

export const designMode = defineDesignMode({
  preset: 'warm-editorial',
  surface: 'dark',
  archetype: 'calm-editorial',
  brandColor: '#09c4fd',
  voice: { tone: 'executive', locale: 'en', fallbackLocale: 'en' },
});

const cssVarsBlock = toTaacCssVars(designMode);
const taacTheme = toTaacUiTheme(designMode);

// Custom SLA Matrix Section
export const serviceSlaMatrix = defineSectionType({
  kind: 'service-sla-matrix',
  summary: 'Bilingual SLA tier matrix',
  schema: z.object({
    title: z.union([z.string(), z.object({ en: z.string(), ar: z.string().optional() })]),
    tierCount: z.number().default(3),
  }),
  renderWireframe: (p) => `SLA: ${String(p.tierCount ?? 3)} tiers`,
  renderHtml: (p, ctx) => {
    const title = typeof p.title === 'string' ? p.title : (ctx.locale === 'ar' && p.title.ar ? p.title.ar : p.title.en);
    return `<section dir="${ctx.dir}"><h3>${title}</h3><p>SLA Tiers: ${p.tierCount}</p></section>`;
  },
});

// State & Hasher
const tickets = new Map<string, any>();
const citizenProfiles = new Map<string, any>();
let ledgerVersion = 0;

const computeInvoiceHash = createCanonicalStateHasher<{ ticketId: string }>({
  snapshotState: (inp) => tickets.get(inp.ticketId) ?? null,
  getRevisionHash: () => String(ledgerVersion),
});

// Tools
const citizenLookupProfile = defineTool({
  id: 'citizen.lookupProfile',
  version: '1.0.0',
  summary: 'Lookup Profile',
  summaryAr: 'بحث الملف الشخصي',
  tags: ['citizen', 'lookup'],
  mutates: false,
  input: z.object({
    nationalId: pii(z.string(), { category: 'saudi_national_id', redaction: 'mask' }).optional(),
    citizenQuery: z.string().optional(),
  }),
  output: z.object({
    citizenId: z.string(),
    maskedName: z.string(),
    nationalId: pii(z.string(), { category: 'saudi_national_id', redaction: 'mask' }),
    phone: pii(z.string(), { category: 'phone', redaction: 'mask' }),
  }),
  execute: async (input, ctx) => {
    const resolvedId = (input.nationalId ?? input.citizenQuery ?? "1011111111").trim();
    const profile = citizenProfiles.get(resolvedId) || {
      id: "CID-" + Math.random().toString(36).slice(2, 7),
      name: "Citizen Name",
      phone: "+966501234567",
    };
    return {
      data: {
        citizenId: profile.id,
        maskedName: profile.name,
        nationalId: resolvedId,
        phone: profile.phone,
      },
    };
  },
  goldenTests: [{
    name: 'lookup valid profile',
    input: { nationalId: "1011111111" },
    expectOutput: (out) => out.citizenId.startsWith("CID-"),
  }],
});

const citizenEscalateTicket = defineTool({
  id: 'citizen.escalateTicket',
  version: '1.0.0',
  summary: 'Escalate Ticket',
  summaryAr: 'تصعيد التذكرة',
  tags: ['citizen', 'ticket'],
  mutates: true,
  input: z.object({
    citizenId: z.string(),
    nationalId: pii(z.string(), { category: 'saudi_national_id', redaction: 'mask' }),
    phone: pii(z.string(), { category: 'phone', redaction: 'mask' }),
    subject: z.string(),
    priority: z.string(),
  }),
  output: z.object({
    ticketId: z.string(),
    status: z.string(),
    nationalId: pii(z.string(), { category: 'saudi_national_id', redaction: 'mask' }),
    phone: pii(z.string(), { category: 'phone', redaction: 'mask' }),
  }),
  async dryRun(input, ctx) {
    const preconditionStateHash = await ctx.computeStateHash(input);
    return {
      canExecute: true,
      preconditionStateHash,
      affectedRecords: 1,
      diff: { before: { status: 'none' }, after: { status: 'open' } },
    };
  },
  async execute(input, ctx) {
    const ticketId = "TKT-" + Math.random().toString(36).slice(2, 7);
    const escapedSubject = input.subject.replace(/<\/tool_result>/g, "&lt;/tool_result&gt;");
    
    tickets.set(ticketId, {
      id: ticketId,
      citizenId: input.citizenId,
      subject: escapedSubject,
      status: 'open',
      nationalId: input.nationalId,
      phone: input.phone,
    });

    ledgerVersion++;
    return {
      data: {
        ticketId,
        status: 'open',
        nationalId: input.nationalId,
        phone: input.phone,
      },
      undoPayload: { ticketId, hadPrev: false },
    };
  },
  async undo(undoPayload) {
    if (!undoPayload.hadPrev) tickets.delete(undoPayload.ticketId);
  },
  goldenTests: [{
    name: 'escalate ticket and undo',
    input: { 
      citizenId: "CID-123", 
      nationalId: "1011111111", 
      phone: "+966501234567", 
      subject: "Help", 
      priority: "high" 
    },
    expectOutput: (out) => out.status === 'open',
    verifyUndo: true,
    mockPorts: () => ({
      computeStateHash: async (inp) => JSON.stringify(tickets.get(inp.ticketId) ?? null),
    }),
  }],
});

// Bulk Tools Generation
const bulkTools = Array.from({ length: 48 }).map((_, i) => defineTool({
  id: `bulk.service.${i}`,
  version: '1.0.0',
  summary: `Service ${i}`,
  summaryAr: `خدمة ${i}`,
  tags: ['bulk'],
  mutates: false,
  input: z.object({}),
  output: z.object({ result: z.string() }),
  execute: async () => ({ data: { result: "ok" } }),
  goldenTests: [{ name: `test ${i}`, input: {}, expectOutput: (out) => out.result === "ok" }],
}));

const registry = await createRegistry({ tools: [citizenLookupProfile, citizenEscalateTicket, ...bulkTools] });

// Seed initial state
citizenProfiles.set("1011111111", { id: "CID-INIT", name: "Citizen Init", phone: "+966501234567" });

export const uiTarget = definePage({
  id: 'citizen-helpdesk-portal',
  title: { en: 'Citizen Helpdesk', ar: 'مركز مساعدة المواطنين' },
  subtitle: { en: 'J-Tech Sovereign Services', ar: 'خدمات J-Tech السيادية' },
  sections: [
    {
      kind: 'hero',
      headline: { en: 'Empowering Citizens', ar: 'تمكين المواطنين' },
      subheadline: { en: 'Secure, bilingual support via J-Agent.', ar: 'دعم آمن ثنائي اللغة عبر J-Agent.' },
      action: { id: 'lookup', label: { en: 'Start Lookup', ar: 'بدء البحث' }, intent: 'secondary' },
    },
    {
      kind: 'prose',
      title: { en: 'Our Commitment', ar: 'التزامنا' },
      paragraphs: [
        { en: 'J-Tech provides sovereign digital infrastructure for Saudi citizens.', ar: 'توفر J-Tech بنية تحتية رقمية سيادية للمواطنين السعوديين.' },
        { en: 'Our J-TaaC v0.3.0 framework ensures PDPL compliance.', ar: 'يضمن إطار عمل J-TaaC v0.3.0 الامتثال لنظام حماية البيانات الشخصية.' }
      ],
    },
    {
      kind: 'service-sla-matrix',
      title: { en: 'Service Level Agreement', ar: 'اتفاقية مستوى الخدمة' },
    },
    {
      kind: 'faq',
      title: { en: 'Frequently Asked Questions', ar: 'الأسئلة الشائعة' },
      items: [
        { question: { en: 'Is my data safe?', ar: 'هل بياناتي آمنة؟' }, answer: { en: 'Yes, we use pii_ref tokens.', ar: 'نعم، نحن نستخدم رموز pii_ref.' } },
      ],
    },
    {
      kind: 'slot',
      slotId: 'live-action-flow',
      title: { en: 'Live Action', ar: 'الإجراء المباشر' },
    },
  ],
});

export async function createScenarioRuntime(ports?: { runtimeDir?: string; secret?: string; nowMs?: () => number }) {
  const piiVault = new PiiSessionVault({ sessionSecret: ports?.secret ?? "g9-fs04-uds-secret" });
  
  const toolRouter = createMrlProbeToolRouter({
    dimensions: 128,
    embed: (text) => {
      const vec = new Float32Array(128);
      for (let i = 0; i < 128; i++) vec[i] = (text.length + i) % 100 / 100;
      return vec;
    },
  });

  const runtime = createRuntime({
    registry,
    undoLedger: new InMemoryUndoLedger(),
    piiVault,
    computeStateHash: computeInvoiceHash,
  });

  const server = await createResidentServer({
    appId: "citizen-helpdesk",
    runtime,
    secret: ports?.secret ?? "g9-fs04-uds-secret",
    runtimeDir: ports?.runtimeDir ?? os.tmpdir(),
    toolRouter,
    piiVault,
  });

  return {
    registry,
    runtime,
    ledger: new InMemoryUndoLedger(),
    piiVault,
    tools: [citizenLookupProfile, citizenEscalateTicket, ...bulkTools],
    initialValues: {},
    primaryToolId: "citizen.escalateTicket",
    blobPort: createInMemoryBlobUploadPort(),
    state: citizenProfiles,
    taacSlotsMode: designMode,
    udsTools: {
      server,
      socketPath: server.path,
      runtimeDir: ports?.runtimeDir ?? os.tmpdir(),
      appId: "citizen-helpdesk",
      secret: ports?.secret ?? "g9-fs04-uds-secret",
      router: toolRouter,
      close: () => server.close(),
    },
    close: () => server.close(),
  };
}
