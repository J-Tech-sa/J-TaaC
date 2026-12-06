import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';

if (!globalThis.crypto) {
  (globalThis as any).crypto = webcrypto;
}

import {
  z,
  defineTool,
  definePort,
  createCanonicalStateHasher,
  ToolRegistry,
  createRegistry,
  createRuntime,
  InMemoryUndoLedger,
  toUiFormDescriptor,
  pii,
  extractPiiFieldPaths,
  PiiSessionVault,
  scrubErrorForVault,
  TaacError,
  TAAC_ERROR_CODES,
  generateCsprngHex,
  type PortContract,
  type ToolContext,
} from '../src/index.ts';

interface ReleaseStorePort {
  getRelease(id: string): { id: string; tag: string; status: 'staged' | 'live' } | undefined;
  setRelease(id: string, record: { id: string; tag: string; status: 'staged' | 'live' }): void;
}

describe('J-TaaC v0.2.0 Kernel Ergonomics Enhancements (Core)', () => {
  function createCtx(overrides?: Partial<ToolContext>): ToolContext {
    return {
      tenantId: 'tenant-ksa-v02',
      callerId: 'eng-lead-01',
      callerRole: 'admin',
      idempotencyKey: `idemp-${Date.now().toString(36)}-${generateCsprngHex(6)}`,
      ports: {},
      computeStateHash: async () => '',
      nowIso: () => new Date().toISOString(),
      nowMs: () => Date.now(),
      ...overrides,
    };
  }

  describe('1. Isomorphic definePort<TPort>() & First-Class RuntimeOptions.ports Propagation', () => {
    it('definePort<TPort>() returns a frozen PortContract descriptor with zero runtime overhead', () => {
      const releasePort: PortContract<ReleaseStorePort> = definePort<ReleaseStorePort>({
        id: 'workflow.releaseStore',
        summary: 'In-memory release state repository port',
      });

      assert.equal(releasePort.id, 'workflow.releaseStore');
      assert.equal(releasePort.summary, 'In-memory release state repository port');
      assert.equal(Object.isFrozen(releasePort), true);
    });

    it('propagates RuntimeOptions.ports across dryRun, execute, and undo without per-tool attachment even when context.ports is {}', async () => {
      const store = new Map<string, { id: string; tag: string; status: 'staged' | 'live' }>([
        ['rel-1', { id: 'rel-1', tag: 'v1.0.0', status: 'staged' }],
      ]);

      const runtimePorts: { releaseStore: ReleaseStorePort } = {
        releaseStore: {
          getRelease: (id) => store.get(id),
          setRelease: (id, rec) => {
            store.set(id, rec);
          },
        },
      };

      // Note: tool does NOT attach `ports` on the ToolDefinition
      const promoteTool = defineTool({
        id: 'release.promote',
        version: '1.0.0',
        summary: 'Promote staged release to live.',
        mutates: true,
        policy: { minRole: 'team', plane: 'plane-2', requireDryRunBeforeExecute: true },
        input: z.object({ releaseId: z.string() }),
        output: z.object({ releaseId: z.string(), status: z.enum(['staged', 'live']) }),
        dryRun: async (input, ctx) => {
          const current = (ctx.ports as typeof runtimePorts).releaseStore.getRelease(input.releaseId);
          return {
            canExecute: Boolean(current),
            preconditionStateHash: await ctx.computeStateHash(input),
            diff: { before: current ?? null, after: current ? { ...current, status: 'live' } : null },
            reversible: true,
          };
        },
        execute: async (input, ctx) => {
          const prev = (ctx.ports as typeof runtimePorts).releaseStore.getRelease(input.releaseId);
          if (!prev) throw new Error(`Release ${input.releaseId} not found`);
          const next = { ...prev, status: 'live' as const };
          (ctx.ports as typeof runtimePorts).releaseStore.setRelease(input.releaseId, next);
          return {
            data: { releaseId: input.releaseId, status: next.status },
            undoPayload: { releaseId: input.releaseId, previous: prev },
          };
        },
        undo: async (payload: any, ctx) => {
          (ctx.ports as typeof runtimePorts).releaseStore.setRelease(
            payload.releaseId,
            payload.previous
          );
        },
        goldenTests: [
          {
            name: 'promotes and rolls back release',
            input: { releaseId: 'rel-boot' },
            verifyUndo: true,
            mockPorts: () => {
              const bootMap = new Map<string, { id: string; tag: string; status: 'staged' | 'live' }>([
                ['rel-boot', { id: 'rel-boot', tag: 'v0.1.0', status: 'staged' }],
              ]);
              return {
                releaseStore: {
                  getRelease: (id: string) => bootMap.get(id),
                  setRelease: (id: string, r: any) => bootMap.set(id, r),
                },
                computeStateHash: async (inp: { releaseId: string }) =>
                  JSON.stringify(bootMap.get(inp.releaseId)),
              };
            },
            expectOutput: (out) => out.status === 'live',
          },
        ],
      });

      const registry = await createRegistry({ tools: [promoteTool] });
      const runtime = createRuntime({
        registry,
        undoLedger: new InMemoryUndoLedger(),
        ports: runtimePorts,
      });

      // Context has empty `ports: {}` (matching HTTP/MCP adapter initialization)
      const ctx = createCtx({ ports: {} });
      const preview = await runtime.dryRun('release.promote', ctx, { releaseId: 'rel-1' });
      assert.equal(preview.canExecute, true);
      assert.ok(preview.dryRunApprovalToken);

      const receipt = await runtime.execute(
        'release.promote',
        ctx,
        { releaseId: 'rel-1' },
        { dryRunApprovalToken: preview.dryRunApprovalToken }
      );
      assert.equal(receipt.data.status, 'live');
      assert.equal(store.get('rel-1')?.status, 'live');
      assert.ok(receipt.undoToken);

      await runtime.undo(receipt.undoToken!);
      assert.equal(store.get('rel-1')?.status, 'staged');
    });
  });

  describe('2. createCanonicalStateHasher() Omitted-Version TOCTOU Protection', () => {
    it('detects concurrent store or revisionHash drift with 409 ERR_DRYRUN_STATE_DRIFT even when expectedVersion is omitted', async () => {
      const store = new Map<string, { id: string; seats: number; version: number }>([
        ['booking-1', { id: 'booking-1', seats: 2, version: 1 }],
      ]);
      let worktreeHeadHash = 'git-rev-aaa111';

      const computeStateHash = createCanonicalStateHasher({
        snapshotState: (input: any) => store.get(input?.bookingId),
        getRevisionHash: () => worktreeHeadHash,
      });

      const updateBookingTool = defineTool({
        id: 'booking.updateSeats',
        version: '1.0.0',
        summary: 'Update booking seat count.',
        mutates: true,
        policy: { minRole: 'team', plane: 'plane-2', requireDryRunBeforeExecute: true },
        input: z.object({
          bookingId: z.string(),
          seats: z.number().int().min(1),
          expectedVersion: z.number().int().optional(),
        }),
        output: z.object({ bookingId: z.string(), seats: z.number(), version: z.number() }),
        dryRun: async (input, ctx) => ({
          canExecute: true,
          preconditionStateHash: await ctx.computeStateHash(input),
          diff: { before: store.get(input.bookingId), after: { seats: input.seats } },
          reversible: true,
        }),
        execute: async (input) => {
          const curr = store.get(input.bookingId)!;
          const next = { ...curr, seats: input.seats, version: curr.version + 1 };
          store.set(input.bookingId, next);
          return { data: { bookingId: next.id, seats: next.seats, version: next.version } };
        },
        undo: async () => {},
        goldenTests: [
          {
            name: 'updates seats',
            input: { bookingId: 'booking-1', seats: 4 },
            expectOutput: (o) => o.seats === 4,
          },
        ],
      });

      const registry = await createRegistry({ tools: [updateBookingTool] });
      const runtime = createRuntime({
        registry,
        undoLedger: new InMemoryUndoLedger(),
        computeStateHash,
      });

      // Reset store after boot goldenTest
      store.set('booking-1', { id: 'booking-1', seats: 2, version: 1 });

      const ctx = createCtx();
      // Notice: expectedVersion is omitted in both dryRun and execute!
      const preview1 = await runtime.dryRun('booking.updateSeats', ctx, {
        bookingId: 'booking-1',
        seats: 5,
      });

      // Simulate concurrent store mutation before execute
      store.set('booking-1', { id: 'booking-1', seats: 9, version: 2 });

      await assert.rejects(
        async () =>
          runtime.execute(
            'booking.updateSeats',
            ctx,
            { bookingId: 'booking-1', seats: 5 },
            { dryRunApprovalToken: preview1.dryRunApprovalToken }
          ),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT);
          assert.equal(err.statusCode, 409);
          return true;
        }
      );

      // Now preview again and mutate only git revision hash before execute
      const preview2 = await runtime.dryRun('booking.updateSeats', ctx, {
        bookingId: 'booking-1',
        seats: 5,
      });
      worktreeHeadHash = 'git-rev-bbb222';

      await assert.rejects(
        async () =>
          runtime.execute(
            'booking.updateSeats',
            ctx,
            { bookingId: 'booking-1', seats: 5 },
            { dryRunApprovalToken: preview2.dryRunApprovalToken }
          ),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT);
          assert.equal(err.statusCode, 409);
          return true;
        }
      );

      // Preview and execute with stable store + revision succeeds
      const preview3 = await runtime.dryRun('booking.updateSeats', ctx, {
        bookingId: 'booking-1',
        seats: 5,
      });
      const committed = await runtime.execute(
        'booking.updateSeats',
        ctx,
        { bookingId: 'booking-1', seats: 5 },
        { dryRunApprovalToken: preview3.dryRunApprovalToken }
      );
      assert.equal(committed.data.seats, 5);
    });
  });

  describe('3. ToolPolicy.requiresStepUp & RuntimeOptions.verifyStepUp for Reversible Cutovers', () => {
    it('enforces BOTH dryRunApprovalToken and verifyStepUp on reversible cutover tools with undo and exposes UI/DryRun metadata', async () => {
      const consumedTotpCodes = new Set<string>();
      const validTotpSecretCode = '482910';
      let activeRelease = 'v1.0.0';

      const releaseApplyTool = defineTool({
        id: 'release.apply',
        version: '1.0.0',
        summary: 'Apply release cutover with TOTP step-up.',
        mutates: true,
        policy: {
          minRole: 'team',
          plane: 'plane-2',
          requireDryRunBeforeExecute: true,
          requiresStepUp: (input: { targetTag: string; prodCutover: boolean }) =>
            Boolean(input.prodCutover),
          stepUpReason: 'Production release cutover requires RFC 6238 TOTP verification',
        },
        input: z.object({
          targetTag: z.string(),
          prodCutover: z.boolean().default(true),
          totpCode: z.string().optional(),
        }),
        output: z.object({
          appliedTag: z.string(),
          previousTag: z.string(),
        }),
        dryRun: async (input, ctx) => ({
          canExecute: true,
          preconditionStateHash: await ctx.computeStateHash(input),
          diff: { before: { activeRelease }, after: { activeRelease: input.targetTag } },
          reversible: true,
        }),
        execute: async (input) => {
          const previousTag = activeRelease;
          activeRelease = input.targetTag;
          return {
            data: { appliedTag: activeRelease, previousTag },
            undoPayload: { previousTag },
          };
        },
        undo: async (payload: any) => {
          activeRelease = payload.previousTag;
        },
        goldenTests: [
          {
            name: 'applies release and rolls back cleanly',
            input: { targetTag: 'v2.0.0', prodCutover: true, totpCode: '482910' },
            mockPorts: () => ({
              computeStateHash: async () => activeRelease,
            }),
            verifyUndo: true,
            expectOutput: (out) => out.appliedTag === 'v2.0.0',
          },
        ],
      });

      // Check UI Form Descriptor metadata
      const formDesc = toUiFormDescriptor(releaseApplyTool);
      assert.equal(formDesc.requiresStepUp, true);
      assert.equal(
        formDesc.stepUpReason,
        'Production release cutover requires RFC 6238 TOTP verification'
      );

      const registry = await createRegistry({ tools: [releaseApplyTool] });
      const runtime = createRuntime({
        registry,
        undoLedger: new InMemoryUndoLedger(),
        computeStateHash: createCanonicalStateHasher({
          snapshotState: () => ({ activeRelease }),
        }),
        verifyStepUp: async ({ input }) => {
          const code = input.totpCode;
          if (!code || code !== validTotpSecretCode || consumedTotpCodes.has(code)) {
            throw TaacError.rbacDenied('Invalid or replayed RFC 6238 TOTP step-up code');
          }
          consumedTotpCodes.add(code);
        },
      });

      const ctx = createCtx({ callerRole: 'admin' });

      // 1. Dry-run with prodCutover: true exposes requiresStepUp: true and requiresSupervisorConfirmation: true
      const prodPreview = await runtime.dryRun('release.apply', ctx, {
        targetTag: 'v2.0.0',
        prodCutover: true,
      });
      assert.equal(prodPreview.requiresStepUp, true);
      assert.equal(prodPreview.reversible, true);
      assert.equal(prodPreview.requiresSupervisorConfirmation, true);
      assert.equal(
        prodPreview.stepUpReason,
        'Production release cutover requires RFC 6238 TOTP verification'
      );

      // 2. Execute with valid dryRunApprovalToken but missing TOTP fails closed with 403 ERR_RBAC_DENIED
      await assert.rejects(
        async () =>
          runtime.execute(
            'release.apply',
            ctx,
            { targetTag: 'v2.0.0', prodCutover: true },
            { dryRunApprovalToken: prodPreview.dryRunApprovalToken }
          ),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);
          assert.equal(err.statusCode, 403);
          return true;
        }
      );

      // 3. Execute with valid dryRunApprovalToken + valid TOTP succeeds
      const previewWithTotp = await runtime.dryRun('release.apply', ctx, {
        targetTag: 'v2.0.0',
        prodCutover: true,
        totpCode: validTotpSecretCode,
      });
      const execReceipt = await runtime.execute(
        'release.apply',
        createCtx({ callerRole: 'admin' }),
        { targetTag: 'v2.0.0', prodCutover: true, totpCode: validTotpSecretCode },
        { dryRunApprovalToken: previewWithTotp.dryRunApprovalToken }
      );
      assert.equal(execReceipt.data.appliedTag, 'v2.0.0');
      assert.equal(activeRelease, 'v2.0.0');
      assert.ok(execReceipt.undoToken);

      // 4. Undo reverses the cutover
      await runtime.undo(execReceipt.undoToken!);
      assert.equal(activeRelease, 'v1.0.0');

      // 5. Replaying the same TOTP code on a subsequent cutover fails closed with 403 ERR_RBAC_DENIED
      const replayPreview = await runtime.dryRun('release.apply', ctx, {
        targetTag: 'v2.0.0',
        prodCutover: true,
        totpCode: validTotpSecretCode,
      });
      await assert.rejects(
        async () =>
          runtime.execute(
            'release.apply',
            createCtx({ callerRole: 'admin' }),
            { targetTag: 'v2.0.0', prodCutover: true, totpCode: validTotpSecretCode },
            { dryRunApprovalToken: replayPreview.dryRunApprovalToken }
          ),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);
          assert.equal(err.statusCode, 403);
          return true;
        }
      );

      // 6. Predicate returning false (prodCutover: false) skips step-up while still enforcing dryRunApprovalToken
      const stagingPreview = await runtime.dryRun('release.apply', ctx, {
        targetTag: 'v2.0.0-rc1',
        prodCutover: false,
      });
      assert.equal(stagingPreview.requiresStepUp, false);
      const stagingReceipt = await runtime.execute(
        'release.apply',
        createCtx({ callerRole: 'team' }),
        { targetTag: 'v2.0.0-rc1', prodCutover: false },
        { dryRunApprovalToken: stagingPreview.dryRunApprovalToken }
      );
      assert.equal(stagingReceipt.data.appliedTag, 'v2.0.0-rc1');
    });
  });

  describe('4. Boot-Time goldenTests Input & Output Schema Parsing in ToolRegistry.registerTool()', () => {
    it('normalizes test.input via Zod .default() and .transform() before computeStateHash, dryRun, execute, and verifyUndo', async () => {
      const seenDryRunInputs: Array<{ env: string; tag: string }> = [];
      const seenExecInputs: Array<{ env: string; tag: string }> = [];

      const normalizedTool = defineTool({
        id: 'config.normalize',
        version: '1.0.0',
        summary: 'Normalize release tag config.',
        mutates: true,
        policy: { minRole: 'team', plane: 'plane-2' },
        input: z.object({
          tag: z.string().transform((s) => s.trim().toLowerCase()),
          env: z.string().default('production'),
        }),
        output: z.object({
          normalizedTag: z.string(),
          env: z.string(),
        }),
        dryRun: async (input, ctx) => {
          seenDryRunInputs.push({ env: input.env, tag: input.tag });
          return {
            canExecute: true,
            preconditionStateHash: await ctx.computeStateHash(input),
            diff: { before: null, after: input },
            reversible: true,
          };
        },
        execute: async (input, ctx) => {
          seenExecInputs.push({ env: input.env, tag: input.tag });
          const store = (ctx.ports as any).map as Map<string, string>;
          const prev = store.get(input.env);
          store.set(input.env, input.tag);
          return {
            data: { normalizedTag: input.tag, env: input.env },
            undoPayload: { env: input.env, prev },
          };
        },
        undo: async (payload: any, ctx) => {
          const store = (ctx.ports as any).map as Map<string, string>;
          if (payload.prev === undefined) {
            store.delete(payload.env);
          } else {
            store.set(payload.env, payload.prev);
          }
        },
        goldenTests: [
          {
            name: 'applies Zod default env and trims/lowercases tag at boot',
            // Notice: `env` is omitted and `tag` has uppercase + whitespace!
            input: { tag: '  V2.1.0-BETA  ' } as any,
            verifyUndo: true,
            mockPorts: () => {
              const map = new Map<string, string>();
              return {
                map,
                computeStateHash: async (inp: { env: string; tag: string }) => {
                  assert.equal(inp.env, 'production');
                  assert.equal(inp.tag, 'v2.1.0-beta');
                  return `${inp.env}:${map.get(inp.env) ?? 'none'}`;
                },
              };
            },
            expectOutput: (out) =>
              out.normalizedTag === 'v2.1.0-beta' && out.env === 'production',
          },
        ],
      });

      const registry = new ToolRegistry();
      await registry.registerTool(normalizedTool);
      assert.equal(registry.hasTool('config.normalize'), true);
      assert.deepEqual(seenDryRunInputs, [{ env: 'production', tag: 'v2.1.0-beta' }]);
      assert.deepEqual(seenExecInputs, [{ env: 'production', tag: 'v2.1.0-beta' }]);
    });

    it('rejects tool registration with 400 ERR_TOOL_UNVERIFIED when goldenTest input or output violates Zod schema', async () => {
      const registry = new ToolRegistry();

      const badInputTool = defineTool({
        id: 'bad.input.golden',
        version: '1.0.0',
        summary: 'Tool with invalid golden test input.',
        mutates: false,
        policy: { minRole: 'user', plane: 'plane-3' },
        input: z.object({ count: z.number().int().min(10) }),
        output: z.object({ count: z.number() }),
        execute: async (input) => ({ data: { count: input.count } }),
        goldenTests: [
          {
            name: 'violates min(10)',
            input: { count: 2 },
            expectOutput: () => true,
          },
        ],
      });

      await assert.rejects(
        async () => registry.registerTool(badInputTool),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_TOOL_UNVERIFIED);
          assert.equal(err.statusCode, 400);
          return true;
        }
      );

      const badOutputTool = defineTool({
        id: 'bad.output.golden',
        version: '1.0.0',
        summary: 'Tool returning output that violates output schema.',
        mutates: false,
        policy: { minRole: 'user', plane: 'plane-3' },
        input: z.object({ id: z.string() }),
        output: z.object({ status: z.literal('VERIFIED') }),
        execute: async () => ({ data: { status: 'UNVERIFIED_BOGUS' as any } }),
        goldenTests: [
          {
            name: 'returns invalid output literal',
            input: { id: '1' },
            expectOutput: () => true,
          },
        ],
      });

      await assert.rejects(
        async () => registry.registerTool(badOutputTool),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_TOOL_UNVERIFIED);
          assert.equal(err.statusCode, 400);
          return true;
        }
      );
    });
  });

  describe('5. PDPL Wrapped Zod v4 pii() Extraction (.default/.readonly/.catch/.prefault/.nullish)', () => {
    it('extracts PII field rules through all Zod v4 wrapper schemas', async () => {
      const wrappedSchema = z.object({
        defaultedId: pii(z.string(), { category: 'national_id' }).default('1011223344'),
        readonlyPhone: pii(z.string(), { category: 'phone' }).readonly(),
        caughtEmail: pii(z.string(), { category: 'email' }).catch('user@example.com'),
        prefaultIban: pii(z.string(), { category: 'saudi_iban' }).prefault('SA0000000000000000001234'),
        nullishSecret: pii(z.string(), { category: 'secret', redaction: 'omit' }).nullish(),
      });

      const rules = extractPiiFieldPaths(wrappedSchema);
      const byPath = new Map(rules.map((r) => [r.pathStr, r.options]));
      assert.equal(byPath.get('defaultedId')?.category, 'national_id');
      assert.equal(byPath.get('readonlyPhone')?.category, 'phone');
      assert.equal(byPath.get('caughtEmail')?.category, 'email');
      assert.equal(byPath.get('prefaultIban')?.category, 'saudi_iban');
      assert.equal(byPath.get('nullishSecret')?.redaction, 'omit');

      const tool = defineTool({
        id: 'pdpl.wrappedTest',
        version: '1.0.0',
        summary: 'Test wrapped PII fields end-to-end.',
        mutates: false,
        policy: { minRole: 'user', plane: 'plane-3' },
        input: wrappedSchema,
        output: wrappedSchema,
        execute: async (input) => ({ data: input }),
        goldenTests: [
          {
            name: 'defaults and scrubs wrapped PII fields',
            input: {
              readonlyPhone: '+966-50123-9876',
              caughtEmail: 'user@example.sa',
              prefaultIban: 'SA4420000001234567891234',
              nullishSecret: 'top-secret-token',
            } as any,
            expectOutput: (out) => out.defaultedId === '1011223344',
          },
        ],
      });

      const registry = await createRegistry({ tools: [tool] });
      const runtime = createRuntime({ registry });
      const aiReceipt = await runtime.execute(
        'pdpl.wrappedTest',
        createCtx({ callerRole: 'user' }),
        {
          readonlyPhone: '+966-50123-9876',
          caughtEmail: 'user@example.sa',
          prefaultIban: 'SA4420000001234567891234',
          nullishSecret: 'top-secret-token',
        },
        { recipient: 'ai' }
      );

      const aiJson = JSON.stringify(aiReceipt.data);
      assert.equal(aiJson.includes('1011223344'), false);
      assert.equal(aiJson.includes('+966-50123-9876'), false);
      assert.equal(aiJson.includes('user@example.sa'), false);
      assert.equal(aiJson.includes('SA4420000001234567891234'), false);
      assert.equal(aiJson.includes('top-secret-token'), false);
      assert.match(String(aiReceipt.data.defaultedId), /^pii_ref:/);
      assert.equal('nullishSecret' in aiReceipt.data, false);
    });
  });

  describe('6. Direct runtime.undo() RBAC & Non-Destructive Guard Ordering', () => {
    it('rejects auditor & insufficient callerRole with 403 BEFORE consuming undoToken', async () => {
      let state = 'initial';
      const adminTool = defineTool({
        id: 'vault.adminChange',
        version: '1.0.0',
        summary: 'Admin-only reversible mutation.',
        mutates: true,
        policy: { minRole: 'admin', plane: 'plane-2' },
        input: z.object({ next: z.string() }),
        output: z.object({ value: z.string() }),
        dryRun: async (input) => ({
          canExecute: true,
          preconditionStateHash: state,
          diff: { before: state, after: input.next },
          reversible: true,
        }),
        execute: async (input) => {
          const prev = state;
          state = input.next;
          return { data: { value: state }, undoPayload: { prev } };
        },
        undo: async (payload: any) => {
          state = payload.prev;
        },
        goldenTests: [
          {
            name: 'mutates and reverts',
            input: { next: 'updated' },
            mockPorts: () => ({
              computeStateHash: async () => state,
            }),
            verifyUndo: true,
            expectOutput: (out) => out.value === 'updated',
          },
        ],
      });

      const undoLedger = new InMemoryUndoLedger();
      const registry = await createRegistry({ tools: [adminTool] });
      const runtime = createRuntime({
        registry,
        undoLedger,
        computeStateHash: async () => state,
      });

      const preview = await runtime.dryRun('vault.adminChange', createCtx(), { next: 'v2' });
      const receipt = await runtime.execute(
        'vault.adminChange',
        createCtx(),
        { next: 'v2' },
        { dryRunApprovalToken: preview.dryRunApprovalToken }
      );
      assert.equal(state, 'v2');
      const token = receipt.undoToken!;

      // Auditor cannot undo -> 403 ERR_FORBIDDEN
      await assert.rejects(
        async () => runtime.undo(token, { context: { tenantId: 'tenant-ksa-v02', callerRole: 'auditor' } }),
        (err: unknown) => err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_FORBIDDEN && err.statusCode === 403
      );

      // Lower role 'user' cannot undo admin tool -> 403 ERR_RBAC_DENIED
      await assert.rejects(
        async () => runtime.undo(token, { context: { tenantId: 'tenant-ksa-v02', callerRole: 'user' } }),
        (err: unknown) => err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_RBAC_DENIED && err.statusCode === 403
      );

      // Missing tool lookup -> 404 without marking UNDONE
      await assert.rejects(
        async () => runtime.undo(token, { tools: new Map(), context: { tenantId: 'tenant-ksa-v02', callerRole: 'admin' } }),
        (err: unknown) => err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND
      );

      // Token is still ACTIVE and succeeds for authorized admin
      const ledgerRec = await undoLedger.getUndoRecord(token);
      assert.equal(ledgerRec?.status, 'ACTIVE');
      await runtime.undo(token, { context: { tenantId: 'tenant-ksa-v02', callerRole: 'admin' } });
      assert.equal(state, 'initial');
    });
  });

  describe('7. Zero Raw-PII Error Scrubbing (dryRun, execute, undo)', () => {
    it('scrubs raw PII echoed in thrown errors across AI & Human recipients', async () => {
      const leakyTool = defineTool({
        id: 'citizen.leaky',
        version: '1.0.0',
        summary: 'Simulates error embedding inbound PII.',
        mutates: true,
        policy: { minRole: 'team', plane: 'plane-2' },
        input: z.object({
          nationalId: pii(z.string(), { category: 'national_id' }),
          mode: z.enum(['dry-err', 'exec-err', 'undo-err']),
        }),
        output: z.object({ ok: z.boolean() }),
        dryRun: async (input) => {
          if (input.mode === 'dry-err') {
            throw new TaacError('ERR_DRYRUN_FAIL', `Conflict for ${input.nationalId}`, 409);
          }
          return {
            canExecute: true,
            preconditionStateHash: 'h1',
            diff: { before: null, after: { nationalId: input.nationalId } },
            reversible: true,
          };
        },
        execute: async (input) => {
          if (input.mode === 'exec-err') {
            throw new TaacError('ERR_IDEMPOTENCY_CONFLICT', `Citizen '${input.nationalId}' already exists`, 409);
          }
          return { data: { ok: true }, undoPayload: { nationalId: input.nationalId } };
        },
        undo: async (payload: any) => {
          throw new Error(`Rollback blocked for ${payload.nationalId}`);
        },
        goldenTests: [
          {
            name: 'scrubs dryRun/execute without failing golden test',
            input: { nationalId: '1000000111', mode: 'undo-err' },
            expectOutput: (out) => out.ok === true,
          },
        ],
      });

      const undoLedger = new InMemoryUndoLedger();
      const registry = await createRegistry({ tools: [leakyTool] });
      const runtime = createRuntime({
        registry,
        undoLedger,
        computeStateHash: async () => 'h1',
      });
      const rawNid = '1099887766';

      // A. dryRun error scrubbed for AI
      await assert.rejects(
        async () => runtime.dryRun('citizen.leaky', createCtx(), { nationalId: rawNid, mode: 'dry-err' }, { recipient: 'ai' }),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, 'ERR_DRYRUN_FAIL');
          assert.equal(err.message.includes(rawNid), false);
          assert.match(err.message, /pii_ref:[0-9a-f]{16}/);
          return true;
        }
      );

      // B. execute error scrubbed for Human (masked) and AI (pii_ref)
      const p1 = await runtime.dryRun('citizen.leaky', createCtx(), { nationalId: rawNid, mode: 'exec-err' });
      await assert.rejects(
        async () =>
          runtime.execute(
            'citizen.leaky',
            createCtx(),
            { nationalId: rawNid, mode: 'exec-err' },
            { dryRunApprovalToken: p1.dryRunApprovalToken, recipient: 'human' }
          ),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT);
          assert.equal(err.message.includes(rawNid), false);
          assert.equal(err.message.includes('1******766'), true);
          return true;
        }
      );

      // C. undo compensation failure scrubs raw PII from both error AND persisted compensationFailureReason
      const p2 = await runtime.dryRun('citizen.leaky', createCtx(), { nationalId: rawNid, mode: 'undo-err' });
      const r2 = await runtime.execute(
        'citizen.leaky',
        createCtx(),
        { nationalId: rawNid, mode: 'undo-err' },
        { dryRunApprovalToken: p2.dryRunApprovalToken, recipient: 'ai' }
      );
      await assert.rejects(
        async () => runtime.undo(r2.undoToken!),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.message.includes(rawNid), false);
          assert.match(err.message, /pii_ref:[0-9a-f]{16}/);
          return true;
        }
      );
      const failedRecord = await undoLedger.getUndoRecord(r2.undoToken!);
      assert.equal(failedRecord?.status, 'COMPENSATION_FAILED');
      assert.equal(failedRecord?.compensationFailureReason?.includes(rawNid), false);
      assert.equal(z.string().parse('taac-reexports-z'), 'taac-reexports-z');
    });

    it('prevents substring shadow leaks and handle self-corruption, scrubs Error.cause/plain errors, scrubs direct runtime.dryRun diffs, and keeps canonical pii_ref in ledger reason on human undo failure', async () => {
      // 1. Longest-first non-overlapping scrubKnownRawString + handle protection
      const vault = new PiiSessionVault('a'.repeat(64));
      vault.tokenize('1234', 'custom');
      const fullHandle = vault.tokenize('1234567890', 'national_id');
      const scrubbedSub = vault.scrubKnownRawString('Conflict for 1234567890', 'ai');
      assert.equal(scrubbedSub, `Conflict for ${fullHandle}`);
      assert.equal(scrubbedSub.includes('567890'), false);

      const iban = 'SA4420000001234567891234';
      const ibanHandle = vault.tokenize(iban, 'saudi_iban');
      vault.tokenize(ibanHandle.slice('pii_ref:'.length, 'pii_ref:'.length + 4), 'custom');
      const scrubbedHandleMix = vault.scrubKnownRawString(`Fail on ${iban} (${ibanHandle})`, 'ai');
      assert.equal(scrubbedHandleMix.includes('pii_ref:pii_ref:'), false);
      assert.equal(scrubbedHandleMix, `Fail on ${ibanHandle} (${ibanHandle})`);

      // 2. Error.cause & plain-object error scrubbing
      const causeErr = new Error('Outer failure', { cause: { iban } });
      const scrubbedCauseErr = scrubErrorForVault(causeErr, vault, 'ai') as Error & { cause?: unknown };
      assert.equal(JSON.stringify(scrubbedCauseErr.cause).includes(iban), false);
      assert.equal(JSON.stringify(scrubbedCauseErr.cause).includes(ibanHandle), true);

      const plainErr = scrubErrorForVault({ message: `Leak ${iban}` }, vault, 'ai');
      assert.equal(JSON.stringify(plainErr).includes(iban), false);
      assert.equal((plainErr as { message: string }).message, `Leak ${ibanHandle}`);

      // 3. Direct runtime.dryRun() scrubs diff + summary, and human undo stores pii_ref in ledger
      const previewUndoTool = defineTool({
        id: 'citizen.previewAndUndoFail',
        version: '1.0.0',
        summary: 'Preview and undo PII failure check.',
        mutates: true,
        policy: { minRole: 'team', plane: 'plane-2' },
        input: z.object({ nationalId: pii(z.string(), { category: 'national_id' }) }),
        output: z.object({ ok: z.boolean() }),
        dryRun: async (input) => ({
          canExecute: true,
          preconditionStateHash: 'h1',
          summary: `Preview ${input.nationalId}`,
          diff: { before: { nationalId: input.nationalId }, after: { nationalId: input.nationalId } },
          reversible: true,
        }),
        execute: async (input) => ({
          data: { ok: true },
          undoPayload: { nationalId: input.nationalId },
        }),
        undo: async (payload: any) => {
          throw new Error(`Undo failed for ${payload.nationalId}`);
        },
        goldenTests: [
          {
            name: 'runs golden',
            input: { nationalId: '1000000111' },
            expectOutput: (o) => o.ok === true,
          },
        ],
      });

      const undoLedger = new InMemoryUndoLedger();
      const registry = await createRegistry({ tools: [previewUndoTool] });
      const runtime = createRuntime({
        registry,
        undoLedger,
        piiVault: vault,
        computeStateHash: async () => 'h1',
      });
      const nid = '1099887766';
      const aiPreview = await runtime.dryRun('citizen.previewAndUndoFail', createCtx(), { nationalId: nid }, { recipient: 'ai' });
      assert.equal(JSON.stringify(aiPreview).includes(nid), false);
      assert.match(String(aiPreview.summary), /^Preview pii_ref:[0-9a-f]{16}$/);

      const humanPreview = await runtime.dryRun('citizen.previewAndUndoFail', createCtx(), { nationalId: nid }, { recipient: 'human' });
      assert.equal(JSON.stringify(humanPreview).includes(nid), false);
      assert.equal(humanPreview.summary, 'Preview 1******766');

      const execRes = await runtime.execute(
        'citizen.previewAndUndoFail',
        createCtx(),
        { nationalId: nid },
        { dryRunApprovalToken: aiPreview.dryRunApprovalToken, recipient: 'human' }
      );
      await assert.rejects(
        async () => runtime.undo(execRes.undoToken!, { context: { tenantId: 'tenant-ksa-v02', callerRole: 'team', recipient: 'human' } }),
        (err: unknown) => err instanceof TaacError && err.message.includes('1******766')
      );
      const ledgerRec = await undoLedger.getUndoRecord(execRes.undoToken!);
      assert.equal(ledgerRec?.status, 'COMPENSATION_FAILED');
      assert.equal(ledgerRec?.compensationFailureReason?.includes('1******766'), false);
      assert.match(String(ledgerRec?.compensationFailureReason), /pii_ref:[0-9a-f]{16}/);
    });

    it('scrubs inbound detokenization errors in executeTool and retry COMPENSATION_FAILED errors in undoTool per recipient surface', async () => {
      const vault = new PiiSessionVault('b'.repeat(64));
      const tool = defineTool({
        id: 'citizen.retryUndoAndExecuteError',
        version: '1.0.0',
        summary: 'Verify executeTool inbound error scrubbing and undoTool retry scrubbing.',
        mutates: true,
        policy: { minRole: 'team', plane: 'plane-2' },
        input: z.object({ nationalId: pii(z.string(), { category: 'national_id' }) }),
        output: z.object({ ok: z.boolean() }),
        dryRun: async () => ({
          canExecute: true,
          preconditionStateHash: 'h-retry',
          summary: 'Preview',
          diff: { before: {}, after: {} },
          reversible: true,
        }),
        execute: async (input) => ({
          data: { ok: true },
          undoPayload: { nationalId: input.nationalId },
        }),
        undo: async (payload: any) => {
          throw new Error(`Compensation crash for ${payload.nationalId}`);
        },
        goldenTests: [
          {
            name: 'runs golden',
            input: { nationalId: '1000000111' },
            expectOutput: (o) => o.ok === true,
          },
        ],
      });

      const undoLedger = new InMemoryUndoLedger();
      const registry = await createRegistry({ tools: [tool] });
      const runtime = createRuntime({
        registry,
        undoLedger,
        piiVault: vault,
        computeStateHash: async () => 'h-retry',
      });

      const nid = '1088776655';
      const preview = await runtime.dryRun('citizen.retryUndoAndExecuteError', createCtx(), { nationalId: nid }, { recipient: 'ai' });
      const execRes = await runtime.execute(
        'citizen.retryUndoAndExecuteError',
        createCtx(),
        { nationalId: nid },
        { dryRunApprovalToken: preview.dryRunApprovalToken, recipient: 'human' }
      );

      // Initial undo marks record as COMPENSATION_FAILED with canonical pii_ref in ledger
      await assert.rejects(
        async () => runtime.undo(execRes.undoToken!, { context: { tenantId: 'tenant-ksa-v02', callerRole: 'team', recipient: 'human' } }),
        (err: unknown) => err instanceof TaacError && err.code === 'ERR_COMPENSATION_FAILED'
      );

      // Retrying undo on an already COMPENSATION_FAILED record scrubs per recipient surface
      await assert.rejects(
        async () => runtime.undo(execRes.undoToken!, { context: { tenantId: 'tenant-ksa-v02', callerRole: 'team', recipient: 'human' } }),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === 'ERR_COMPENSATION_FAILED' &&
          err.message.includes('1******655') &&
          !err.message.includes('pii_ref:') &&
          !err.message.includes(nid)
      );
      await assert.rejects(
        async () => runtime.undo(execRes.undoToken!, { context: { tenantId: 'tenant-ksa-v02', callerRole: 'team', recipient: 'ai' } }),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === 'ERR_COMPENSATION_FAILED' &&
          /pii_ref:[0-9a-f]{16}/.test(err.message) &&
          !err.message.includes(nid)
      );

      // executeTool scrubs inbound detokenization errors inside try/catch (parity with dryRunTool)
      const unknownRef = 'pii_ref:000000000000dead';
      await assert.rejects(
        async () =>
          runtime.execute(
            'citizen.retryUndoAndExecuteError',
            createCtx(),
            { nationalId: unknownRef },
            { dryRunApprovalToken: preview.dryRunApprovalToken, recipient: 'human' }
          ),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === 'ERR_UNKNOWN_PII_REF' &&
          !err.message.includes(unknownRef) &&
          err.message.includes('********')
      );
    });

    it('Runtime({ recipient: "human" }).undo forwards explicitRecipient across failure & retry unless overridden', async () => {
      const vault = new PiiSessionVault('runtime-undo-recipient-secret-32b!');
      const observedUndoRecipients: Array<string | undefined> = [];
      const tool = defineTool({
        id: 'citizen.runtimeUndoRecipient',
        version: '1.0.0',
        summary: 'Verify Runtime explicitRecipient forwarding during undo().',
        mutates: true,
        policy: { minRole: 'team', plane: 'plane-2' },
        input: z.object({ nationalId: pii(z.string(), { category: 'national_id' }) }),
        output: z.object({ ok: z.boolean() }),
        dryRun: async () => ({
          canExecute: true,
          preconditionStateHash: 'h-rrec',
          summary: 'Preview',
          diff: { before: {}, after: {} },
          reversible: true,
        }),
        execute: async (input) => ({
          data: { ok: true },
          undoPayload: { nationalId: input.nationalId },
        }),
        undo: async (payload: any, ctx) => {
          observedUndoRecipients.push(ctx.recipient);
          throw new Error(`Undo failure for ${payload.nationalId}`);
        },
        goldenTests: [
          {
            name: 'runs golden',
            input: { nationalId: '1000000111' },
            expectOutput: (o) => o.ok === true,
          },
        ],
      });

      const undoLedger = new InMemoryUndoLedger();
      const registry = await createRegistry({ tools: [tool] });
      const humanRuntime = createRuntime({
        registry,
        undoLedger,
        piiVault: vault,
        recipient: 'human',
        computeStateHash: async () => 'h-rrec',
      });

      const nid = '1088776655';
      const preview = await humanRuntime.dryRun('citizen.runtimeUndoRecipient', createCtx(), {
        nationalId: nid,
      });
      const execRes = await humanRuntime.execute(
        'citizen.runtimeUndoRecipient',
        createCtx(),
        { nationalId: nid },
        { dryRunApprovalToken: preview.dryRunApprovalToken }
      );

      // Initial undo without override inherits runtime-level recipient: 'human'
      await assert.rejects(
        async () => humanRuntime.undo(execRes.undoToken!),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === 'ERR_COMPENSATION_FAILED' &&
          err.message.includes('1******655') &&
          !err.message.includes('pii_ref:') &&
          !err.message.includes(nid)
      );
      assert.deepEqual(observedUndoRecipients, ['human']);

      // Retry without override still scrubs as 'human'
      await assert.rejects(
        async () => humanRuntime.undo(execRes.undoToken!),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === 'ERR_COMPENSATION_FAILED' &&
          err.message.includes('1******655') &&
          !err.message.includes('pii_ref:') &&
          !err.message.includes(nid)
      );

      // Explicit per-call override takes precedence over runtime explicitRecipient
      await assert.rejects(
        async () => humanRuntime.undo(execRes.undoToken!, { recipient: 'ai' }),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === 'ERR_COMPENSATION_FAILED' &&
          /pii_ref:[0-9a-f]{16}/.test(err.message) &&
          !err.message.includes(nid)
      );
    });
  });
});
