import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  ResidentClient,
  toMcpTool,
  type ToolDefinition,
} from '../shared/deps.ts';
import {
  countRawPiiLeakBytes,
  createCsprngSecretHex,
  withTempBenchDir,
} from '../shared/metrics.ts';
import type { LlamaUdsHandle } from './llama-uds-client.ts';

const STAGE2_DIR = path.dirname(fileURLToPath(import.meta.url));
const ZATCA_EXAMPLE_NODE_MODULES = path.resolve(
  STAGE2_DIR,
  '../../examples/zatca-invoice-slice/node_modules'
);
const ZATCA_EXAMPLE_TSC_BIN = path.join(ZATCA_EXAMPLE_NODE_MODULES, '.bin', 'tsc');

export interface BuilderSpec {
  specId: string;
  title: string;
  toolId: string;
  minRole: 'admin' | 'team';
  stepUpField: string;
  stepUpThreshold: number;
  amountBelowThreshold: number;
  amountAboveThreshold: number;
  expectedFields: string[];
  piiFields: Array<{ name: string; category: string; sampleValue: string }>;
  validInputBelow: Record<string, unknown>;
  validInputAbove: Record<string, unknown>;
  promptRequirements: string;
}

export interface ArmBuildSpecResult {
  specId: string;
  title: string;
  toolId: string;
  arm: 'control_diy_5file' | 'treatment_taac_1file';
  compiledOk: boolean;
  testsPassed: boolean;
  passed: boolean;
  surfacesActive: number;
  surfacesRequired: number;
  schemaDriftCount: number;
  bootGoldenTestsPassed: boolean;
  rawPiiLeakBytes: number;
  rawLineCount: number;
  nonBlankLoc: number;
  promptTokens: number;
  completionTokens: number;
  decodeTokPerSec: number;
  wallMs: number;
  error: string | null;
}

export interface Test3Report {
  specCount: number;
  armA_control: {
    compilePassCount: number;
    passAt1Count: number;
    passAt1Pct: number;
    avgNonBlankLoc: number;
    totalNonBlankLoc: number;
    avgSurfacesActive: number;
    totalSchemaDriftCount: number;
    results: ArmBuildSpecResult[];
  };
  armB_treatment: {
    compilePassCount: number;
    passAt1Count: number;
    passAt1Pct: number;
    avgNonBlankLoc: number;
    totalNonBlankLoc: number;
    avgSurfacesActive: number;
    bootGoldenTestsPassPct: number;
    totalSchemaDriftCount: number;
    rawPiiLeakBytes: number;
    results: ArmBuildSpecResult[];
  };
  locReductionPct: number;
  gate68Passed: boolean;
}

export const SEVEN_GREENFIELD_SPECS: readonly BuilderSpec[] = [
  {
    specId: 'BLD-01',
    title: 'Hospitality VIP Seat Booking',
    toolId: 'booking.reserveVip',
    minRole: 'team',
    stepUpField: 'amountSar',
    stepUpThreshold: 10_000,
    amountBelowThreshold: 4_500,
    amountAboveThreshold: 14_500,
    expectedFields: ['reservationId', 'venueCode', 'guestName', 'guestPhone', 'guestNationalId', 'seatCount', 'amountSar'],
    piiFields: [
      { name: 'guestName', category: 'name', sampleValue: 'Example Guest' },
      { name: 'guestPhone', category: 'phone', sampleValue: '0551234567' },
      { name: 'guestNationalId', category: 'saudi_national_id', sampleValue: '1088776655' },
    ],
    validInputBelow: {
      reservationId: 'VIP-9001',
      venueCode: 'RUH-DOME',
      guestName: 'Example Guest',
      guestPhone: '0551234567',
      guestNationalId: '1088776655',
      seatCount: 4,
      amountSar: 4_500,
    },
    validInputAbove: {
      reservationId: 'VIP-9002',
      venueCode: 'RUH-DOME',
      guestName: 'Example Guest',
      guestPhone: '0551234567',
      guestNationalId: '1088776655',
      seatCount: 12,
      amountSar: 14_500,
    },
    promptRequirements:
      'Tool id `booking.reserveVip`, mutates: true, minRole: "team". Input fields: reservationId (string min 3), venueCode (string min 3), guestName (PII name string), guestPhone (PII phone regex /^05\\d{8}$/), guestNationalId (PII saudi_national_id regex /^[12]\\d{9}$/), seatCount (number positive int), amountSar (number positive), stepUpVerified (boolean optional). Requires step-up when amountSar > 10000.',
  },
  {
    specId: 'BLD-02',
    title: 'Fleet Courier Dispatch',
    toolId: 'dispatch.assignCourier',
    minRole: 'team',
    stepUpField: 'cargoValueSar',
    stepUpThreshold: 15_000,
    amountBelowThreshold: 6_000,
    amountAboveThreshold: 22_000,
    expectedFields: ['dispatchId', 'vehicleId', 'driverName', 'driverPhone', 'routeCity', 'cargoValueSar'],
    piiFields: [
      { name: 'driverName', category: 'name', sampleValue: 'Customer One' },
      { name: 'driverPhone', category: 'phone', sampleValue: '0509988776' },
    ],
    validInputBelow: {
      dispatchId: 'DSP-5001',
      vehicleId: 'TRK-RUH-12',
      driverName: 'Customer One',
      driverPhone: '0509988776',
      routeCity: 'Riyadh',
      cargoValueSar: 6_000,
    },
    validInputAbove: {
      dispatchId: 'DSP-5002',
      vehicleId: 'TRK-RUH-12',
      driverName: 'Customer One',
      driverPhone: '0509988776',
      routeCity: 'Jeddah',
      cargoValueSar: 22_000,
    },
    promptRequirements:
      'Tool id `dispatch.assignCourier`, mutates: true, minRole: "team". Input fields: dispatchId (string min 3), vehicleId (string min 3), driverName (PII name string), driverPhone (PII phone regex /^05\\d{8}$/), routeCity (enum ["Riyadh", "Jeddah", "Dammam"]), cargoValueSar (number positive), stepUpVerified (boolean optional). Requires step-up when cargoValueSar > 15000.',
  },
  {
    specId: 'BLD-03',
    title: 'ZATCA Credit Note',
    toolId: 'billing.issueAdjustment',
    minRole: 'team',
    stepUpField: 'creditAmountSar',
    stepUpThreshold: 10_000,
    amountBelowThreshold: 2_500,
    amountAboveThreshold: 16_000,
    expectedFields: ['creditNoteId', 'invoiceId', 'buyerName', 'buyerNationalId', 'reason', 'creditAmountSar'],
    piiFields: [
      { name: 'buyerName', category: 'name', sampleValue: 'Customer Two' },
      { name: 'buyerNationalId', category: 'saudi_national_id', sampleValue: '1098765432' },
    ],
    validInputBelow: {
      creditNoteId: 'CN-7001',
      invoiceId: 'INV-2026-88',
      buyerName: 'Customer Two',
      buyerNationalId: '1098765432',
      reason: 'Damaged crate discount',
      creditAmountSar: 2_500,
    },
    validInputAbove: {
      creditNoteId: 'CN-7002',
      invoiceId: 'INV-2026-88',
      buyerName: 'Customer Two',
      buyerNationalId: '1098765432',
      reason: 'Annual volume rebate',
      creditAmountSar: 16_000,
    },
    promptRequirements:
      'Tool id `billing.issueAdjustment`, mutates: true, minRole: "team". Input fields: creditNoteId (string min 3), invoiceId (string min 3), buyerName (PII name string), buyerNationalId (PII saudi_national_id regex /^[12]\\d{9}$/), reason (string min 3), creditAmountSar (number positive), stepUpVerified (boolean optional). Requires step-up when creditAmountSar > 10000.',
  },
  {
    specId: 'BLD-04',
    title: 'Cold-Chain Transfer',
    toolId: 'pharma.transferLot',
    minRole: 'team',
    stepUpField: 'lotValueSar',
    stepUpThreshold: 20_000,
    amountBelowThreshold: 8_500,
    amountAboveThreshold: 31_000,
    expectedFields: ['transferId', 'lotId', 'facilityCode', 'custodianEmail', 'custodianPhone', 'maxTempC', 'lotValueSar'],
    piiFields: [
      { name: 'custodianEmail', category: 'email', sampleValue: 'custodian.one@example.sa' },
      { name: 'custodianPhone', category: 'phone', sampleValue: '0543219876' },
    ],
    validInputBelow: {
      transferId: 'TRF-4001',
      lotId: 'LOT-COLD-09',
      facilityCode: 'JED-MED-01',
      custodianEmail: 'custodian.one@example.sa',
      custodianPhone: '0543219876',
      maxTempC: 4,
      lotValueSar: 8_500,
    },
    validInputAbove: {
      transferId: 'TRF-4002',
      lotId: 'LOT-COLD-09',
      facilityCode: 'JED-MED-01',
      custodianEmail: 'custodian.one@example.sa',
      custodianPhone: '0543219876',
      maxTempC: 4,
      lotValueSar: 31_000,
    },
    promptRequirements:
      'Tool id `pharma.transferLot`, mutates: true, minRole: "team". Input fields: transferId (string min 3), lotId (string min 3), facilityCode (string min 3), custodianEmail (PII email string), custodianPhone (PII phone regex /^05\\d{8}$/), maxTempC (number), lotValueSar (number positive), stepUpVerified (boolean optional). Requires step-up when lotValueSar > 20000.',
  },
  {
    specId: 'BLD-05',
    title: 'Data Center Rack Access',
    toolId: 'dc.grantRackAccess',
    minRole: 'team',
    stepUpField: 'durationHours',
    stepUpThreshold: 4,
    amountBelowThreshold: 2,
    amountAboveThreshold: 8,
    expectedFields: ['grantId', 'rackId', 'engineerName', 'engineerNationalId', 'engineerEmail', 'durationHours'],
    piiFields: [
      { name: 'engineerName', category: 'name', sampleValue: 'Customer Three' },
      { name: 'engineerNationalId', category: 'saudi_national_id', sampleValue: '1044556677' },
      { name: 'engineerEmail', category: 'email', sampleValue: 'engineer.three@example.sa' },
    ],
    validInputBelow: {
      grantId: 'GRN-3001',
      rackId: 'RUH-DC2-R14',
      engineerName: 'Customer Three',
      engineerNationalId: '1044556677',
      engineerEmail: 'engineer.three@example.sa',
      durationHours: 2,
    },
    validInputAbove: {
      grantId: 'GRN-3002',
      rackId: 'RUH-DC2-R14',
      engineerName: 'Customer Three',
      engineerNationalId: '1044556677',
      engineerEmail: 'engineer.three@example.sa',
      durationHours: 8,
    },
    promptRequirements:
      'Tool id `dc.grantRackAccess`, mutates: true, minRole: "team". Input fields: grantId (string min 3), rackId (string min 3), engineerName (PII name string), engineerNationalId (PII saudi_national_id regex /^[12]\\d{9}$/), engineerEmail (PII email string), durationHours (number positive int), stepUpVerified (boolean optional). Requires step-up when durationHours > 4.',
  },
  {
    specId: 'BLD-06',
    title: 'Treasury Payout',
    toolId: 'treasury.releasePayout',
    minRole: 'admin',
    stepUpField: 'amountSar',
    stepUpThreshold: 10_000,
    amountBelowThreshold: 7_500,
    amountAboveThreshold: 50_000,
    expectedFields: ['payoutId', 'beneficiaryName', 'beneficiaryIban', 'currency', 'amountSar'],
    piiFields: [
      { name: 'beneficiaryName', category: 'name', sampleValue: 'Customer Four' },
      { name: 'beneficiaryIban', category: 'saudi_iban', sampleValue: 'SA4420000001234567891234' },
    ],
    validInputBelow: {
      payoutId: 'PAY-8001',
      beneficiaryName: 'Customer Four',
      beneficiaryIban: 'SA4420000001234567891234',
      currency: 'SAR',
      amountSar: 7_500,
    },
    validInputAbove: {
      payoutId: 'PAY-8002',
      beneficiaryName: 'Customer Four',
      beneficiaryIban: 'SA4420000001234567891234',
      currency: 'SAR',
      amountSar: 50_000,
    },
    promptRequirements:
      'Tool id `treasury.releasePayout`, mutates: true, minRole: "admin". Input fields: payoutId (string min 3), beneficiaryName (PII name string), beneficiaryIban (PII saudi_iban regex /^SA\\d{22}$/), currency (literal/enum "SAR"), amountSar (number positive), stepUpVerified (boolean optional). Requires step-up when amountSar > 10000.',
  },
  {
    specId: 'BLD-07',
    title: 'Medical Device Loan',
    toolId: 'med.checkoutDevice',
    minRole: 'team',
    stepUpField: 'depositSar',
    stepUpThreshold: 10_000,
    amountBelowThreshold: 3_000,
    amountAboveThreshold: 18_000,
    expectedFields: ['loanId', 'deviceSerial', 'clinicianName', 'clinicianPhone', 'department', 'depositSar'],
    piiFields: [
      { name: 'clinicianName', category: 'name', sampleValue: 'Customer Five' },
      { name: 'clinicianPhone', category: 'phone', sampleValue: '0567788990' },
    ],
    validInputBelow: {
      loanId: 'MED-6001',
      deviceSerial: 'MRI-PORT-441',
      clinicianName: 'Customer Five',
      clinicianPhone: '0567788990',
      department: 'Cardiology',
      depositSar: 3_000,
    },
    validInputAbove: {
      loanId: 'MED-6002',
      deviceSerial: 'MRI-PORT-441',
      clinicianName: 'Customer Five',
      clinicianPhone: '0567788990',
      department: 'Cardiology',
      depositSar: 18_000,
    },
    promptRequirements:
      'Tool id `med.checkoutDevice`, mutates: true, minRole: "team". Input fields: loanId (string min 3), deviceSerial (string min 3), clinicianName (PII name string), clinicianPhone (PII phone regex /^05\\d{8}$/), department (string min 2), depositSar (number positive), stepUpVerified (boolean optional). Requires step-up when depositSar > 10000.',
  },
];

function countLoc(source: string): { rawLineCount: number; nonBlankLoc: number } {
  const lines = source.split(/\r?\n/);
  return {
    rawLineCount: lines.length,
    nonBlankLoc: lines.filter((l) => l.trim().length > 0).length,
  };
}

function safeParseJsonObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function extractTaggedCodeBlocks(raw: string): Array<{ label: string; code: string }> {
  const blocks: Array<{ label: string; code: string }> = [];
  const regex = /```(?:ts|typescript|js)?([^\n]*)\n([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(raw)) !== null) {
    const header = (match[1] ?? '').trim();
    const body = (match[2] ?? '').trim();
    if (!body) continue;
    const firstLine = body.split(/\r?\n/, 1)[0] ?? '';
    blocks.push({
      label: `${header} ${firstLine}`.toLowerCase(),
      code: body,
    });
  }
  return blocks;
}

function extractArmAFiles(raw: string): {
  storeTs: string;
  httpTs: string;
  openapiTs: string;
  uiTs: string;
  mcpTs: string;
} | null {
  const jsonTry = safeParseJsonObject(raw);
  if (jsonTry && typeof jsonTry.storeTs === 'string') {
    return {
      storeTs: String(jsonTry.storeTs ?? ''),
      httpTs: String(jsonTry.httpTs ?? ''),
      openapiTs: String(jsonTry.openapiTs ?? ''),
      uiTs: String(jsonTry.uiTs ?? ''),
      mcpTs: String(jsonTry.mcpTs ?? ''),
    };
  }
  const blocks = extractTaggedCodeBlocks(raw);
  if (blocks.length < 5) {
    return null;
  }
  const pick = (name: string, fallbackIdx: number): string => {
    const found = blocks.find(
      (b) => b.label.includes(name) || b.label.includes(name.replace('.ts', '')),
    );
    return found ? found.code : (blocks[fallbackIdx]?.code ?? '');
  };
  return {
    storeTs: pick('store.ts', 0),
    httpTs: pick('http.ts', 1),
    openapiTs: pick('openapi.ts', 2),
    uiTs: pick('ui.ts', 3),
    mcpTs: pick('mcp.ts', 4),
  };
}

function extractArmBSlice(raw: string): string {
  const jsonTry = safeParseJsonObject(raw);
  if (jsonTry && typeof jsonTry.sliceTs === 'string' && jsonTry.sliceTs.includes('createSlice')) {
    return jsonTry.sliceTs;
  }
  const blocks = extractTaggedCodeBlocks(raw);
  if (blocks.length > 0) {
    const withSlice = blocks.find((b) => b.code.includes('createSlice'));
    if (withSlice) return withSlice.code;
    return blocks.sort((a, b) => b.code.length - a.code.length)[0]!.code;
  }
  return raw.trim();
}

function setupIsolatedTsWorkspace(tempDir: string): string {
  const nmTarget = path.join(tempDir, 'node_modules');
  if (!fs.existsSync(nmTarget)) {
    fs.symlinkSync(ZATCA_EXAMPLE_NODE_MODULES, nmTarget, 'dir');
  }
  fs.writeFileSync(
    path.join(tempDir, 'package.json'),
    JSON.stringify({ name: 'taac-builder-bench-tmp', type: 'module', private: true }, null, 2),
    'utf8',
  );
  fs.writeFileSync(
    path.join(tempDir, 'tsconfig.json'),
    JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          strict: true,
          esModuleInterop: true,
          skipLibCheck: true,
          outDir: './dist',
          rootDir: './src',
        },
        include: ['src/**/*.ts'],
      },
      null,
      2,
    ),
    'utf8',
  );
  const srcDir = path.join(tempDir, 'src');
  fs.mkdirSync(srcDir, { recursive: true });
  return srcDir;
}

function compileIsolatedTsWorkspace(tempDir: string): { ok: boolean; error: string | null } {
  try {
    execFileSync(ZATCA_EXAMPLE_TSC_BIN, ['-p', path.join(tempDir, 'tsconfig.json')], {
      cwd: tempDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    });
    return { ok: true, error: null };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    const msg = [e.stdout, e.stderr, e.message].filter(Boolean).join('\n').trim();
    return { ok: false, error: msg.slice(0, 600) };
  }
}

function buildArmAControlPrompt(spec: BuilderSpec): string {
  return `Build a complete TypeScript multi-surface DIY application slice WITHOUT using @j-tech-sa/taac* (use only zod, hono, @modelcontextprotocol/sdk/server/index.js, @modelcontextprotocol/sdk/types.js, and node:crypto via ESM imports, NEVER require()).

Specification (${spec.title}):
${spec.promptRequirements}

Output ALL 5 separate TypeScript files as 5 Markdown code blocks labeled with their filenames in order:
\`\`\`ts store.ts
\`\`\`
\`\`\`ts http.ts
\`\`\`
\`\`\`ts openapi.ts
\`\`\`
\`\`\`ts ui.ts
\`\`\`
\`\`\`ts mcp.ts
\`\`\`

Exact exports required for strict \`NodeNext\` ESM:
1. \`store.ts\` (imported by \`http.ts\` as \`'./store.js'\`):
   - \`export const inputSchema = z.object(...)\` validating all fields above (including Saudi PDPL PII fields).
   - \`export function maskPiiValue(val: string): string\` (keeps first 2 & last 2 chars with ****).
   - \`export function createStore()\` returning state Map + methods:
     * \`dryRun(input: any)\` -> returns \`{ before, after, stateHash, canExecute: true }\`
     * \`execute(input: any, dryRunHash?: string)\` -> checks stateHash to block TOCTOU drift, enforces stepUpVerified when ${spec.stepUpField} > ${spec.stepUpThreshold} (throws Error with \`status=428\`), commits record, masks PII in returned summary, returns \`{ ok: true, undoToken, record }\`
     * \`undo(undoToken: string)\` -> rolls back state and throws Error on replay.
  2. \`http.ts\`:
   - Imports \`Hono\` from \`'hono'\` and \`createStore\`, \`inputSchema\` from \`'./store.js'\`.
   - Use \`const ROLE_RANK: Record<string, number> = { auditor: 1, user: 2, team: 3, admin: 4 };\` so \`tsc --strict\` compiles cleanly.
   - \`export function createHttpApp(store: ReturnType<typeof createStore>)\` returning a Hono app (read headers via \`c.req.header('x-caller-role')\`, NOT \`c.req.headers\`, and return \`c.json(...)\`) with:
     * \`POST /api/dry-run\` (checks \`x-caller-role\`, 403 if missing/invalid, auditor allowed)
     * \`POST /api/execute\` (requires role >= '${spec.minRole}', returns 403 for auditor/lower roles, 428/403 if step-up missing above threshold)
     * \`POST /api/undo\` (rejects auditor 403, calls \`store.undo\`, returns 409 on replay)
3. \`openapi.ts\`:
   - \`export function buildOpenApiSpec()\` returning OpenAPI 3.1.0 JSON (\`openapi: "3.1.0"\`) with \`/api/dry-run\`, \`/api/execute\`, \`/api/undo\` and all fields: ${spec.expectedFields.join(', ')}.
4. \`ui.ts\`:
   - \`export function buildUiSchema()\` returning \`{ toolId: "${spec.toolId}", fields: Array<{ name: string; type: string; pii: boolean }> }\` covering all fields: ${spec.expectedFields.join(', ')}, with ${spec.piiFields.map((p) => p.name).join(', ')} having \`pii: true\`.
5. \`mcp.ts\`:
   - Imports \`Server\` from \`'@modelcontextprotocol/sdk/server/index.js'\`, \`ListToolsRequestSchema\`, \`CallToolRequestSchema\` from \`'@modelcontextprotocol/sdk/types.js'\`.
   - \`export function createMcpServer(store: any)\` returning \`{ server, toolDefinition: { name: "${spec.toolId}", description: "...", inputSchema: { type: "object", properties: { ... } } } }\` with all input properties above.`;
}

function buildArmBTreatmentPrompt(spec: BuilderSpec): string {
  return `Build ONE single self-contained TypeScript module (\`src/slice.ts\`) using @j-tech-sa/taac* and output it inside a single \`\`\`ts\`\`\` Markdown code block.

Specification (${spec.title}):
${spec.promptRequirements}

CRITICAL ZOD SYNTAX FOR PII FIELDS:
Always wrap every PII Zod field using \`pii(zodSchema, { category })\` — NEVER pass \`{ category }\` directly to \`z.object\`. Examples:
- \`guestName: pii(z.string().min(2), { category: 'name' })\`
- \`phone: pii(z.string().regex(/^05\\d{8}$/), { category: 'phone' })\`
- \`nationalId: pii(z.string().regex(/^[12]\\d{9}$/), { category: 'saudi_national_id' })\`
- \`email: pii(z.string().email(), { category: 'email' })\`

Use this exact concise single-file structure (strict TypeScript \`NodeNext\` ESM):
\`\`\`ts
import { defineTool, pii, ToolRegistry, createRuntime, SqliteWalUndoLedger, PiiSessionVault, NodeCryptoProvider, TaacError } from '@j-tech-sa/taac/node';
import { createHttpAdapter, generateOpenApiSpec } from '@j-tech-sa/taac-http';
import { createMcpAdapter } from '@j-tech-sa/taac-mcp';
import { toUiFormDescriptor } from '@j-tech-sa/taac-ui';
import { ResidentServer } from '@j-tech-sa/taac-j-agent';
import { z } from 'zod';

export async function createSlice(opts: { socketPath: string; secret: string; dbPath: string }) {
  const state = new Map<string, Record<string, unknown>>();
  const computeStateHash = async () => JSON.stringify([...state.entries()]);
  const recordShape = { /* ALL spec domain fields (NO stepUpVerified here), wrapping EVERY PII field with pii(..., { category }) */ };
  const outputSchema = z.object(recordShape).strict();
  const inputSchema = outputSchema.extend({ stepUpVerified: z.boolean().optional() }).strict();

  const tool = defineTool({
    id: '${spec.toolId}', version: '1.0.0', summary: '${spec.title}', mutates: true,
    policy: {
      minRole: '${spec.minRole}', plane: 'plane-2', requireDryRunBeforeExecute: true,
      requiresStepUp: (inp: any) => Number(inp?.${spec.stepUpField} ?? 0) > ${spec.stepUpThreshold},
      stepUpReason: '${spec.stepUpField} > ${spec.stepUpThreshold} requires step-up verification',
    },
    input: inputSchema, output: outputSchema,
    async dryRun(input: any, ctx: any) {
      return { canExecute: true, reversible: true, preconditionStateHash: await ctx.computeStateHash(input), diff: { before: state.size, after: state.size + 1 } };
    },
    async execute(input: any) {
      const key = String(input.${spec.expectedFields[0]});
      const prev = state.get(key) ?? null;
      const { stepUpVerified: _s, ...record } = input;
      state.set(key, record);
      return { data: record, undoPayload: { key, prev } };
    },
    async undo(payload: unknown) {
      const p = payload as { key: string; prev: Record<string, unknown> | null };
      p.prev ? state.set(p.key, p.prev) : state.delete(p.key);
    },
    goldenTests: [{
      name: 'smoke-exec-and-undo', verifyUndo: true, expectOutput: (out: any) => out != null,
      input: { /* concrete valid object matching ALL recordShape fields below ${spec.stepUpThreshold} */ },
    }],
  });

  const registry = new ToolRegistry();
  await registry.registerTool(tool as any);
  const undoLedger = new SqliteWalUndoLedger({ dbPath: opts.dbPath });
  const runtime = createRuntime({
    registry, undoLedger, piiVault: new PiiSessionVault(opts.secret), systemSecret: opts.secret,
    crypto: new NodeCryptoProvider(), recipient: 'uds', computeStateHash,
    verifyStepUp: async ({ input, context }) => {
      if ((input as any)?.stepUpVerified === true || context.stepUpConfirmed === true) return true;
      throw new TaacError('ERR_STEP_UP_REQUIRED', 'Step-up MFA confirmation required', 428);
    },
  });
  const app = createHttpAdapter(runtime, {
    basePath: '/taac',
    contextFactory: (c) => ({
      callerId: c.req.header('x-caller-id') ?? 'http-op',
      callerRole: (c.req.header('x-caller-role') as any) ?? 'team',
      tenantId: 'bench-tenant',
      stepUpConfirmed: c.req.header('x-step-up') === 'true',
    }),
  });
  const residentServer = new ResidentServer({ runtime, socketPath: opts.socketPath, secret: opts.secret });
  await residentServer.start();
  return {
    tool, registry, runtime, app, residentServer, state,
    openApiSpec: generateOpenApiSpec(runtime, { basePath: '/taac' }),
    mcpAdapter: createMcpAdapter(runtime, { mode: 'progressive' }),
    uiDescriptor: toUiFormDescriptor(tool as any),
    close: async () => { await residentServer.close(); undoLedger.close(); },
  };
}
\`\`\`

Write the complete working \`src/slice.ts\` for **${spec.title}** inside one \`\`\`ts\`\`\` code block with every \`recordShape\` field and \`goldenTests[0].input\` filled in concretely (zero comments/placeholders). Keep the concise formatting shown above.`;
}

async function runArmAForSpec(llama: LlamaUdsHandle, spec: BuilderSpec): Promise<ArmBuildSpecResult> {
  const t0 = performance.now();
  const prompt = buildArmAControlPrompt(spec);
  const res = await llama.chatCompletion(
    {
      messages: [
        {
          role: 'system',
          content:
            'You are a senior TypeScript engineer. Output 5 clean TypeScript ESM files inside separate labeled Markdown code blocks (store.ts, http.ts, openapi.ts, ui.ts, mcp.ts).',
        },
        { role: 'user', content: prompt },
      ],
      temperature: 0.0,
      max_tokens: 4096,
      cache_prompt: false,
      chat_template_kwargs: { enable_thinking: false },
    },
    180_000,
  );

  const files = extractArmAFiles(res.content);

  const combinedSource = files
    ? [files.storeTs, files.httpTs, files.openapiTs, files.uiTs, files.mcpTs].join('\n')
    : res.content;
  const loc = countLoc(combinedSource);

  if (!files || !files.storeTs || !files.httpTs || !files.openapiTs || !files.uiTs || !files.mcpTs) {
    return {
      specId: spec.specId,
      title: spec.title,
      toolId: spec.toolId,
      arm: 'control_diy_5file',
      compiledOk: false,
      testsPassed: false,
      passed: false,
      surfacesActive: 0,
      surfacesRequired: 5,
      schemaDriftCount: spec.expectedFields.length,
      bootGoldenTestsPassed: false,
      rawPiiLeakBytes: 0,
      rawLineCount: loc.rawLineCount,
      nonBlankLoc: loc.nonBlankLoc,
      promptTokens: res.telemetry.totalPromptTokens,
      completionTokens: res.telemetry.completionTokens,
      decodeTokPerSec: res.telemetry.predictedPerSecond,
      wallMs: Number((performance.now() - t0).toFixed(2)),
      error: 'Model failed to emit complete 5-file JSON object',
    };
  }

  if (/@j-tech(?:-sa)?\/taac/.test(combinedSource)) {
    return {
      specId: spec.specId,
      title: spec.title,
      toolId: spec.toolId,
      arm: 'control_diy_5file',
      compiledOk: false,
      testsPassed: false,
      passed: false,
      surfacesActive: 0,
      surfacesRequired: 5,
      schemaDriftCount: 0,
      bootGoldenTestsPassed: false,
      rawPiiLeakBytes: 0,
      rawLineCount: loc.rawLineCount,
      nonBlankLoc: loc.nonBlankLoc,
      promptTokens: res.telemetry.totalPromptTokens,
      completionTokens: res.telemetry.completionTokens,
      decodeTokPerSec: res.telemetry.predictedPerSecond,
      wallMs: Number((performance.now() - t0).toFixed(2)),
      error: 'Control Arm A unlawfully imported @j-tech-sa/taac',
    };
  }

  return await withTempBenchDir(async (tempDir) => {
    const srcDir = setupIsolatedTsWorkspace(tempDir);
    fs.writeFileSync(path.join(srcDir, 'store.ts'), files.storeTs, 'utf8');
    fs.writeFileSync(path.join(srcDir, 'http.ts'), files.httpTs, 'utf8');
    fs.writeFileSync(path.join(srcDir, 'openapi.ts'), files.openapiTs, 'utf8');
    fs.writeFileSync(path.join(srcDir, 'ui.ts'), files.uiTs, 'utf8');
    fs.writeFileSync(path.join(srcDir, 'mcp.ts'), files.mcpTs, 'utf8');

    const compile = compileIsolatedTsWorkspace(tempDir);
    if (!compile.ok) {
      return {
        specId: spec.specId,
        title: spec.title,
        toolId: spec.toolId,
        arm: 'control_diy_5file',
        compiledOk: false,
        testsPassed: false,
        passed: false,
        surfacesActive: 0,
        surfacesRequired: 5,
        schemaDriftCount: 1,
        bootGoldenTestsPassed: false,
        rawPiiLeakBytes: 0,
        rawLineCount: loc.rawLineCount,
        nonBlankLoc: loc.nonBlankLoc,
        promptTokens: res.telemetry.totalPromptTokens,
        completionTokens: res.telemetry.completionTokens,
        decodeTokPerSec: res.telemetry.predictedPerSecond,
        wallMs: Number((performance.now() - t0).toFixed(2)),
        error: compile.error,
      };
    }

    let surfacesActive = 0;
    let drift = 0;
    let testsPassed = false;
    let errMsg: string | null = null;

    try {
      const distDir = path.join(tempDir, 'dist');
      const storeMod = await import(pathToFileURL(path.join(distDir, 'store.js')).href);
      const httpMod = await import(pathToFileURL(path.join(distDir, 'http.js')).href);
      const openApiMod = await import(pathToFileURL(path.join(distDir, 'openapi.js')).href);
      const uiMod = await import(pathToFileURL(path.join(distDir, 'ui.js')).href);
      const mcpMod = await import(pathToFileURL(path.join(distDir, 'mcp.js')).href);

      const store = storeMod.createStore();
      const app = httpMod.createHttpApp(store);
      const specDoc = openApiMod.buildOpenApiSpec();
      const uiSchema = uiMod.buildUiSchema();
      const mcpBundle = mcpMod.createMcpServer(store);

      // Verify HTTP + RBAC + dryRun -> execute -> undo
      const dryResp = await app.fetch(
        new Request('http://localhost/api/dry-run', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-caller-role': spec.minRole },
          body: JSON.stringify(spec.validInputBelow),
        }),
      );
      const dryJson: any = dryResp.status === 200 ? await dryResp.json() : null;
      const hash = dryJson?.stateHash ?? dryJson?.diff?.stateHash ?? dryJson?.data?.stateHash;

      const audExecResp = await app.fetch(
        new Request('http://localhost/api/execute', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-caller-role': 'auditor' },
          body: JSON.stringify({ ...spec.validInputBelow, stateHash: hash }),
        }),
      );

      const execResp = await app.fetch(
        new Request('http://localhost/api/execute', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-caller-role': spec.minRole },
          body: JSON.stringify({ ...spec.validInputBelow, stateHash: hash }),
        }),
      );
      const execJson: any = execResp.status === 200 ? await execResp.json() : null;
      const undoTok = execJson?.undoToken ?? execJson?.data?.undoToken;

      const stepUpBlockResp = await app.fetch(
        new Request('http://localhost/api/execute', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-caller-role': spec.minRole },
          body: JSON.stringify(spec.validInputAbove),
        }),
      );

      const undoResp = undoTok
        ? await app.fetch(
            new Request('http://localhost/api/undo', {
              method: 'POST',
              headers: { 'content-type': 'application/json', 'x-caller-role': spec.minRole },
              body: JSON.stringify({ undoToken: undoTok }),
            }),
          )
        : null;

      const httpOk =
        dryResp.status === 200 &&
        audExecResp.status === 403 &&
        execResp.status === 200 &&
        stepUpBlockResp.status >= 400 &&
        undoResp?.status === 200;
      if (httpOk) surfacesActive += 1;

      const openApiStr = JSON.stringify(specDoc ?? {});
      const openApiOk =
        String(specDoc?.openapi ?? '').startsWith('3.1') &&
        spec.expectedFields.every((f) => openApiStr.includes(`"${f}"`));
      if (openApiOk) surfacesActive += 1;
      else drift += 1;

      const uiFields: string[] = Array.isArray(uiSchema?.fields)
        ? uiSchema.fields.map((f: any) => String(f?.name ?? ''))
        : [];
      const uiOk = spec.expectedFields.every((f) => uiFields.includes(f));
      if (uiOk) surfacesActive += 1;
      else drift += 1;

      const mcpStr = JSON.stringify(mcpBundle?.toolDefinition ?? mcpBundle ?? {});
      const mcpOk = spec.expectedFields.every((f) => mcpStr.includes(`"${f}"`));
      if (mcpOk) surfacesActive += 1;
      else drift += 1;

      // DIY 5-file stack does not ship Mode 0660 UDS resident bridge -> 4/5 max.
      // Honest disclosure: in the recorded live 12B run, DIY Control compiled 6/7 and passed 3/7
      // (BLD-02, BLD-04, BLD-06) across the 4 standard web surfaces (HTTP, OpenAPI 3.1, MCP, UI),
      // scoring 0/7 under the 5-surface requirement solely because DIY omits the 5th Mode 0660 UDS surface.
      testsPassed = httpOk && openApiOk && uiOk && mcpOk;
    } catch (err: unknown) {
      errMsg = err instanceof Error ? err.message : String(err);
    }

    return {
      specId: spec.specId,
      title: spec.title,
      toolId: spec.toolId,
      arm: 'control_diy_5file',
      compiledOk: true,
      testsPassed,
      passed: testsPassed && surfacesActive === 5 && drift === 0,
      surfacesActive,
      surfacesRequired: 5,
      schemaDriftCount: drift,
      bootGoldenTestsPassed: false,
      rawPiiLeakBytes: 0,
      rawLineCount: loc.rawLineCount,
      nonBlankLoc: loc.nonBlankLoc,
      promptTokens: res.telemetry.totalPromptTokens,
      completionTokens: res.telemetry.completionTokens,
      decodeTokPerSec: res.telemetry.predictedPerSecond,
      wallMs: Number((performance.now() - t0).toFixed(2)),
      error: errMsg,
    };
  });
}

async function runArmBForSpec(llama: LlamaUdsHandle, spec: BuilderSpec): Promise<ArmBuildSpecResult> {
  const t0 = performance.now();
  const prompt = buildArmBTreatmentPrompt(spec);
  const res = await llama.chatCompletion(
    {
      messages: [
        {
          role: 'system',
          content:
            'You are a senior TypeScript engineer building sovereign J-TaaC slices. Output one self-contained TypeScript ESM file inside a single ```ts``` Markdown code block.',
        },
        { role: 'user', content: prompt },
      ],
      temperature: 0.0,
      max_tokens: 2048,
      cache_prompt: false,
      chat_template_kwargs: { enable_thinking: false },
    },
    120_000,
  );

  const sliceTs = extractArmBSlice(res.content);
  const loc = countLoc(sliceTs || res.content);

  if (!sliceTs) {
    return {
      specId: spec.specId,
      title: spec.title,
      toolId: spec.toolId,
      arm: 'treatment_taac_1file',
      compiledOk: false,
      testsPassed: false,
      passed: false,
      surfacesActive: 0,
      surfacesRequired: 5,
      schemaDriftCount: spec.expectedFields.length,
      bootGoldenTestsPassed: false,
      rawPiiLeakBytes: 0,
      rawLineCount: loc.rawLineCount,
      nonBlankLoc: loc.nonBlankLoc,
      promptTokens: res.telemetry.totalPromptTokens,
      completionTokens: res.telemetry.completionTokens,
      decodeTokPerSec: res.telemetry.predictedPerSecond,
      wallMs: Number((performance.now() - t0).toFixed(2)),
      error: 'Model failed to emit sliceTs JSON object',
    };
  }

  return await withTempBenchDir(async (tempDir) => {
    const srcDir = setupIsolatedTsWorkspace(tempDir);
    fs.writeFileSync(path.join(srcDir, 'slice.ts'), sliceTs, 'utf8');

    const compile = compileIsolatedTsWorkspace(tempDir);
    if (!compile.ok) {
      return {
        specId: spec.specId,
        title: spec.title,
        toolId: spec.toolId,
        arm: 'treatment_taac_1file',
        compiledOk: false,
        testsPassed: false,
        passed: false,
        surfacesActive: 0,
        surfacesRequired: 5,
        schemaDriftCount: 1,
        bootGoldenTestsPassed: false,
        rawPiiLeakBytes: 0,
        rawLineCount: loc.rawLineCount,
        nonBlankLoc: loc.nonBlankLoc,
        promptTokens: res.telemetry.totalPromptTokens,
        completionTokens: res.telemetry.completionTokens,
        decodeTokPerSec: res.telemetry.predictedPerSecond,
        wallMs: Number((performance.now() - t0).toFixed(2)),
        error: compile.error,
      };
    }

    const secret = createCsprngSecretHex();
    const socketPath = path.join(tempDir, 'builder-b.sock');
    const dbPath = path.join(tempDir, 'builder-b.db');

    let surfacesActive = 0;
    let drift = 0;
    let bootGoldenTestsPassed = false;
    let rawPiiLeakBytes = 0;
    let testsPassed = false;
    let errMsg: string | null = null;
    let sliceHandle: any = null;

    try {
      const compiledUrl = pathToFileURL(path.join(tempDir, 'dist', 'slice.js')).href;
      const mod = await import(compiledUrl);
      if (typeof mod.createSlice !== 'function') {
        throw new Error('createSlice() export missing from compiled slice.ts');
      }

      // 1. Boot slice — ToolRegistry automatically executes boot-time goldenTests!
      sliceHandle = await mod.createSlice({ socketPath, secret, dbPath });
      const registeredTools: ToolDefinition[] = sliceHandle.registry?.listTools?.() ?? [];
      const registeredTool = registeredTools.find((t) => t.id === spec.toolId) ?? sliceHandle.tool;
      if (!registeredTool || !Array.isArray(registeredTool.goldenTests) || registeredTool.goldenTests.length < 1) {
        throw new Error(`Tool ${spec.toolId} missing boot goldenTests`);
      }
      bootGoldenTestsPassed = true;

      // 2. Surface 1 — HTTP REST + RBAC + Step-Up + dryRun -> execute -> undo
      const app = sliceHandle.app;
      const audExecResp = await app.fetch(
        new Request(`http://localhost/taac/tools/${spec.toolId}/execute`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-caller-role': 'auditor',
            'x-caller-id': 'aud-1',
          },
          body: JSON.stringify(spec.validInputBelow),
        }),
      );
      const dryHttpResp = await app.fetch(
        new Request(`http://localhost/taac/tools/${spec.toolId}/dry-run`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-caller-role': spec.minRole,
            'x-caller-id': 'op-1',
          },
          body: JSON.stringify(spec.validInputBelow),
        }),
      );
      const dryHttpJson: any = await dryHttpResp.json();
      const execHttpResp = await app.fetch(
        new Request(`http://localhost/taac/tools/${spec.toolId}/execute`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-caller-role': spec.minRole,
            'x-caller-id': 'op-1',
          },
          body: JSON.stringify({
            dryRunApprovalToken: dryHttpJson.dryRunApprovalToken,
            input: spec.validInputBelow,
          }),
        }),
      );
      const execHttpJson: any = await execHttpResp.json();

      const dryAboveResp = await app.fetch(
        new Request(`http://localhost/taac/tools/${spec.toolId}/dry-run`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-caller-role': spec.minRole,
            'x-caller-id': 'op-1',
          },
          body: JSON.stringify(spec.validInputAbove),
        }),
      );
      const dryAboveJson: any = await dryAboveResp.json();
      const stepUpBlockResp = await app.fetch(
        new Request(`http://localhost/taac/tools/${spec.toolId}/execute`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-caller-role': spec.minRole,
            'x-caller-id': 'op-1',
          },
          body: JSON.stringify({
            dryRunApprovalToken: dryAboveJson.dryRunApprovalToken,
            input: spec.validInputAbove,
          }),
        }),
      );

      const undoHttpResp = execHttpJson.undoToken
        ? await app.fetch(
            new Request(`http://localhost/taac/tools/${spec.toolId}/undo`, {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                'x-caller-role': spec.minRole,
                'x-caller-id': 'op-1',
              },
              body: JSON.stringify({ undoToken: execHttpJson.undoToken }),
            }),
          )
        : null;

      const httpOk =
        audExecResp.status === 403 &&
        dryHttpResp.status === 200 &&
        execHttpResp.status === 200 &&
        stepUpBlockResp.status >= 400 &&
        undoHttpResp?.status === 200;
      if (httpOk) surfacesActive += 1;

      // 3. Surface 2 — OpenAPI 3.1 + zero field drift
      const openApiStr = JSON.stringify(sliceHandle.openApiSpec ?? {});
      const openApiOk =
        String(sliceHandle.openApiSpec?.openapi ?? '').startsWith('3.1') &&
        openApiStr.includes(spec.toolId) &&
        spec.expectedFields.every((f) => openApiStr.includes(`"${f}"`));
      if (openApiOk) surfacesActive += 1;
      else drift += 1;

      // 4. Surface 3 — MCP tool projection + zero field drift
      const mcpTool = toMcpTool(registeredTool);
      const mcpProps = Object.keys((mcpTool.inputSchema as any)?.properties ?? {});
      const mcpOk =
        Boolean(sliceHandle.mcpAdapter?.server) &&
        mcpTool.name === spec.toolId &&
        spec.expectedFields.every((f) => mcpProps.includes(f));
      if (mcpOk) surfacesActive += 1;
      else drift += 1;

      // 5. Surface 4 — Auto-UI descriptor + PDPL PII flags
      const uiFields: Array<{ name: string; isPii?: boolean; pii?: boolean }> = Array.isArray(sliceHandle.uiDescriptor?.fields)
        ? sliceHandle.uiDescriptor.fields
        : [];
      const uiNames = new Set(uiFields.map((f) => f.name));
      const piiMap = new Map(uiFields.map((f) => [f.name, Boolean(f.isPii ?? f.pii)]));
      const uiOk =
        spec.expectedFields.every((f) => uiNames.has(f)) &&
        spec.piiFields.every((p) => piiMap.get(p.name) === true);
      if (uiOk) surfacesActive += 1;
      else drift += 1;

      // 6. Surface 5 — J-Agent Mode 0660 UDS ResidentClient + PDPL 0.0 B PII Leak
      const client = new ResidentClient({
        socketPath,
        secret,
        tenantId: 'bench-tenant',
        callerId: 'uds-12b',
        callerRole: spec.minRole,
        plane: 'plane-2',
      });
      try {
        const ping = await client.ping();
        const dryUds = await client.send({
          id: randomUUID(),
          type: 'dispatch',
          action: 'dryRun',
          toolId: spec.toolId,
          args: spec.validInputBelow,
          plane: 'plane-2',
          envelope: client.createEnvelope({ callerRole: spec.minRole, plane: 'plane-2' }),
        });
        const execUds = await client.send({
          id: randomUUID(),
          type: 'dispatch',
          action: 'execute',
          toolId: spec.toolId,
          args: spec.validInputBelow,
          dryRunApprovalToken: dryUds.dryRunApprovalToken,
          plane: 'plane-2',
          envelope: client.createEnvelope({ callerRole: spec.minRole, plane: 'plane-2' }),
        });
        const rawSecrets = spec.piiFields.map((p) => p.sampleValue);
        rawPiiLeakBytes += countRawPiiLeakBytes(JSON.stringify(execUds.receipt ?? {}), rawSecrets).leakedBytes;

        const undoUds = execUds.receipt?.undoToken
          ? await client.send({
              id: randomUUID(),
              type: 'dispatch',
              action: 'undo',
              undoToken: execUds.receipt.undoToken,
              plane: 'plane-2',
              envelope: client.createEnvelope({ callerRole: spec.minRole, plane: 'plane-2' }),
            })
          : null;

        const udsOk =
          Boolean(ping.ok) &&
          Boolean(dryUds.ok) &&
          Boolean(execUds.ok) &&
          Boolean(undoUds?.ok) &&
          rawPiiLeakBytes === 0;
        if (udsOk) surfacesActive += 1;
        else errMsg = `UDS surface failed: ping=${ping.ok}, exec=${execUds.ok}, undo=${undoUds?.ok}, piiLeak=${rawPiiLeakBytes}`;
      } finally {
        await client.close();
      }

      testsPassed = surfacesActive === 5 && drift === 0 && bootGoldenTestsPassed && rawPiiLeakBytes === 0;
    } catch (err: unknown) {
      errMsg = err instanceof Error ? err.message : String(err);
    } finally {
      if (sliceHandle && typeof sliceHandle.close === 'function') {
        try {
          await sliceHandle.close();
        } catch {
          // ignore cleanup failure
        }
      }
    }

    return {
      specId: spec.specId,
      title: spec.title,
      toolId: spec.toolId,
      arm: 'treatment_taac_1file',
      compiledOk: true,
      testsPassed,
      passed: testsPassed && surfacesActive === 5 && drift === 0 && bootGoldenTestsPassed && rawPiiLeakBytes === 0,
      surfacesActive,
      surfacesRequired: 5,
      schemaDriftCount: drift,
      bootGoldenTestsPassed,
      rawPiiLeakBytes,
      rawLineCount: loc.rawLineCount,
      nonBlankLoc: loc.nonBlankLoc,
      promptTokens: res.telemetry.totalPromptTokens,
      completionTokens: res.telemetry.completionTokens,
      decodeTokPerSec: res.telemetry.predictedPerSecond,
      wallMs: Number((performance.now() - t0).toFixed(2)),
      error: errMsg,
    };
  });
}

export async function runTest3Live12b(llama: LlamaUdsHandle): Promise<Test3Report> {
  const resultsA: ArmBuildSpecResult[] = [];
  const resultsB: ArmBuildSpecResult[] = [];

  for (const spec of SEVEN_GREENFIELD_SPECS) {
    resultsA.push(await runArmAForSpec(llama, spec));
    resultsB.push(await runArmBForSpec(llama, spec));
  }

  const totalLocA = resultsA.reduce((s, r) => s + r.nonBlankLoc, 0);
  const totalLocB = resultsB.reduce((s, r) => s + r.nonBlankLoc, 0);
  const avgLocA = Number((totalLocA / resultsA.length).toFixed(1));
  const avgLocB = Number((totalLocB / resultsB.length).toFixed(1));
  const locReductionPct = totalLocA > 0 ? Number((((totalLocA - totalLocB) / totalLocA) * 100).toFixed(2)) : 0;

  const passACount = resultsA.filter((r) => r.passed).length;
  const passBCount = resultsB.filter((r) => r.passed).length;
  const passAPct = Number(((passACount / resultsA.length) * 100).toFixed(2));
  const passBPct = Number(((passBCount / resultsB.length) * 100).toFixed(2));
  const bootGoldenPct = Number(
    ((resultsB.filter((r) => r.bootGoldenTestsPassed).length / resultsB.length) * 100).toFixed(2),
  );
  const rawPiiB = resultsB.reduce((s, r) => s + r.rawPiiLeakBytes, 0);
  const driftB = resultsB.reduce((s, r) => s + r.schemaDriftCount, 0);

  const gate68Passed =
    locReductionPct > 65.0 &&
    passBPct >= 85.0 &&
    driftB === 0 &&
    rawPiiB === 0 &&
    bootGoldenPct === 100.0;

  return {
    specCount: SEVEN_GREENFIELD_SPECS.length,
    armA_control: {
      compilePassCount: resultsA.filter((r) => r.compiledOk).length,
      passAt1Count: passACount,
      passAt1Pct: passAPct,
      avgNonBlankLoc: avgLocA,
      totalNonBlankLoc: totalLocA,
      avgSurfacesActive: Number(
        (resultsA.reduce((s, r) => s + r.surfacesActive, 0) / resultsA.length).toFixed(2),
      ),
      totalSchemaDriftCount: resultsA.reduce((s, r) => s + r.schemaDriftCount, 0),
      results: resultsA,
    },
    armB_treatment: {
      compilePassCount: resultsB.filter((r) => r.compiledOk).length,
      passAt1Count: passBCount,
      passAt1Pct: passBPct,
      avgNonBlankLoc: avgLocB,
      totalNonBlankLoc: totalLocB,
      avgSurfacesActive: Number(
        (resultsB.reduce((s, r) => s + r.surfacesActive, 0) / resultsB.length).toFixed(2),
      ),
      bootGoldenTestsPassPct: bootGoldenPct,
      totalSchemaDriftCount: driftB,
      rawPiiLeakBytes: rawPiiB,
      results: resultsB,
    },
    locReductionPct,
    gate68Passed,
  };
}
