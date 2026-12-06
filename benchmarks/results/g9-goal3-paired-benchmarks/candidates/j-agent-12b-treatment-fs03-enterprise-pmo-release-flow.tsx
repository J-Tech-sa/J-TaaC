import {
  defineDesignMode,
  defineFlow,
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
} from './sdk.js';

/**
 * FS-03 — 3-Step Enterprise PMO Sprint Release Flow
 * J-Tech Sovereign Intelligence | J-Agent
 */

export const designMode = defineDesignMode({
  preset: 'j-tech',
  surface: 'dark',
  archetype: 'executive-ops',
  brandColor: '#09c4fd',
  voice: { tone: 'executive', locale: 'en', fallbackLocale: 'en' },
});

const cssVarsBlock = toTaacCssVars(designMode);
const taacTheme = toTaacUiTheme(designMode);

// Domain State
const branchState = new Map<string, any>();
let ledgerVersion = 0;

const computeInvoiceHash = createCanonicalStateHasher<{ releaseId: string }>({
  snapshotState: (inp) => branchState.get(inp.releaseId) ?? null,
  getRevisionHash: () => String(ledgerVersion),
});

// --- Tools ---

export const pmoFreezeBranch = defineTool({
  id: 'pmo.freezeBranch',
  version: '1.0.0',
  summary: 'Freeze branch',
  summaryAr: 'تجميد الفرع',
  tags: ['pmo', 'release'],
  mutates: true,
  policy: {
    minRole: 'team',
    requireDryRunBeforeExecute: true,
  },
  input: z.object({
    releaseId: z.string(),
    branchName: z.string(),
    targetEnv: z.enum(['staging', 'production']),
    ownerPhone: pii(z.string().regex(/^\+?9665\d{8}$/), { category: 'phone', redaction: 'mask' }),
  }),
  output: z.object({
    releaseId: z.string(),
    status: z.string(),
    branchName: z.string(),
  }),
  async dryRun(input, ctx) {
    const current = branchState.get(input.releaseId);
    const preconditionStateHash = await ctx.computeStateHash(input);
    return {
      canExecute: current?.status !== 'frozen',
      preconditionStateHash,
      affectedRecords: 1,
      diff: { before: { status: current?.status ?? 'none' }, after: { status: 'frozen' } },
    };
  },
  async execute(input, ctx) {
    if (ctx.signal?.aborted) throw new Error('Aborted');
    await ctx.reportProgress?.({ step: 'freeze', current: 1, total: 3, percent: 33, message: 'Freezing branch' });
    
    const prev = branchState.get(input.releaseId);
    const next = { releaseId: input.releaseId, status: 'frozen', branchName: input.branchName, env: input.targetEnv };
    branchState.set(input.releaseId, next);
    ledgerVersion++;
    
    return {
      data: { releaseId: input.releaseId, status: 'frozen', branchName: input.branchName },
      undoPayload: { releaseId: input.releaseId, hadPrev: Boolean(prev), prev },
    };
  },
  async undo(undoPayload) {
    if (!undoPayload.hadPrev) branchState.delete(undoPayload.releaseId);
    else branchState.set(undoPayload.releaseId, undoPayload.prev);
  },
  goldenTests: [{
    name: 'freeze branch and undo',
    input: { releaseId: 'REL-001', branchName: 'main', targetEnv: 'staging', ownerPhone: '+966501234567' },
    expectOutput: (out) => out.status === 'frozen',
    verifyUndo: true,
    mockPorts: () => ({ computeStateHash: async (inp) => JSON.stringify(branchState.get(inp.releaseId) ?? null) }),
  }],
});

export const pmoPublishArtifact = defineTool({
  id: 'pmo.publishArtifact',
  version: '1.0.0',
  summary: 'Publish artifact',
  summaryAr: 'نشر الأصول',
  tags: ['pmo', 'release'],
  mutates: true,
  policy: { minRole: 'team', requireDryRunBeforeExecute: true },
  input: z.object({ releaseId: z.string() }),
  output: z.object({ releaseId: z.string(), status: z.string() }),
  async dryRun(input, ctx) {
    const current = branchState.get(input.releaseId);
    const preconditionStateHash = await ctx.computeStateHash(input);
    return {
      canExecute: current?.status === 'frozen',
      preconditionStateHash,
      affectedRecords: 1,
      diff: { before: { status: current?.status }, after: { status: 'published' } },
    };
  },
  async execute(input, ctx) {
    if (ctx.signal?.aborted) throw new Error('Aborted');
    await ctx.reportProgress?.({ step: 'publish', current: 2, total: 3, percent: 66, message: 'Publishing artifact' });
    
    const prev = branchState.get(input.releaseId);
    const next = { ...prev, status: 'published' };
    branchState.set(input.releaseId, next);
    ledgerVersion++;
    
    return {
      data: { releaseId: input.releaseId, status: 'published' },
      undoPayload: { releaseId: input.releaseId, hadPrev: Boolean(prev), prev },
    };
  },
  async undo(undoPayload) {
    if (!undoPayload.hadPrev) branchState.delete(undoPayload.releaseId);
    else branchState.set(undoPayload.releaseId, undoPayload.prev);
  },
  goldenTests: [{
    name: 'publish artifact and undo',
    input: { releaseId: 'REL-001' },
    expectOutput: (out) => out.status === 'published',
    verifyUndo: true,
    mockPorts: () => ({ computeStateHash: async (inp) => JSON.stringify(branchState.get(inp.releaseId) ?? null) }),
  }],
});

export const pmoPromoteRelease = defineTool({
  id: 'pmo.promoteRelease',
  version: '1.0.0',
  summary: 'Promote release',
  summaryAr: 'ترقية الإصدار',
  tags: ['pmo', 'release'],
  mutates: true,
  policy: { minRole: 'team', requireDryRunBeforeExecute: true },
  input: z.object({ releaseId: z.string(), simulateStep3Failure: z.boolean().optional() }),
  output: z.object({ releaseId: z.string(), status: z.string() }),
  async dryRun(input, ctx) {
    const current = branchState.get(input.releaseId);
    const preconditionStateHash = await ctx.computeStateHash(input);
    return {
      canExecute: current?.status === 'published',
      preconditionStateHash,
      affectedRecords: 1,
      diff: { before: { status: current?.status }, after: { status: 'promoted' } },
    };
  },
  async execute(input, ctx) {
    if (ctx.signal?.aborted) throw new Error('Aborted');
    await ctx.reportProgress?.({ step: 'promote', current: 3, total: 3, percent: 100, message: 'Promoting release' });
    
    if (input.simulateStep3Failure) throw new Error('Simulated Step 3 Failure');

    const prev = branchState.get(input.releaseId);
    const next = { ...prev, status: 'promoted' };
    branchState.set(input.releaseId, next);
    ledgerVersion++;
    
    return {
      data: { releaseId: input.releaseId, status: 'promoted' },
      undoPayload: { releaseId: input.releaseId, hadPrev: Boolean(prev), prev },
    };
  },
  async undo(undoPayload) {
    if (!undoPayload.hadPrev) branchState.delete(undoPayload.releaseId);
    else branchState.set(undoPayload.releaseId, undoPayload.prev);
  },
  goldenTests: [{
    name: 'promote release and undo',
    input: { releaseId: 'REL-001', simulateStep3Failure: false },
    expectOutput: (out) => out.status === 'promoted',
    verifyUndo: true,
    mockPorts: () => ({ computeStateHash: async (inp) => JSON.stringify(branchState.get(inp.releaseId) ?? null) }),
  }],
});

export const tools = [pmoFreezeBranch, pmoPublishArtifact, pmoPromoteRelease];

export const uiTarget = defineFlow({
  id: 'pmo-sprint-release-flow',
  title: { en: 'PMO Sprint Release', ar: 'إصدار دورة عمل PMO' },
  steps: [
    {
      id: 'step-freeze',
      title: { en: 'Freeze Branch', ar: 'تجميد الفرع' },
      sections: [
        { kind: 'notice', title: { en: 'Action Required', ar: 'إجراء مطلوب' }, body: { en: 'Freeze the branch to start release.', ar: 'قم بتجميد الفرع لبدء الإصدار.' }, tone: 'info' },
        { kind: 'summary', title: { en: 'Status', ar: 'الحالة' }, items: [{ label: { en: 'Current', ar: 'الحالي' }, value: 'Pending' }] },
        { kind: 'timeline', title: { en: 'Timeline', ar: 'الجدول الزمني' }, events: [{ title: { en: 'Freeze', ar: 'تجميد' }, status: 'pending' }] },
        { kind: 'table', title: { en: 'Branch Details', ar: 'تفاصيل الفرع' }, columns: [{ key: 'name', label: { en: 'Name', ar: 'الاسم' } }], rows: [{ name: 'main' }] },
      ],
      primaryAction: { id: 'freeze', label: { en: 'Freeze Branch', ar: 'تجميد الفرع' }, intent: 'primary' },
    },
    {
      id: 'step-publish',
      title: { en: 'Publish Artifact', ar: 'نشر الأصول' },
      sections: [
        { kind: 'notice', title: { en: 'Publishing', ar: 'النشر' }, body: { en: 'Publishing artifacts to the repository.', ar: 'نشر الأصول في المستودع.' }, tone: 'info' },
        { kind: 'summary', title: { en: 'Progress', ar: 'التقدم' }, items: [{ label: { en: 'Completion', ar: 'الإكمال' }, value: '66%' }] },
        { kind: 'timeline', title: { en: 'Timeline', ar: 'الجدول الزمني' }, events: [{ title: { en: 'Publish', ar: 'نشر' }, status: 'active' }] },
        { kind: 'table', title: { en: 'Artifacts', ar: 'الأصول' }, columns: [{ key: 'id', label: { en: 'ID', ar: 'المعرف' } }], rows: [{ id: 'art-01' }] },
      ],
      primaryAction: { id: 'publish', label: { en: 'Publish Artifact', ar: 'نشر الأصول' }, intent: 'primary' },
    },
    {
      id: 'step-promote',
      title: { en: 'Promote Release', ar: 'ترقية الإصدار' },
      sections: [
        { kind: 'notice', title: { en: 'Final Step', ar: 'الخطوة النهائية' }, body: { en: 'Promoting to production environment.', ar: 'الترقية إلى بيئة الإنتاج.' }, tone: 'warning' },
        { kind: 'summary', title: { en: 'Final Check', ar: 'الفحص النهائي' }, items: [{ label: { en: 'Ready', ar: 'جاهز' }, value: 'Ready' }] },
        { kind: 'timeline', title: { en: 'Timeline', ar: 'الجدول الزمني' }, events: [{ title: { en: 'Promote', ar: 'ترقية' }, status: 'active' }] },
        { kind: 'table', title: { en: 'Environments', ar: 'البيئات' }, columns: [{ key: 'env', label: { en: 'Env', ar: 'البيئة' } }], rows: [{ env: 'production' }] },
      ],
      primaryAction: { id: 'promote', label: { en: 'Promote Release', ar: 'ترقية الإصدار' }, intent: 'primary' },
    },
  ],
});

export async function createScenarioRuntime(ports?: { runtimeDir?: string; secret?: string; nowMs?: () => number }) {
  const ledger = new InMemoryUndoLedger();
  const piiVault = new PiiSessionVault({ sessionSecret: ports?.secret ?? 'default-secret' });
  
  const registry = await createRegistry({ tools });
  
  // Reset state after boot-time golden tests
  branchState.clear();
  ledgerVersion = 0;

  const runtime = createRuntime({
    registry,
    undoLedger: ledger,
    piiVault,
    computeStateHash: computeInvoiceHash,
  });

  const initialValues = {
    releaseId: 'REL-001',
    branchName: 'main',
    targetEnv: 'production',
    ownerPhone: '+966501234567',
    simulateStep3Failure: false,
  };

  return {
    registry,
    runtime,
    ledger,
    piiVault,
    tools,
    initialValues,
    primaryToolId: 'pmo.freezeBranch',
    blobPort: createInMemoryBlobUploadPort(),
    state: branchState,
    taacSlotsMode: designMode,
    udsTools: [],
    close: () => {},
  };
}
