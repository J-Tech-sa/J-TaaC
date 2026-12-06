/**
 * Challenger Adversarial Stress Suite for @j-tech-sa/taac-http
 *
 * M1_2 Stress Tests:
 * Attack 1: Auditor mutation breach (POST /execute & /undo with X-Caller-Role: auditor) -> 403 ERR_FORBIDDEN
 * Attack 2: Auditor dry-run inspection (POST /dry-run with X-Caller-Role: auditor) -> 200 OK without mutation
 * Attack 3: Privilege escalation (user -> team/admin tools, invalid roles root/superuser) -> 403 ERR_RBAC_DENIED
 * Attack 4: PDPL citizen PII leakage fuzzing (deeply nested, arrays, unions, 0.0 B AI, masks human, unknown pii_ref) -> 400 ERR_UNKNOWN_PII_REF
 * Attack 5: OpenAPI CDN URL crawl (GET /openapi.json full string crawl, 0 CDN, 0 external scripts/fonts/WAN)
 */

import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';

if (!globalThis.crypto || !(globalThis.crypto as any).subtle) {
  (globalThis as any).crypto = webcrypto;
}

import { z } from 'zod';
import {
  ToolRegistry,
  createRuntime,
  InMemoryUndoLedger,
  WebCryptoProvider,
  PiiSessionVault,
  pii,
  TAAC_ERROR_CODES,
  type ToolDefinition,
} from '@j-tech-sa/taac';

import { createHttpAdapter } from '../src/adapter.ts';
import { createTaacClient } from '../src/client.ts';

describe('CHALLENGER M1_2: Adversarial RBAC, PDPL & Zero CDN Stress Test', () => {
  let app: ReturnType<typeof createHttpAdapter>;
  let registry: ToolRegistry;
  let ledger: InMemoryUndoLedger;
  let vault: PiiSessionVault;
  let runtime: ReturnType<typeof createRuntime>;
  let client: ReturnType<typeof createTaacClient>;

  let mockSystemBalance = 500_000;
  let simulatedPreconditionHash = 'hash-v100-baseline';

  // Tool 1: Mutating tool with minRole: 'auditor'
  const mutatingAuditorTool: ToolDefinition = {
    id: 'test.mutating.auditor',
    version: '1.0.0',
    summary: 'Mutating tool with auditor minRole',
    mutates: true,
    policy: { minRole: 'auditor', requireDryRunBeforeExecute: true },
    input: z.object({
      amount: z.number().positive(),
    }),
    output: z.object({
      txId: z.string(),
      newBalance: z.number(),
    }),
    dryRun: async (input) => {
      const inp = input as { amount: number };
      return {
        canExecute: true,
        preconditionStateHash: simulatedPreconditionHash,
        diff: {
          before: { balance: mockSystemBalance },
          after: { balance: mockSystemBalance - inp.amount },
        },
      };
    },
    execute: async (input) => {
      const inp = input as { amount: number };
      mockSystemBalance -= inp.amount;
      return {
        data: { txId: 'TX-AUD-100', newBalance: mockSystemBalance },
        undoPayload: { txId: 'TX-AUD-100', amount: inp.amount },
      };
    },
    undo: async (undoData) => {
      const data = undoData as { amount: number };
      mockSystemBalance += data.amount;
    },
    goldenTests: [
      {
        name: 'golden',
        input: { amount: 100 },
        expectOutput: (o) => (o as { txId: string }).txId === 'TX-AUD-100',
      },
    ],
  };

  // Tool 2: Team-only mutating tool
  const teamOnlyTool: ToolDefinition = {
    id: 'test.team.deploy',
    version: '1.0.0',
    summary: 'Deploy release package (team only)',
    mutates: true,
    policy: { minRole: 'team' },
    input: z.object({
      service: z.string(),
      tag: z.string(),
    }),
    output: z.object({
      deployed: z.boolean(),
    }),
    execute: async () => ({
      data: { deployed: true },
      undoPayload: { revert: true },
    }),
    undo: async () => {},
    goldenTests: [
      {
        name: 'golden',
        input: { service: 'api', tag: 'v1.0' },
        expectOutput: (o) => (o as { deployed: boolean }).deployed === true,
      },
    ],
  };

  // Tool 3: Admin-only mutating tool
  const adminOnlyTool: ToolDefinition = {
    id: 'test.admin.vault.rotate',
    version: '1.0.0',
    summary: 'Rotate master HSM key (admin only)',
    mutates: true,
    policy: { minRole: 'admin' },
    input: z.object({
      keyId: z.string(),
    }),
    output: z.object({
      rotated: z.boolean(),
    }),
    execute: async () => ({
      data: { rotated: true },
      undoPayload: { revertKey: true },
    }),
    undo: async () => {},
    goldenTests: [
      {
        name: 'golden',
        input: { keyId: 'hsm-01' },
        expectOutput: (o) => (o as { rotated: boolean }).rotated === true,
      },
    ],
  };

  // Tool 4: Read-only tool with minRole: 'auditor'
  const readOnlyAuditorTool: ToolDefinition = {
    id: 'test.readonly.audit.logs',
    version: '1.0.0',
    summary: 'Inspect audit trail',
    mutates: false,
    policy: { minRole: 'auditor' },
    input: z.object({
      query: z.string(),
    }),
    output: z.object({
      entries: z.array(z.string()),
    }),
    execute: async () => ({
      data: { entries: ['entry-1', 'entry-2'] },
    }),
    goldenTests: [
      {
        name: 'golden',
        input: { query: 'test' },
        expectOutput: (o) => (o as { entries: string[] }).entries.length === 2,
      },
    ],
  };

  // Tool 5: Deeply nested, array, and union PII test tool
  const nestedPiiTool: ToolDefinition = {
    id: 'test.citizen.deep.dossier',
    version: '1.0.0',
    summary: 'Comprehensive citizen dossier with nested PII',
    mutates: false,
    policy: { minRole: 'user' },
    input: z.object({
      citizen: z.object({
        profile: z.object({
          nationalId: pii(z.string().regex(/^[12]\d{9}$/), {
            category: 'saudi_national_id',
            redaction: 'mask',
          }),
          phone: pii(z.string(), {
            category: 'phone',
            redaction: 'mask',
          }),
        }),
        contacts: z.array(
          z.object({
            label: z.string(),
            email: pii(z.string().email(), {
              category: 'email',
              redaction: 'mask',
            }),
          })
        ),
      }),
      financials: z.object({
        accounts: z.array(
          z.object({
            bankName: z.string(),
            iban: pii(z.string().startsWith('SA'), {
              category: 'saudi_iban',
              redaction: 'mask',
            }),
          })
        ),
      }),
      identities: z.array(
        z.union([
          z.object({
            kind: z.literal('citizen'),
            nationalId: pii(z.string(), {
              category: 'saudi_national_id',
              redaction: 'mask',
            }),
          }),
          z.object({
            kind: z.literal('resident'),
            iqama: pii(z.string(), {
              category: 'iqama',
              redaction: 'mask',
            }),
          }),
        ])
      ),
    }),
    output: z.object({
      citizen: z.object({
        profile: z.object({
          nationalId: pii(z.string(), {
            category: 'saudi_national_id',
            redaction: 'mask',
          }),
          phone: pii(z.string(), {
            category: 'phone',
            redaction: 'mask',
          }),
        }),
        contacts: z.array(
          z.object({
            label: z.string(),
            email: pii(z.string(), {
              category: 'email',
              redaction: 'mask',
            }),
          })
        ),
      }),
      financials: z.object({
        accounts: z.array(
          z.object({
            bankName: z.string(),
            iban: pii(z.string(), {
              category: 'saudi_iban',
              redaction: 'mask',
            }),
          })
        ),
      }),
      identities: z.array(
        z.union([
          z.object({
            kind: z.literal('citizen'),
            nationalId: pii(z.string(), {
              category: 'saudi_national_id',
              redaction: 'mask',
            }),
          }),
          z.object({
            kind: z.literal('resident'),
            iqama: pii(z.string(), {
              category: 'iqama',
              redaction: 'mask',
            }),
          }),
        ])
      ),
      referenceNumber: z.string(),
    }),
    execute: async (input) => {
      const inp = input as any;
      return {
        data: {
          citizen: inp.citizen,
          financials: inp.financials,
          identities: inp.identities,
          referenceNumber: 'REF-2026-CHALLENGE-01',
        },
      };
    },
    goldenTests: [
      {
        name: 'golden',
        input: {
          citizen: {
            profile: { nationalId: '1099887766', phone: '+966-50123-4567' },
            contacts: [{ label: 'primary', email: 'citizen@j-tech.sa' }],
          },
          financials: {
            accounts: [{ bankName: 'Alinma', iban: 'SA1234567890123456789012' }],
          },
          identities: [{ kind: 'citizen', nationalId: '1099887766' }],
        },
        expectOutput: (o) => (o as any).referenceNumber === 'REF-2026-CHALLENGE-01',
      },
    ],
  };

  before(async () => {
    registry = new ToolRegistry();
    await registry.registerTool(mutatingAuditorTool);
    await registry.registerTool(teamOnlyTool);
    await registry.registerTool(adminOnlyTool);
    await registry.registerTool(readOnlyAuditorTool);
    await registry.registerTool(nestedPiiTool);

    // Note: Boot-time golden tests ran during registration, executing golden test with amount 100
    // so mockSystemBalance is 499,900
    assert.equal(mockSystemBalance, 499_900);

    ledger = new InMemoryUndoLedger();
    vault = new PiiSessionVault('challenger-pii-secret-2026');

    runtime = createRuntime({
      registry,
      undoLedger: ledger,
      piiVault: vault,
      systemSecret: 'challenger-system-secret-2026',
      crypto: new WebCryptoProvider(),
    });

    app = createHttpAdapter(runtime, {
      basePath: '/taac',
      allowUnverifiedClaimsForDev: true,
      contextFactory: () => ({
        computeStateHash: async () => simulatedPreconditionHash,
      }),
    });

    client = createTaacClient('http://localhost/taac', {
      fetch: (url, init) => app.request(url, init),
    });
  });

  /* ========================================================================= */
  /* ATTACK 1: Auditor Mutation Breach                                         */
  /* ========================================================================= */
  describe('Attack 1: Auditor Mutation Breach', () => {
    it('auditor attempting POST /taac/tools/:toolId/execute fails closed with 403 ERR_FORBIDDEN', async () => {
      const balanceBefore = mockSystemBalance;
      const res = await app.request('/taac/tools/test.mutating.auditor/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-caller-role': 'auditor',
        },
        body: JSON.stringify({ amount: 1000 }),
      });

      assert.equal(res.status, 403);
      const body = (await res.json()) as any;
      assert.equal(body.error.code, TAAC_ERROR_CODES.ERR_FORBIDDEN);
      assert.ok(body.error.message.includes('Auditors are strictly read-only'));
      // Verify zero mutation occurred
      assert.equal(mockSystemBalance, balanceBefore);
    });

    it('auditor presenting a valid dryRunApprovalToken STILL fails closed on execute with 403 ERR_FORBIDDEN', async () => {
      const balanceBefore = mockSystemBalance;
      // 1. Auditor obtains a valid dryRun token
      const dryRes = await app.request('/taac/tools/test.mutating.auditor/dry-run', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-caller-role': 'auditor',
        },
        body: JSON.stringify({ amount: 5000 }),
      });
      assert.equal(dryRes.status, 200);
      const dryBody = (await dryRes.json()) as any;
      assert.ok(dryBody.dryRunApprovalToken);

      // 2. Auditor tries to bypass mutation restriction using the valid token
      const execRes = await app.request('/taac/tools/test.mutating.auditor/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-caller-role': 'auditor',
          'x-dryrun-approval-token': dryBody.dryRunApprovalToken,
        },
        body: JSON.stringify({ amount: 5000 }),
      });

      assert.equal(execRes.status, 403);
      const execBody = (await execRes.json()) as any;
      assert.equal(execBody.error.code, TAAC_ERROR_CODES.ERR_FORBIDDEN);
      // Balance remains untouched
      assert.equal(mockSystemBalance, balanceBefore);
    });

    it('auditor attempting POST /taac/tools/:toolId/undo fails closed with 403 ERR_FORBIDDEN', async () => {
      const res = await app.request('/taac/tools/test.mutating.auditor/undo', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-caller-role': 'auditor',
        },
        body: JSON.stringify({ undoToken: 'undo-fake-token' }),
      });

      assert.equal(res.status, 403);
      const body = (await res.json()) as any;
      assert.equal(body.error.code, TAAC_ERROR_CODES.ERR_FORBIDDEN);
      assert.ok(body.error.message.includes('Auditors are strictly read-only'));
    });

    it('auditor attempting POST /taac/undo fails closed with 403 ERR_FORBIDDEN', async () => {
      const res = await app.request('/taac/undo', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-caller-role': 'auditor',
        },
        body: JSON.stringify({ undoToken: 'undo-fake-token' }),
      });

      assert.equal(res.status, 403);
      const body = (await res.json()) as any;
      assert.equal(body.error.code, TAAC_ERROR_CODES.ERR_FORBIDDEN);
      assert.ok(body.error.message.includes('Auditors are strictly read-only'));
    });

    it('auditor using mixed-case X-Caller-Role: AUDITOR or x-role: auditor is normalized and blocked with 403', async () => {
      const res1 = await app.request('/taac/undo', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-caller-role': 'AUDITOR',
        },
        body: JSON.stringify({ undoToken: 'undo-fake-token' }),
      });
      assert.equal(res1.status, 403);

      const res2 = await app.request('/taac/undo', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-role': 'auditor',
        },
        body: JSON.stringify({ undoToken: 'undo-fake-token' }),
      });
      assert.equal(res2.status, 403);
    });

    it('auditor CAN execute read-only tools (mutates: false) returning 200 OK', async () => {
      const res = await app.request('/taac/tools/test.readonly.audit.logs/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-caller-role': 'auditor',
        },
        body: JSON.stringify({ query: 'fetch-audit' }),
      });

      assert.equal(res.status, 200);
      const body = (await res.json()) as any;
      assert.equal(body.toolId, 'test.readonly.audit.logs');
      assert.equal(body.data.entries.length, 2);
    });
  });

  /* ========================================================================= */
  /* ATTACK 2: Auditor Dry-Run Inspection                                      */
  /* ========================================================================= */
  describe('Attack 2: Auditor Dry-Run Inspection', () => {
    it('auditor CAN call POST /taac/tools/:toolId/dry-run (200 OK) to inspect diffs', async () => {
      const initialBalance = mockSystemBalance;

      const res = await app.request('/taac/tools/test.mutating.auditor/dry-run', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-caller-role': 'auditor',
        },
        body: JSON.stringify({ amount: 15_000 }),
      });

      assert.equal(res.status, 200);
      const receipt = (await res.json()) as any;
      assert.equal(receipt.canExecute, true);
      assert.equal(receipt.preconditionStateHash, simulatedPreconditionHash);
      assert.ok(receipt.dryRunApprovalToken);
      assert.deepEqual(receipt.diff, {
        before: { balance: initialBalance },
        after: { balance: initialBalance - 15_000 },
      });

      // Crucial invariant: state must NOT have been mutated
      assert.equal(mockSystemBalance, initialBalance);
    });
  });

  /* ========================================================================= */
  /* ATTACK 3: Privilege Escalation & Invalid Roles                            */
  /* ========================================================================= */
  describe('Attack 3: Privilege Escalation & Invalid Roles', () => {
    it('caller role "user" calling team tool fails with 403 ERR_RBAC_DENIED', async () => {
      const res = await app.request('/taac/tools/test.team.deploy/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-caller-role': 'user',
        },
        body: JSON.stringify({ service: 'auth', tag: 'v2' }),
      });

      assert.equal(res.status, 403);
      const body = (await res.json()) as any;
      assert.equal(body.error.code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);
    });

    it('caller role "user" calling admin tool fails with 403 ERR_RBAC_DENIED', async () => {
      const res = await app.request('/taac/tools/test.admin.vault.rotate/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-caller-role': 'user',
        },
        body: JSON.stringify({ keyId: 'hsm-02' }),
      });

      assert.equal(res.status, 403);
      const body = (await res.json()) as any;
      assert.equal(body.error.code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);
    });

    it('caller role "team" calling admin tool fails with 403 ERR_RBAC_DENIED', async () => {
      const res = await app.request('/taac/tools/test.admin.vault.rotate/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-caller-role': 'team',
        },
        body: JSON.stringify({ keyId: 'hsm-03' }),
      });

      assert.equal(res.status, 403);
      const body = (await res.json()) as any;
      assert.equal(body.error.code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);
    });

    it('invalid role "root" fails closed with 403 ERR_RBAC_DENIED', async () => {
      const res = await app.request('/taac/catalog', {
        headers: { 'x-caller-role': 'root' },
      });

      assert.equal(res.status, 403);
      const body = (await res.json()) as any;
      assert.equal(body.error.code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);
      assert.ok(body.error.message.includes("Invalid caller role: 'root'"));
    });

    it('invalid role "superuser" fails closed with 403 ERR_RBAC_DENIED', async () => {
      const res = await app.request('/taac/catalog', {
        headers: { 'x-caller-role': 'superuser' },
      });

      assert.equal(res.status, 403);
      const body = (await res.json()) as any;
      assert.equal(body.error.code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);
      assert.ok(body.error.message.includes("Invalid caller role: 'superuser'"));
    });

    it('invalid role injection via x-role: "admin; DROP TABLE" fails with 403 ERR_RBAC_DENIED', async () => {
      const res = await app.request('/taac/catalog', {
        headers: { 'x-role': 'admin; DROP TABLE' },
      });

      assert.equal(res.status, 403);
      const body = (await res.json()) as any;
      assert.equal(body.error.code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);
    });

    it('catalog filtering prevents lower roles from seeing unauthorized tools', async () => {
      // User role: should not see admin or team tools
      const userCatRes = await app.request('/taac/catalog', {
        headers: { 'x-caller-role': 'user' },
      });
      assert.equal(userCatRes.status, 200);
      const userCat = (await userCatRes.json()) as any;
      const userToolIds = userCat.tools.map((t: any) => t.id);
      assert.ok(!userToolIds.includes('test.admin.vault.rotate'));
      assert.ok(!userToolIds.includes('test.team.deploy'));

      // Team role: can see team tool, but not admin tool
      const teamCatRes = await app.request('/taac/catalog', {
        headers: { 'x-caller-role': 'team' },
      });
      assert.equal(teamCatRes.status, 200);
      const teamCat = (await teamCatRes.json()) as any;
      const teamToolIds = teamCat.tools.map((t: any) => t.id);
      assert.ok(teamToolIds.includes('test.team.deploy'));
      assert.ok(!teamToolIds.includes('test.admin.vault.rotate'));

      // Admin role: sees all tools
      const adminCatRes = await app.request('/taac/catalog', {
        headers: { 'x-caller-role': 'admin' },
      });
      assert.equal(adminCatRes.status, 200);
      const adminCat = (await adminCatRes.json()) as any;
      const adminToolIds = adminCat.tools.map((t: any) => t.id);
      assert.ok(adminToolIds.includes('test.team.deploy'));
      assert.ok(adminToolIds.includes('test.admin.vault.rotate'));
    });
  });

  /* ========================================================================= */
  /* ATTACK 4: PDPL Citizen PII Leakage Fuzzing                                */
  /* ========================================================================= */
  describe('Attack 4: PDPL Citizen PII Leakage Fuzzing', () => {
    const rawCitizenNId = '1099887766';
    const rawPhone = '+966-50123-4567';
    const rawEmail = 'citizen@j-tech.sa';
    const rawIban = 'SA1234567890123456789012';
    const rawIqama = '2099887766';

    const testPayload = {
      citizen: {
        profile: {
          nationalId: rawCitizenNId,
          phone: rawPhone,
        },
        contacts: [
          { label: 'work', email: rawEmail },
        ],
      },
      financials: {
        accounts: [
          { bankName: 'Al Rajhi', iban: rawIban },
        ],
      },
      identities: [
        { kind: 'citizen', nationalId: rawCitizenNId },
        { kind: 'resident', iqama: rawIqama },
      ],
    };

    it('when X-Recipient: ai, exactly 0.0 B raw citizen PII appears in response (pii_ref handles only)', async () => {
      const res = await app.request('/taac/tools/test.citizen.deep.dossier/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-recipient': 'ai',
          'x-caller-role': 'user',
        },
        body: JSON.stringify(testPayload),
      });

      assert.equal(res.status, 200);
      const responseText = await res.text();

      // Zero raw PII in string output
      assert.ok(!responseText.includes(rawCitizenNId), 'Raw nationalId must NOT appear in AI response');
      assert.ok(!responseText.includes(rawPhone), 'Raw phone must NOT appear in AI response');
      assert.ok(!responseText.includes(rawEmail), 'Raw email must NOT appear in AI response');
      assert.ok(!responseText.includes(rawIban), 'Raw IBAN must NOT appear in AI response');
      assert.ok(!responseText.includes(rawIqama), 'Raw Iqama must NOT appear in AI response');

      const body = JSON.parse(responseText);
      const data = body.data;

      // Verify pii_ref tokenization across nested object
      assert.match(data.citizen.profile.nationalId, /^pii_ref:[a-f0-9]+$/);
      assert.match(data.citizen.profile.phone, /^pii_ref:[a-f0-9]+$/);

      // Verify pii_ref tokenization inside array of objects
      assert.match(data.citizen.contacts[0].email, /^pii_ref:[a-f0-9]+$/);
      assert.match(data.financials.accounts[0].iban, /^pii_ref:[a-f0-9]+$/);

      // Verify pii_ref tokenization inside array of unions
      assert.match(data.identities[0].nationalId, /^pii_ref:[a-f0-9]+$/);
      assert.match(data.identities[1].iqama, /^pii_ref:[a-f0-9]+$/);

      // Non-PII fields preserved
      assert.equal(data.citizen.contacts[0].label, 'work');
      assert.equal(data.financials.accounts[0].bankName, 'Al Rajhi');
      assert.equal(data.referenceNumber, 'REF-2026-CHALLENGE-01');
    });

    it('when X-Recipient: human, formatted masks appear for all PII categories', async () => {
      const res = await app.request('/taac/tools/test.citizen.deep.dossier/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-recipient': 'human',
          'x-caller-role': 'user',
        },
        body: JSON.stringify(testPayload),
      });

      assert.equal(res.status, 200);
      const responseText = await res.text();

      // Zero raw PII in string output
      assert.ok(!responseText.includes(rawCitizenNId));
      assert.ok(!responseText.includes(rawPhone));
      assert.ok(!responseText.includes(rawEmail));
      assert.ok(!responseText.includes(rawIban));
      assert.ok(!responseText.includes(rawIqama));

      const body = JSON.parse(responseText);
      const data = body.data;

      // Check formatted masks
      assert.equal(data.citizen.profile.nationalId, '1******766');
      assert.equal(data.citizen.profile.phone, '+966-5****-4567');
      assert.equal(data.citizen.contacts[0].email, 'c***@j-tech.sa');
      assert.equal(data.financials.accounts[0].iban, 'SA******************9012');
      assert.equal(data.identities[0].nationalId, '1******766');
      assert.equal(data.identities[1].iqama, '2******766');
    });

    it('inbound unknown handle pii_ref:deadbeef00000000 is rejected with 400 ERR_UNKNOWN_PII_REF', async () => {
      const bogusPayload = {
        citizen: {
          profile: {
            nationalId: 'pii_ref:deadbeef00000000',
            phone: rawPhone,
          },
          contacts: [{ label: 'work', email: rawEmail }],
        },
        financials: {
          accounts: [{ bankName: 'Alinma', iban: rawIban }],
        },
        identities: [{ kind: 'citizen', nationalId: rawCitizenNId }],
      };

      const res = await app.request('/taac/tools/test.citizen.deep.dossier/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-caller-role': 'user',
        },
        body: JSON.stringify(bogusPayload),
      });

      assert.equal(res.status, 400);
      const body = (await res.json()) as any;
      assert.equal(body.error.code, TAAC_ERROR_CODES.ERR_UNKNOWN_PII_REF);
      assert.ok(body.error.message.includes('pii_ref:deadbeef00000000'));
    });

    it('inbound unknown handle nested inside array is rejected with 400 ERR_UNKNOWN_PII_REF', async () => {
      const bogusPayload = {
        citizen: {
          profile: {
            nationalId: rawCitizenNId,
            phone: rawPhone,
          },
          contacts: [{ label: 'work', email: 'pii_ref:deadbeefcafebabe' }],
        },
        financials: {
          accounts: [{ bankName: 'Alinma', iban: rawIban }],
        },
        identities: [{ kind: 'citizen', nationalId: rawCitizenNId }],
      };

      const res = await app.request('/taac/tools/test.citizen.deep.dossier/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-caller-role': 'user',
        },
        body: JSON.stringify(bogusPayload),
      });

      assert.equal(res.status, 400);
      const body = (await res.json()) as any;
      assert.equal(body.error.code, TAAC_ERROR_CODES.ERR_UNKNOWN_PII_REF);
    });

    it('X-Recipient: mcp and uds also enforce 0.0 B raw PII (pii_ref handles)', async () => {
      for (const rec of ['mcp', 'uds'] as const) {
        const res = await app.request('/taac/tools/test.citizen.deep.dossier/execute', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-recipient': rec,
            'x-caller-role': 'user',
          },
          body: JSON.stringify(testPayload),
        });

        assert.equal(res.status, 200);
        const text = await res.text();
        assert.ok(!text.includes(rawCitizenNId), `Raw nationalId must NOT leak for recipient ${rec}`);
        assert.ok(!text.includes(rawPhone), `Raw phone must NOT leak for recipient ${rec}`);
        assert.ok(!text.includes(rawEmail), `Raw email must NOT leak for recipient ${rec}`);

        const data = JSON.parse(text).data;
        assert.match(data.citizen.profile.nationalId, /^pii_ref:[a-f0-9]+$/);
      }
    });

    it('unrecognized or malicious X-Recipient header defaults safely to ai mode (0.0 B raw PII fail-closed)', async () => {
      const res = await app.request('/taac/tools/test.citizen.deep.dossier/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-recipient': 'raw_unredacted_bypass',
          'x-caller-role': 'user',
        },
        body: JSON.stringify(testPayload),
      });

      assert.equal(res.status, 200);
      const text = await res.text();
      assert.ok(!text.includes(rawCitizenNId), 'Raw nationalId must NOT leak on unknown recipient');
      assert.ok(!text.includes(rawPhone), 'Raw phone must NOT leak on unknown recipient');
      assert.ok(!text.includes(rawEmail), 'Raw email must NOT leak on unknown recipient');

      const data = JSON.parse(text).data;
      assert.match(data.citizen.profile.nationalId, /^pii_ref:[a-f0-9]+$/);
    });

    it('valid pii_ref handles round-trip successfully through inbound RAM detokenization', async () => {
      // 1. Get tokens from AI mode
      const res1 = await app.request('/taac/tools/test.citizen.deep.dossier/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-recipient': 'ai',
          'x-caller-role': 'user',
        },
        body: JSON.stringify(testPayload),
      });
      assert.equal(res1.status, 200);
      const data1 = (await res1.json()) as any;
      const nIdHandle = data1.data.citizen.profile.nationalId;
      const phoneHandle = data1.data.citizen.profile.phone;
      const emailHandle = data1.data.citizen.contacts[0].email;
      const ibanHandle = data1.data.financials.accounts[0].iban;

      // 2. Feed handles back as input with human recipient
      const res2 = await app.request('/taac/tools/test.citizen.deep.dossier/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-recipient': 'human',
          'x-caller-role': 'user',
        },
        body: JSON.stringify({
          citizen: {
            profile: { nationalId: nIdHandle, phone: phoneHandle },
            contacts: [{ label: 'work', email: emailHandle }],
          },
          financials: {
            accounts: [{ bankName: 'Al Rajhi', iban: ibanHandle }],
          },
          identities: [
            { kind: 'citizen', nationalId: nIdHandle },
            { kind: 'resident', iqama: rawIqama },
          ],
        }),
      });

      assert.equal(res2.status, 200);
      const data2 = (await res2.json()) as any;
      // Inbound detokenization restored raw values, and human recipient applied masks
      assert.equal(data2.data.citizen.profile.nationalId, '1******766');
      assert.equal(data2.data.citizen.profile.phone, '+966-5****-4567');
      assert.equal(data2.data.citizen.contacts[0].email, 'c***@j-tech.sa');
      assert.equal(data2.data.financials.accounts[0].iban, 'SA******************9012');
    });
  });

  /* ========================================================================= */
  /* ATTACK 5: OpenAPI CDN URL Crawl & Zero External Call Verification         */
  /* ========================================================================= */
  describe('Attack 5: OpenAPI CDN URL Crawl & Zero External Dependency', () => {
    it('crawls GET /taac/openapi.json and verifies zero CDN hostnames, external scripts, or fonts', async () => {
      const res = await app.request('/taac/openapi.json');
      assert.equal(res.status, 200);

      const specText = await res.text();
      const spec = JSON.parse(specText);

      // Verify OpenAPI metadata
      assert.equal(spec.openapi, '3.1.0');
      assert.ok(spec.paths);
      assert.ok(spec.components);

      // 1. Check prohibited CDN and analytics signatures
      const BANNED_PATTERNS = [
        /cdn\.jsdelivr\.net/i,
        /unpkg\.com/i,
        /cdnjs\.cloudflare\.com/i,
        /fonts\.googleapis\.com/i,
        /fonts\.gstatic\.com/i,
        /swagger\.io/i,
        /petstore\.swagger\.io/i,
        /posthog/i,
        /sentry/i,
        /google-analytics/i,
        /<script/i,
        /<link/i,
        /@import/i,
      ];

      for (const pattern of BANNED_PATTERNS) {
        assert.ok(!pattern.test(specText), `Found banned pattern ${pattern} in OpenAPI spec`);
      }

      // 2. Deep recursive crawl of every string in the JSON tree
      const collectedUrls: string[] = [];
      function crawl(val: unknown, currentPath: string) {
        if (typeof val === 'string') {
          // Check for http:// or https://
          if (val.includes('http://') || val.includes('https://')) {
            collectedUrls.push(`${currentPath}: ${val}`);
          }
        } else if (Array.isArray(val)) {
          val.forEach((item, idx) => crawl(item, `${currentPath}[${idx}]`));
        } else if (val && typeof val === 'object') {
          for (const [k, v] of Object.entries(val)) {
            crawl(v, `${currentPath}.${k}`);
          }
        }
      }

      crawl(spec, 'root');

      // Filter out official schema dialect URI if present (e.g. json-schema.org draft-2020-12 identifier)
      const rogueUrls = collectedUrls.filter(
        (entry) => !entry.includes('json-schema.org') && !entry.includes('127.0.0.1') && !entry.includes('localhost')
      );

      assert.equal(
        rogueUrls.length,
        0,
        `Detected rogue external URLs in OpenAPI spec: ${JSON.stringify(rogueUrls, null, 2)}`
      );
    });
  });
});
