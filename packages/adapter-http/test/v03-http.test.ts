import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import {
  z,
  defineTool,
  pii,
  InMemoryUndoLedger,
  createRegistry,
  createRuntime,
  estimateTokenCount,
  TaacError,
  TAAC_ERROR_CODES,
  type ToolDefinition,
  type ToolProgressEvent,
} from '@j-tech-sa/taac';
import { createHttpAdapter, createTaacClient, generateOpenApiSpec } from '../src/index.ts';

describe('@j-tech-sa/taac-http v0.3.0 Suite (SSE/NDJSON Streaming, Transactions, Bilingual Catalog & Typed Client)', () => {
  it('streams PDPL-scrubbed progress over both SSE and NDJSON and supports AbortSignal cancellation via createTaacClient<TTools>', async () => {
    const streamTool = defineTool({
      id: 'report.generateTaxPack',
      version: '1.0.0',
      summary: 'Generate tax pack with streaming progress',
      mutates: false,
      policy: { minRole: 'team' },
      input: z.object({
        nationalId: pii(z.string(), { category: 'national_id' }),
        chunks: z.number().int().min(1).max(5),
      }),
      output: z.object({ generatedChunks: z.number() }),
      execute: async (input, ctx) => {
        for (let i = 1; i <= input.chunks; i++) {
          if (ctx.signal?.aborted) {
            throw TaacError.aborted('HTTP stream cancelled');
          }
          await ctx.reportProgress?.({
            step: `chunk-${i}`,
            current: i,
            total: input.chunks,
            percent: Math.round((i / input.chunks) * 100),
            message: `Compiling VAT ledger for ${input.nationalId}`,
          });
        }
        return { data: { generatedChunks: input.chunks } };
      },
      goldenTests: [
        {
          name: 'boot-pack',
          mockPorts: () => ({}),
          input: { nationalId: '1011111111', chunks: 1 },
          expectOutput: (o) => o.generatedChunks === 1,
        },
      ],
    });

    const tools = [streamTool] as const;
    const registry = await createRegistry(tools);
    const runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      systemSecret: 'http-v03-secret-32-bytes-key-001',
    });

    const app = createHttpAdapter(runtime, {
      allowUnverifiedClaimsForDev: true,
      defaultTenantId: 'tenant-http-01',
      defaultCallerId: 'op-http-01',
      defaultCallerRole: 'team',
    });

    const client = createTaacClient<typeof tools>('http://localhost', {
      fetch: (input, init) => Promise.resolve(app.request(input as string, init)),
      callerRole: 'team',
      recipient: 'ai',
    });

    // 1. SSE mode (text/event-stream)
    const sseProgress: ToolProgressEvent[] = [];
    const sseReceipt = await client.executeStream(
      'report.generateTaxPack',
      { nationalId: '1077665544', chunks: 3 },
      {
        format: 'sse',
        onProgress: (ev) => sseProgress.push(ev),
      }
    );
    assert.strictEqual(sseReceipt.data.generatedChunks, 3);
    assert.strictEqual(sseProgress.length, 3);
    assert.strictEqual(JSON.stringify(sseProgress).includes('1077665544'), false);

    // 2. NDJSON mode (application/x-ndjson)
    const ndjsonProgress: ToolProgressEvent[] = [];
    const ndjsonReceipt = await client.executeStream(
      'report.generateTaxPack',
      { nationalId: '1077665544', chunks: 2 },
      {
        format: 'ndjson',
        onProgress: (ev) => ndjsonProgress.push(ev),
      }
    );
    assert.strictEqual(ndjsonReceipt.data.generatedChunks, 2);
    assert.strictEqual(ndjsonProgress.length, 2);
    assert.strictEqual(JSON.stringify(ndjsonProgress).includes('1077665544'), false);

    // 3. Pre-aborted client AbortSignal rejects immediately
    const abortCtrl = new AbortController();
    abortCtrl.abort('Client aborted HTTP request');
    await assert.rejects(
      () =>
        client.execute(
          'report.generateTaxPack',
          { nationalId: '1077665544', chunks: 2 },
          { signal: abortCtrl.signal }
        )
    );
  });

  it('executes multi-tool POST /taac/transactions, enforces child RBAC on groupUndoToken, and rolls back LIFO', async () => {
    const events: string[] = [];

    const stepA = defineTool({
      id: 'acct.debit',
      version: '1.0.0',
      summary: 'Debit customer wallet',
      mutates: true,
      policy: { minRole: 'team', requireDryRunBeforeExecute: true },
      input: z.object({ accountId: z.string(), halalas: z.number().int().positive() }),
      output: z.object({ debited: z.number() }),
      dryRun: async (input, ctx) => ({
        canExecute: true,
        preconditionStateHash: await ctx.computeStateHash(input),
        reversible: true,
      }),
      execute: async (input) => {
        events.push(`debit:${input.accountId}`);
        return { data: { debited: input.halalas }, undoPayload: { accountId: input.accountId } };
      },
      undo: async (p: { accountId: string }) => {
        events.push(`undo-debit:${p.accountId}`);
      },
      goldenTests: [
        {
          name: 'boot-debit',
          mockPorts: () => ({}),
          input: { accountId: 'a1', halalas: 100 },
          expectOutput: (o) => o.debited === 100,
        },
      ],
    });

    const stepB = defineTool({
      id: 'acct.settleAdmin',
      version: '1.0.0',
      summary: 'Admin settlement posting',
      mutates: true,
      policy: { minRole: 'admin', requireDryRunBeforeExecute: true },
      input: z.object({ accountId: z.string() }),
      output: z.object({ settled: z.boolean() }),
      dryRun: async (input, ctx) => ({
        canExecute: true,
        preconditionStateHash: await ctx.computeStateHash(input),
        reversible: true,
      }),
      execute: async (input) => {
        events.push(`settle:${input.accountId}`);
        return { data: { settled: true }, undoPayload: { accountId: input.accountId } };
      },
      undo: async (p: { accountId: string }) => {
        events.push(`undo-settle:${p.accountId}`);
      },
      goldenTests: [
        {
          name: 'boot-settle',
          mockPorts: () => ({}),
          input: { accountId: 'a1' },
          expectOutput: (o) => o.settled === true,
        },
      ],
    });

    const tools = [stepA, stepB] as const;
    const registry = await createRegistry(tools);
    events.length = 0;

    const runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      systemSecret: 'http-tx-secret-32-bytes-key-0001',
    });

    const app = createHttpAdapter(runtime, {
      allowUnverifiedClaimsForDev: true,
      defaultTenantId: 'tenant-http-tx',
      defaultCallerId: 'admin-01',
      defaultCallerRole: 'admin',
    });

    const client = createTaacClient<typeof tools>('http://localhost', {
      fetch: (input, init) => Promise.resolve(app.request(input as string, init)),
      callerRole: 'admin',
    });

    // Fail-closed irreversibility check: omitting dryRunApprovalToken without autoDryRun: true rejects with 403
    await assert.rejects(
      () =>
        client.executeTransaction([
          { toolId: 'acct.debit', input: { accountId: 'W-500', halalas: 2500 } },
          { toolId: 'acct.settleAdmin', input: { accountId: 'W-500' } },
        ]),
      (err: unknown) =>
        err instanceof TaacError &&
        err.code === TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_INVALID &&
        err.statusCode === 403
    );

    const txReceipt = await client.executeTransaction(
      [
        { toolId: 'acct.debit', input: { accountId: 'W-500', halalas: 2500 } },
        { toolId: 'acct.settleAdmin', input: { accountId: 'W-500' } },
      ],
      { autoDryRun: true }
    );

    assert.strictEqual(txReceipt.status, 'COMMITTED');
    assert.ok(txReceipt.groupUndoToken?.startsWith('grp_undo_'));
    assert.deepStrictEqual(events, ['debit:W-500', 'settle:W-500']);

    // Lower role ('team') blocked from undoing a group containing an 'admin' child step (HTTP 403)
    await assert.rejects(
      () => client.undo(txReceipt.groupUndoToken!, { callerRole: 'team' }),
      (err: unknown) =>
        err instanceof TaacError &&
        err.code === TAAC_ERROR_CODES.ERR_RBAC_DENIED &&
        err.statusCode === 403
    );
    assert.deepStrictEqual(events, ['debit:W-500', 'settle:W-500']);

    // Authorized 'admin' role rolls back in strict LIFO order: settleAdmin -> debit
    const undoRes = await client.undo(txReceipt.groupUndoToken!, { callerRole: 'admin' });
    assert.strictEqual(undoRes.status, 'UNDONE');
    assert.deepStrictEqual(events, [
      'debit:W-500',
      'settle:W-500',
      'undo-settle:W-500',
      'undo-debit:W-500',
    ]);

    // Also verify POST /taac/transactions/execute alias route and OpenAPI 3.1 transaction path documentation
    events.length = 0;
    const aliasRes = await app.request('http://localhost/taac/transactions/execute', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-caller-role': 'admin',
      },
      body: JSON.stringify({
        steps: [
          { toolId: 'acct.debit', input: { accountId: 'W-501', halalas: 1500 } },
          { toolId: 'acct.settleAdmin', input: { accountId: 'W-501' } },
        ],
        autoDryRun: true,
      }),
    });
    assert.strictEqual(aliasRes.status, 200);
    const aliasBody = (await aliasRes.json()) as { status: string; groupUndoToken?: string };
    assert.strictEqual(aliasBody.status, 'COMMITTED');
    assert.ok(aliasBody.groupUndoToken?.startsWith('grp_undo_'));

    const openApiDoc = (await client.getOpenApi()) as { paths: Record<string, unknown> };
    assert.ok(openApiDoc.paths['/taac/transactions']);
    assert.ok(openApiDoc.paths['/taac/transactions/execute']);
  });

  it('filters 520 tools over GET /taac/catalog?mode=compact&q=... in Arabic and English under < 250 tokens', async () => {
    const manyTools: ToolDefinition[] = [];
    for (let i = 0; i < 519; i++) {
      manyTools.push({
        id: `ops.worker_${i}`,
        version: '1.0.0',
        summary: 'Inspect background queue',
        summaryAr: 'فحص طابور المهام الخلفية',
        tags: ['ops', 'queue'],
        mutates: false,
        policy: { minRole: 'user' },
        input: z.object({ id: z.string() }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true } }),
        goldenTests: [
          {
            name: 'boot',
            mockPorts: () => ({}),
            input: { id: '1' },
            expectOutput: (o: any) => o.ok === true,
          },
        ],
      });
    }
    manyTools.push({
      id: 'zatca.vatReturn',
      version: '1.0.0',
      summary: 'Submit quarterly VAT return',
      summaryAr: 'تقديم إقرار ضريبة القيمة المضافة',
      tags: ['zatca', 'vat', 'ضريبة', 'إقرار'],
      mutates: true,
      policy: { minRole: 'team' },
      input: z.object({ quarter: z.string() }),
      output: z.object({ submitted: z.boolean() }),
      execute: async () => ({ data: { submitted: true } }),
      goldenTests: [
        {
          name: 'boot-vat',
          mockPorts: () => ({}),
          input: { quarter: 'Q4' },
          expectOutput: (o: any) => o.submitted === true,
        },
      ],
    });

    const registry = await createRegistry({ tools: manyTools });
    const runtime = createRuntime({ registry });
    const app = createHttpAdapter(runtime, {
      allowUnverifiedClaimsForDev: true,
      defaultCallerRole: 'team',
    });
    const client = createTaacClient('http://localhost', {
      fetch: (input, init) => Promise.resolve(app.request(input as string, init)),
      callerRole: 'team',
    });

    const compactArabic = await client.getCatalog({
      mode: 'compact',
      q: 'إقرار ضريبة القيمة المضافة',
      maxTokens: 240,
    });
    assert.strictEqual(typeof compactArabic, 'string');
    assert.ok((compactArabic as string).includes('zatca.vatReturn'));
    assert.ok(estimateTokenCount(compactArabic as string) < 250);
  });

  it('enforces @ts-expect-error compile-time safety on createTaacClient<typeof runtime> and resolves StandardJSONSchemaV1 $defs/$ref & output in OpenAPI 3.1', async () => {
    type OrderRefInput = { item: { sku: string; qty: number } };
    type OrderRefOutput = { summary: { orderCode: string; accepted: boolean } };

    const stdOrderInput = {
      '~standard': {
        version: 1 as const,
        vendor: 'std-openapi-ref',
        validate(value: unknown) {
          const v = value as OrderRefInput | undefined;
          if (!v?.item || typeof v.item.sku !== 'string' || typeof v.item.qty !== 'number') {
            return { issues: [{ message: 'Invalid order item' }] };
          }
          return { value: v };
        },
        jsonSchema: {
          input() {
            return {
              $defs: {
                LineItem: {
                  type: 'object',
                  properties: {
                    sku: { type: 'string', minLength: 2 },
                    qty: { type: 'integer', minimum: 1 },
                  },
                  required: ['sku', 'qty'],
                },
              },
              type: 'object',
              properties: {
                item: { $ref: '#/$defs/LineItem' },
              },
              required: ['item'],
            };
          },
          output() {
            return { type: 'object' };
          },
        },
      },
    };

    const stdOrderOutput = {
      '~standard': {
        version: 1 as const,
        vendor: 'std-openapi-ref',
        validate(value: unknown) {
          const v = value as OrderRefOutput | undefined;
          if (!v?.summary || typeof v.summary.orderCode !== 'string') {
            return { issues: [{ message: 'Invalid output summary' }] };
          }
          return { value: v };
        },
        jsonSchema: {
          input() {
            return { type: 'object' };
          },
          output() {
            return {
              definitions: {
                ReceiptSummary: {
                  type: 'object',
                  properties: {
                    orderCode: { type: 'string' },
                    accepted: { type: 'boolean' },
                    parentSummary: { $ref: '#/definitions/ReceiptSummary' },
                  },
                  required: ['orderCode', 'accepted'],
                },
              },
              type: 'object',
              properties: {
                summary: { $ref: '#/definitions/ReceiptSummary' },
              },
              required: ['summary'],
            };
          },
        },
      },
    };

    const stdOrderTool = defineTool({
      id: 'std.orderRef',
      version: '1.0.0',
      summary: 'Create order via StandardJSONSchemaV1 $ref contract',
      mutates: false,
      policy: { minRole: 'team' },
      input: stdOrderInput,
      output: stdOrderOutput,
      execute: async (input) => ({
        data: {
          summary: {
            orderCode: `ORD-${input.item.sku}-${input.item.qty}`,
            accepted: true,
          },
        },
      }),
      goldenTests: [
        {
          name: 'boot-std-ref',
          mockPorts: () => ({}),
          input: { item: { sku: 'RUH', qty: 2 } },
          expectOutput: (o) => o.summary.orderCode === 'ORD-RUH-2' && o.summary.accepted === true,
        },
      ],
    });

    const registry = await createRegistry([stdOrderTool] as const);
    const runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      systemSecret: 'http-std-ref-secret-32-bytes-01',
    });

    const app = createHttpAdapter(runtime, {
      allowUnverifiedClaimsForDev: true,
      defaultCallerRole: 'team',
    });

    const typedClient = createTaacClient<typeof runtime>('http://localhost', {
      fetch: (input, init) => Promise.resolve(app.request(input as string, init)),
      callerRole: 'team',
    });

    const neverRun = false as boolean;
    if (neverRun) {
      // @ts-expect-error — unknown tool ID must fail compilation on createTaacClient<typeof runtime>
      void typedClient.execute('std.doesNotExist', { item: { sku: 'A', qty: 1 } });
      // @ts-expect-error — invalid input field type must fail compilation on createTaacClient<typeof runtime>
      void typedClient.execute('std.orderRef', { item: { sku: 999, qty: 1 } });
      // @ts-expect-error — unknown tool ID inside executeTransaction must fail compilation
      void typedClient.executeTransaction([{ toolId: 'std.doesNotExist', input: {} }]);
      // @ts-expect-error — invalid input field type inside executeTransaction must fail compilation
      void typedClient.executeTransaction([{ toolId: 'std.orderRef', input: { item: { sku: 999, qty: 1 } } }]);
    }

    const spec = generateOpenApiSpec(runtime, { basePath: '/taac' }) as {
      components: { schemas: Record<string, Record<string, any>> };
    };
    const inputSchema = spec.components.schemas['std.orderRef.Input']!;
    const outputSchema = spec.components.schemas['std.orderRef.Output']!;

    assert.strictEqual(inputSchema.$defs, undefined);
    assert.strictEqual(inputSchema.properties?.item?.$ref, undefined);
    assert.strictEqual(inputSchema.properties?.item?.properties?.sku?.type, 'string');

    assert.strictEqual(outputSchema.definitions, undefined);
    assert.strictEqual(outputSchema.properties?.summary?.$ref, undefined);
    assert.strictEqual(outputSchema.properties?.summary?.properties?.orderCode?.type, 'string');
    assert.strictEqual(outputSchema.properties?.summary?.properties?.accepted?.type, 'boolean');
    assert.strictEqual(outputSchema.properties?.summary?.properties?.parentSummary?.$ref, undefined);
    assert.strictEqual(outputSchema.properties?.summary?.properties?.parentSummary?.type, 'object');
    assert.strictEqual(JSON.stringify(outputSchema).includes('"$ref"'), false);

    const receipt = await typedClient.execute('std.orderRef', {
      item: { sku: 'JED', qty: 5 },
    });
    const code: string = receipt.data.summary.orderCode;
    assert.strictEqual(code, 'ORD-JED-5');

    // Verify real TypeScript compiler diagnostics on this test file
    const thisFile = fileURLToPath(import.meta.url);
    const program = ts.createProgram([thisFile], {
      target: ts.ScriptTarget.ES2023,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      strict: true,
      exactOptionalPropertyTypes: true,
      noUncheckedIndexedAccess: true,
      allowImportingTsExtensions: true,
      noEmit: true,
      skipLibCheck: true,
    });
    const diagnostics = ts.getPreEmitDiagnostics(program, program.getSourceFile(thisFile));
    assert.deepStrictEqual(
      diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')),
      []
    );
  });
});
