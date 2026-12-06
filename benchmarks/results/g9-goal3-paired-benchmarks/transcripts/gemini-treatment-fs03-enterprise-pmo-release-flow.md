# G9 Goal 3 Transcript — `gemini` · `treatment` · `fs03-enterprise-pmo-release-flow`

- **Run ID:** `g9-gemini-treatment-fs-03-1795066069073`
- **Timestamp:** `2026-11-19T05:27:49.073Z`
- **Scenario:** FS-03 — 3-Step Enterprise PMO Sprint Release Flow
- **Model:** `gemini-3.8-flash`
- **Status:** **`PASS`**
- **GPU Device:** `cloud` (Offloaded Layers: `0/0`)
- **WAN Egress:** `60309 B`
- **Vendor Compute COGS:** `cloud-metered`

## Prompt & Telemetry Summary

- **Prompt Tokens:** `13276`
- **Upfront Guide Tokens:** `1273`
- **Output Tokens:** `3883`
- **Non-Blank LoC:** `359`
- **Compile Pass@1:** `true`
- **Runtime Pass@1:** `true`
- **Repaired Pass:** `true` (Repair Turns Used: `0`)
- **DOM Score:** `12/12 (100%)`
- **Operational Score:** `12/12 (100%)`
- **Rubric Score:** `100%`
- **Total Wall Time:** `26542.2 ms`

### Per-Turn Generation Telemetry

| Turn | Model | Prompt Tok | Output Tok | Thoughts Tok | Finish | `cache_n` | `prompt_n` | Tok/s | Wall (ms) | WAN (B) |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 1 | `gemini-3.8-flash` | 13276 | 3883 | 0 | STOP | - | - | - | 26542.2 | 60309 |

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
  "inspectPreviewMs": 0.293,
  "wireframeTokens": 51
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
  defineFlow,
} from './sdk.js';

export const designMode = defineDesignMode({
  preset: 'j-tech',
  surface: 'dark',
  archetype: 'executive-ops',
  brandColor: '#09c4fd',
  voice: { tone: 'executive', locale: 'en', fallbackLocale: 'en' },
});

export const uiTarget = defineFlow({
  id: 'pmo-sprint-release',
  title: { en: 'PMO Sprint Release', ar: 'إطلاق إصدار PMO' },
  subtitle: { en: 'Release pipeline', ar: 'مسار اعتماد الإصدار' },
  steps: [
    {
      id: 'step-freeze',
      title: { en: 'Freeze Branch', ar: 'تجميد الفرع' },
      sections: [
        {
          kind: 'notice',
          tone: 'info',
          title: { en: 'Step 1: Lock Source', ar: 'الخطوة 1: قفل المصدر' },
          body: { en: 'Freezes branch prior to artifact build.', ar: 'تجميد الفرع قبل بناء الحزمة.' },
        },
        {
          kind: 'summary',
          title: { en: 'Parameters', ar: 'المحددات' },
          items: [
            { label: { en: 'Target', ar: 'الوجهة' }, value: { en: 'Production', ar: 'الإنتاج' } },
            { label: { en: 'Status', ar: 'الحالة' }, value: { en: 'Pending', ar: 'قيد الانتظار' } },
          ],
        },
      ],
      primaryAction: { id: 'act-freeze', label: { en: 'Freeze and Proceed', ar: 'تجميد ومتابعة' }, intent: 'primary' },
    },
    {
      id: 'step-publish',
      title: { en: 'Publish Artifact', ar: 'نشر الحزمة' },
      sections: [
        {
          kind: 'timeline',
          title: { en: 'Build Milestones', ar: 'مراحل البناء' },
          events: [
            { id: 'ev-1', title: { en: 'Branch Locked', ar: 'تم تجميد الفرع' }, status: 'done' },
            { id: 'ev-2', title: { en: 'Building Image', ar: 'بناء الصورة' }, status: 'active' },
          ],
        },
      ],
      primaryAction: { id: 'act-publish', label: { en: 'Publish Artifact', ar: 'نشر الحزمة' }, intent: 'primary' },
    },
    {
      id: 'step-promote',
      title: { en: 'Promote Release', ar: 'ترقية الإصدار' },
      sections: [
        {
          kind: 'table',
          title: { en: 'Release Verification', ar: 'التحقق من الإصدار' },
          columns: [
            { key: 'item', label: { en: 'Gate', ar: 'البوابة' } },
            { key: 'status', label: { en: 'Result', ar: 'النتيجة' } },
          ],
          rows: [
            { item: { en: 'Integration Tests', ar: 'فحوص التكامل' }, status: { en: 'Passed', ar: 'ناجح' } },
            { item: { en: 'Security Scan', ar: 'الفحص الأمني' }, status: { en: 'Clean', ar: 'سليم' } },
          ],
        },
      ],
      primaryAction: { id: 'act-promote', label: { en: 'Promote Release', ar: 'ترقية الإصدار' }, intent: 'primary' },
    },
  ],
});

export interface ScenarioState {
  branches: Map<string, { status: string; version: number }>;
  artifacts: Map<string, { artifactId: string; status: string }>;
  releases: Map<string, { targetEnv: string; status: string }>;
  rollbackLog: string[];
  versionCounter: number;
}

const globalState: ScenarioState = {
  branches: new Map(),
  artifacts: new Map(),
  releases: new Map(),
  rollbackLog: [],
  versionCounter: 0,
};

const computeBranchStateHash = createCanonicalStateHasher<{ branchName: string }>({
  snapshotState: (inp) => globalState.branches.get(inp.branchName) ?? null,
  getRevisionHash: () => String(globalState.versionCounter),
});

export const freezeBranchTool = defineTool({
  id: 'pmo.freezeBranch',
  version: '1.0.0',
  summary: 'Freeze release branch',
  summaryAr: 'تجميد فرع الإصدار',
  tags: ['pmo', 'release', 'git'],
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
    simulateStep3Failure: z.boolean().optional(),
  }),
  output: z.object({
    releaseId: z.string(),
    branchName: z.string(),
    status: z.string(),
  }),
  async dryRun(input, ctx) {
    const current = globalState.branches.get(input.branchName);
    const preconditionStateHash = await ctx.computeStateHash(input);
    return {
      canExecute: current?.status !== 'frozen',
      preconditionStateHash,
      affectedRecords: 1,
      diff: { before: { status: current?.status ?? 'unfrozen' }, after: { status: 'frozen' } },
    };
  },
  async execute(input, ctx) {
    await ctx.reportProgress?.({ step: 'freeze', current: 1, total: 3, percent: 33, message: 'Freezing branch' });
    if (ctx.signal?.aborted) throw new Error('Aborted');

    const prev = globalState.branches.get(input.branchName);
    globalState.branches.set(input.branchName, { status: 'frozen', version: (prev?.version ?? 0) + 1 });
    globalState.versionCounter++;

    return {
      data: { releaseId: input.releaseId, branchName: input.branchName, status: 'frozen' },
      undoPayload: { branchName: input.branchName, hadPrev: Boolean(prev), prev },
    };
  },
  async undo(undoPayload) {
    globalState.rollbackLog.push('undo:step1-freeze');
    if (!undoPayload.hadPrev) {
      globalState.branches.delete(undoPayload.branchName);
    } else {
      globalState.branches.set(undoPayload.branchName, undoPayload.prev);
    }
    globalState.versionCounter++;
  },
  goldenTests: [
    {
      name: 'freezes branch and restores cleanly on undo',
      input: {
        releaseId: 'REL-001',
        branchName: 'release/v1.0',
        targetEnv: 'staging',
        ownerPhone: '+966501234567',
      },
      expectOutput: (out) => out.status === 'frozen',
      verifyUndo: true,
      mockPorts: () => ({
        computeStateHash: async (inp) => JSON.stringify(globalState.branches.get(inp.branchName) ?? null),
      }),
    },
  ],
});

export const publishArtifactTool = defineTool({
  id: 'pmo.publishArtifact',
  version: '1.0.0',
  summary: 'Publish release artifact',
  summaryAr: 'نشر حزمة الإصدار',
  tags: ['pmo', 'artifact', 'ci'],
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
    simulateStep3Failure: z.boolean().optional(),
  }),
  output: z.object({
    releaseId: z.string(),
    artifactId: z.string(),
    status: z.string(),
  }),
  async dryRun(input, ctx) {
    const current = globalState.artifacts.get(input.releaseId);
    const preconditionStateHash = await ctx.computeStateHash(input);
    return {
      canExecute: true,
      preconditionStateHash,
      affectedRecords: 1,
      diff: { before: { status: current?.status ?? 'missing' }, after: { status: 'published' } },
    };
  },
  async execute(input, ctx) {
    await ctx.reportProgress?.({ step: 'publish', current: 2, total: 3, percent: 66, message: 'Publishing artifact' });
    if (ctx.signal?.aborted) throw new Error('Aborted');

    const prev = globalState.artifacts.get(input.releaseId);
    const artifactId = `art-${input.releaseId}`;
    globalState.artifacts.set(input.releaseId, { artifactId, status: 'published' });

    return {
      data: { releaseId: input.releaseId, artifactId, status: 'published' },
      undoPayload: { releaseId: input.releaseId, hadPrev: Boolean(prev), prev },
    };
  },
  async undo(undoPayload) {
    globalState.rollbackLog.push('undo:step2-publish');
    if (!undoPayload.hadPrev) {
      globalState.artifacts.delete(undoPayload.releaseId);
    } else {
      globalState.artifacts.set(undoPayload.releaseId, undoPayload.prev);
    }
  },
  goldenTests: [
    {
      name: 'publishes artifact and restores cleanly on undo',
      input: {
        releaseId: 'REL-002',
        branchName: 'release/v1.1',
        targetEnv: 'staging',
        ownerPhone: '+966501234567',
      },
      expectOutput: (out) => out.status === 'published',
      verifyUndo: true,
      mockPorts: () => ({
        computeStateHash: async (inp) => JSON.stringify(globalState.artifacts.get(inp.releaseId) ?? null),
      }),
    },
  ],
});

export const promoteReleaseTool = defineTool({
  id: 'pmo.promoteRelease',
  version: '1.0.0',
  summary: 'Promote release to target',
  summaryAr: 'ترقية الإصدار إلى الوجهة',
  tags: ['pmo', 'deploy'],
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
    simulateStep3Failure: z.boolean().optional(),
  }),
  output: z.object({
    releaseId: z.string(),
    targetEnv: z.string(),
    status: z.string(),
  }),
  async dryRun(input, ctx) {
    const current = globalState.releases.get(input.releaseId);
    const preconditionStateHash = await ctx.computeStateHash(input);
    return {
      canExecute: true,
      preconditionStateHash,
      affectedRecords: 1,
      diff: { before: { status: current?.status ?? 'missing' }, after: { status: 'promoted' } },
    };
  },
  async execute(input, ctx) {
    await ctx.reportProgress?.({ step: 'promote', current: 3, total: 3, percent: 100, message: 'Promoting release' });
    if (ctx.signal?.aborted) throw new Error('Aborted');
    if (input.simulateStep3Failure) {
      throw new Error('ERR_SIMULATED_STEP3_PROMOTION_FAILURE');
    }

    const prev = globalState.releases.get(input.releaseId);
    globalState.releases.set(input.releaseId, { targetEnv: input.targetEnv, status: 'promoted' });

    return {
      data: { releaseId: input.releaseId, targetEnv: input.targetEnv, status: 'promoted' },
      undoPayload: { releaseId: input.releaseId, hadPrev: Boolean(prev), prev },
    };
  },
  async undo(undoPayload) {
    globalState.rollbackLog.push('undo:step3-promote');
    if (!undoPayload.hadPrev) {
      globalState.releases.delete(undoPayload.releaseId);
    } else {
      globalState.releases.set(undoPayload.releaseId, undoPayload.prev);
    }
  },
  goldenTests: [
    {
      name: 'promotes release and restores cleanly on undo',
      input: {
        releaseId: 'REL-003',
        branchName: 'release/v1.2',
        targetEnv: 'staging',
        ownerPhone: '+966501234567',
      },
      expectOutput: (out) => out.status === 'promoted',
      verifyUndo: true,
      mockPorts: () => ({
        computeStateHash: async (inp) => JSON.stringify(globalState.releases.get(inp.releaseId) ?? null),
      }),
    },
  ],
});

export const tools = [freezeBranchTool, publishArtifactTool, promoteReleaseTool];

export async function createScenarioRuntime(ports?: {
  runtimeDir?: string;
  secret?: string;
  nowMs?: () => number;
}) {
  const ledger = new InMemoryUndoLedger();
  const piiVault = new PiiSessionVault({ sessionSecret: ports?.secret ?? 'default-sovereign-session-secret' });
  const blobPort = createInMemoryBlobUploadPort();

  const registry = await createRegistry({ tools });

  // Reset baseline state post-goldenTests
  globalState.branches.clear();
  globalState.artifacts.clear();
  globalState.releases.clear();
  globalState.rollbackLog.length = 0;
  globalState.versionCounter = 0;

  const runtime = createRuntime({
    registry,
    undoLedger: ledger,
    piiVault,
    computeStateHash: computeBranchStateHash,
  });

  const initialValues = {
    releaseId: 'REL-2025-01',
    branchName: 'release/sprint-42',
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
    blobPort,
    state: globalState,
    taacSlotsMode: designMode,
    udsTools: tools,
    close: async () => {
      globalState.branches.clear();
      globalState.artifacts.clear();
      globalState.releases.clear();
      globalState.rollbackLog.length = 0;
      globalState.versionCounter = 0;
    },
  };
}
````
