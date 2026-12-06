import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  z,
  pii,
  defineTool,
  createRegistry,
  createRuntime,
  InMemoryUndoLedger,
  PiiSessionVault,
  TaacError,
  TAAC_ERROR_CODES,
} from '@j-tech-sa/taac';
import {
  createHttpAdapter,
  createTaacClient,
  generateOpenApiSpec,
} from '../src/index.ts';

describe('Batch 2 — HTTP Wire Surface Enterprise Hardening', () => {
  it('P1-WIRE-04: isolates per-tool ports overriding runtime.ports across multi-step HTTP transactions', async () => {
    const stepOneTool = defineTool({
      id: 'port.stepOne',
      version: '1.0.0',
      summary: 'Step 1 with dedicated tool port',
      mutates: true,
      ports: {
        backend: { tag: () => 'step1-port' },
        computeStateHash: async () => 'h-step1',
      },
      policy: { minRole: 'team', requireDryRunBeforeExecute: true },
      input: z.object({ id: z.string() }),
      output: z.object({ source: z.string() }),
      dryRun: async (_inp, ctx) => ({
        canExecute: true,
        reversible: true,
        preconditionStateHash: `${(ctx.ports as any).backend.tag()}:${_inp.id}`,
      }),
      execute: async (_inp, ctx) => ({
        data: { source: (ctx.ports as any).backend.tag() },
        undoPayload: { id: _inp.id },
      }),
      undo: async () => {},
      goldenTests: [
        {
          name: 'gt-1',
          input: { id: '1' },
          mockPorts: () => ({
            backend: { tag: () => 'mock-1' },
            computeStateHash: async () => 'h-step1',
          }),
          verifyUndo: false,
          expectOutput: (o) => o.source === 'mock-1',
        },
      ],
    });

    const stepTwoTool = defineTool({
      id: 'port.stepTwo',
      version: '1.0.0',
      summary: 'Step 2 with dedicated tool port',
      mutates: true,
      ports: {
        backend: { tag: () => 'step2-port' },
        computeStateHash: async () => 'h-step2',
      },
      policy: { minRole: 'team', requireDryRunBeforeExecute: true },
      input: z.object({ id: z.string() }),
      output: z.object({ source: z.string() }),
      dryRun: async (_inp, ctx) => ({
        canExecute: true,
        reversible: true,
        preconditionStateHash: `${(ctx.ports as any).backend.tag()}:${_inp.id}`,
      }),
      execute: async (_inp, ctx) => ({
        data: { source: (ctx.ports as any).backend.tag() },
        undoPayload: { id: _inp.id },
      }),
      undo: async () => {},
      goldenTests: [
        {
          name: 'gt-2',
          input: { id: '2' },
          mockPorts: () => ({
            backend: { tag: () => 'mock-2' },
            computeStateHash: async () => 'h-step2',
          }),
          verifyUndo: false,
          expectOutput: (o) => o.source === 'mock-2',
        },
      ],
    });

    const registry = await createRegistry([stepOneTool, stepTwoTool] as const);
    const runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      ports: {
        backend: { tag: () => 'runtime-default-port' },
      },
    });

    const app = createHttpAdapter(runtime, {
      contextFactory: () => ({
        tenantId: 't-ports',
        callerId: 'op-1',
        callerRole: 'team',
      }),
    });

    const client = createTaacClient<typeof runtime>('http://localhost', {
      fetch: (input, init) => Promise.resolve(app.request(input, init)),
    });

    const txReceipt = await client.executeTransaction(
      [
        { toolId: 'port.stepOne', input: { id: 'a' } },
        { toolId: 'port.stepTwo', input: { id: 'b' } },
      ],
      { autoDryRun: true }
    );

    assert.equal(txReceipt.status, 'COMMITTED');
    assert.equal((txReceipt.receipts[0]?.data as any)?.source, 'step1-port');
    assert.equal((txReceipt.receipts[1]?.data as any)?.source, 'step2-port');
  });

  it('P1-WIRE-06: rejects oversized Content-Length and streaming request bodies with 413 ERR_PAYLOAD_TOO_LARGE', async () => {
    const echoTool = defineTool({
      id: 'http.echo',
      version: '1.0.0',
      summary: 'Echo payload',
      mutates: false,
      policy: { minRole: 'user' },
      input: z.object({ text: z.string() }),
      output: z.object({ text: z.string() }),
      execute: async (input) => ({ data: { text: input.text } }),
      goldenTests: [
        { name: 'gt', input: { text: 'ok' }, expectOutput: (o) => o.text === 'ok' },
      ],
    });

    const registry = await createRegistry([echoTool] as const);
    const runtime = createRuntime({ registry, undoLedger: new InMemoryUndoLedger() });
    const app = createHttpAdapter(runtime, { maxBodyBytes: 128 });

    // 1. Oversized Content-Length header -> 413
    const clRes = await app.request('http://localhost/taac/tools/http.echo/execute', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': '500',
      },
      body: JSON.stringify({ text: 'small' }),
    });
    assert.equal(clRes.status, 413);
    const clBody = (await clRes.json()) as any;
    assert.equal(clBody.error.code, 'ERR_PAYLOAD_TOO_LARGE');

    // 2. Streaming chunked body without Content-Length exceeding 128 bytes -> 413
    const encoder = new TextEncoder();
    const streamBody = new ReadableStream<Uint8Array>({
      start(ctrl) {
        ctrl.enqueue(encoder.encode('{"text":"' + 'x'.repeat(100)));
        ctrl.enqueue(encoder.encode('y'.repeat(100) + '"}'));
        ctrl.close();
      },
    });
    const streamRes = await app.request('http://localhost/taac/tools/http.echo/execute', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: streamBody,
      duplex: 'half',
    } as RequestInit);
    assert.equal(streamRes.status, 413);
    const streamErr = (await streamRes.json()) as any;
    assert.equal(streamErr.error.code, 'ERR_PAYLOAD_TOO_LARGE');
  });

  it('P1-WIRE-10 & P2-05: parses CRLF SSE streams, cancels reader on error, cleans abort listeners, and enforces client timeoutMs + OpenAPI 3.1 schemas', async () => {
    const slowTool = defineTool({
      id: 'http.slow',
      version: '1.0.0',
      summary: 'Slow tool for timeout and SSE test',
      mutates: false,
      policy: { minRole: 'user' },
      input: z.object({ delayMs: z.number().int().min(0) }),
      output: z.object({ ok: z.boolean() }),
      execute: async (input, ctx) => {
        await ctx.reportProgress?.({ step: 'start', current: 1, total: 2, percent: 50 });
        if (input.delayMs > 0) {
          await new Promise<void>((resolve, reject) => {
            const t = setTimeout(resolve, input.delayMs);
            ctx.signal?.addEventListener(
              'abort',
              () => {
                clearTimeout(t);
                reject(new Error('Aborted'));
              },
              { once: true }
            );
          });
        }
        return { data: { ok: true } };
      },
      goldenTests: [
        { name: 'gt', input: { delayMs: 0 }, expectOutput: (o) => o.ok === true },
      ],
    });

    const registry = await createRegistry([slowTool] as const);
    const runtime = createRuntime({ registry, undoLedger: new InMemoryUndoLedger() });
    const app = createHttpAdapter(runtime);

    // 1. Verify CRLF (\r\n\r\n) SSE parsing and reader.cancel() on error frame
    let readerCancelled = false;
    const crlfClient = createTaacClient<typeof runtime>('http://localhost', {
      fetch: async () => {
        const encoder = new TextEncoder();
        const progressLine =
          'event: progress\r\ndata: {"progress":{"step":"crlf","current":1,"total":2,"percent":50}}\r\n\r\n';
        const errorLine =
          'event: error\r\ndata: {"error":{"code":"ERR_CUSTOM","message":"Simulated stream error","statusCode":422}}\r\n\r\n';
        let step = 0;
        const body = new ReadableStream<Uint8Array>({
          pull(ctrl) {
            if (step === 0) {
              step++;
              ctrl.enqueue(encoder.encode(progressLine));
            } else if (step === 1) {
              step++;
              ctrl.enqueue(encoder.encode(errorLine));
            }
          },
          cancel() {
            readerCancelled = true;
          },
        });
        return new Response(body, {
          status: 200,
          headers: { 'content-type': 'text/event-stream; charset=utf-8' },
        });
      },
    });

    const seenSteps: string[] = [];
    await assert.rejects(
      () =>
        crlfClient.executeStream(
          'http.slow',
          { delayMs: 0 },
          {
            format: 'sse',
            onProgress: (ev) => seenSteps.push(ev.step ?? ''),
          }
        ),
      (err: unknown) =>
        err instanceof TaacError && err.code === 'ERR_CUSTOM' && err.statusCode === 422
    );
    assert.deepEqual(seenSteps, ['crlf']);
    assert.equal(readerCancelled, true, 'reader.cancel() must be called on early stream error');

    // 2. Verify createTaacClient timeoutMs rejects with 504 ERR_TIMEOUT
    const liveClient = createTaacClient<typeof runtime>('http://localhost', {
      timeoutMs: 35,
      fetch: (input, init) => Promise.resolve(app.request(input, init)),
    });
    await assert.rejects(
      () => liveClient.execute('http.slow', { delayMs: 500 }),
      (err: unknown) =>
        err instanceof TaacError && err.code === 'ERR_TIMEOUT' && err.statusCode === 504
    );

    // 3. Verify OpenAPI 3.1 SSE/NDJSON/securitySchemes completeness
    const spec = generateOpenApiSpec(runtime) as any;
    assert.equal(spec.openapi, '3.1.0');
    assert.ok(spec.components?.securitySchemes?.TaacTenantHeader);
    assert.ok(spec.components?.securitySchemes?.TaacRoleHeader);
    const execOp = spec.paths?.['/taac/tools/http.slow/execute']?.post;
    assert.ok(execOp);
    assert.ok(execOp.parameters.some((p: any) => p.name === 'stream' && p.in === 'query'));
    assert.ok(execOp.responses?.['200']?.content?.['text/event-stream']);
    assert.ok(execOp.responses?.['200']?.content?.['application/x-ndjson']);
    assert.ok(execOp.responses?.['413']);
  });

  it('Batch 7 (NEW-WIRE-01 & NEW-WIRE-03): enforces tool.ports.computeStateHash + requireComputeStateHash across HTTP calls/transactions and scrubs tenant secret tokens on validation errors', async () => {
    let currentHash = 'http-hash-v1';

    const stateHashTool = defineTool({
      id: 'http.stateHashTool',
      version: '1.0.0',
      summary: 'HTTP tool using per-tool computeStateHash',
      mutates: true,
      ports: {
        computeStateHash: async () => currentHash,
      },
      policy: { minRole: 'team', requireDryRunBeforeExecute: true },
      input: z.object({ id: z.string() }),
      output: z.object({ ok: z.boolean() }),
      dryRun: async (inp, ctx) => ({
        canExecute: true,
        reversible: true,
        preconditionStateHash: await ctx.computeStateHash!(inp),
      }),
      execute: async () => ({ data: { ok: true }, undoPayload: {} }),
      undo: async () => {},
      goldenTests: [
        {
          name: 'gt',
          input: { id: '1' },
          mockPorts: () => ({ computeStateHash: async () => 'gt-http-hash' }),
          verifyUndo: false,
          expectOutput: (o) => o.ok === true,
        },
      ],
    });

    const missingHashTool = defineTool({
      id: 'http.missingHashTool',
      version: '1.0.0',
      summary: 'HTTP mutating tool missing computeStateHash',
      mutates: true,
      ports: {},
      policy: { minRole: 'team', requireDryRunBeforeExecute: true },
      input: z.object({ id: z.string() }),
      output: z.object({ ok: z.boolean() }),
      dryRun: async () => ({
        canExecute: true,
        reversible: true,
        preconditionStateHash: '',
      }),
      execute: async () => ({ data: { ok: true }, undoPayload: {} }),
      undo: async () => {},
      goldenTests: [
        {
          name: 'gt',
          input: { id: 'm1' },
          verifyUndo: false,
          expectOutput: (o) => o.ok === true,
        },
      ],
    });

    const registry = await createRegistry([stateHashTool, missingHashTool] as const);
    const runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      requireComputeStateHash: true,
    });
    const app = createHttpAdapter(runtime, {
      contextFactory: () => ({
        tenantId: 't-wire01',
        callerId: 'op-1',
        callerRole: 'team',
      }),
    });
    const client = createTaacClient<typeof runtime>('http://localhost', {
      fetch: (input, init) => Promise.resolve(app.request(input, init)),
    });

    // 1. Single dryRun uses tool.ports.computeStateHash ('http-hash-v1')
    const dryReceipt = await client.dryRun('http.stateHashTool', { id: '1' });
    assert.equal(dryReceipt.preconditionStateHash, 'http-hash-v1');
    assert.ok(dryReceipt.dryRunApprovalToken);

    // 2. Concurrent state mutation between dryRun and execute fails with 409 ERR_DRYRUN_STATE_DRIFT
    currentHash = 'http-hash-v2';
    await assert.rejects(
      () =>
        client.execute(
          'http.stateHashTool',
          { id: '1' },
          { dryRunApprovalToken: dryReceipt.dryRunApprovalToken! }
        ),
      (err: unknown) =>
        err instanceof TaacError &&
        err.code === TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT &&
        err.statusCode === 409
    );

    // 3. Re-dryRun + execute and autoDryRun transaction commit cleanly when hash stays stable
    const freshDry = await client.dryRun('http.stateHashTool', { id: '1' });
    const execOk = await client.execute(
      'http.stateHashTool',
      { id: '1' },
      { dryRunApprovalToken: freshDry.dryRunApprovalToken! }
    );
    assert.equal(execOk.data.ok, true);

    const txRes = await client.executeTransaction(
      [{ toolId: 'http.stateHashTool', input: { id: 'tx-1' } }],
      { autoDryRun: true }
    );
    assert.equal(txRes.status, 'COMMITTED');

    // 4. Tool lacking computeStateHash under requireComputeStateHash: true fails with 409 ERR_DRYRUN_STATE_DRIFT
    await assert.rejects(
      () => client.dryRun('http.missingHashTool', { id: 'm1' }),
      (err: unknown) =>
        err instanceof TaacError &&
        err.code === TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT &&
        err.statusCode === 409
    );

    // NEW-WIRE-03: tenant-scoped secret validation failure scrubs raw secret in HTTP response
    const vault = new PiiSessionVault('http-wire03-secret-key-32-bytes!!');
    const rawSecret = 'sk-live-SUPER-SECRET-HTTP-9999';
    const secretToken = vault.tokenize(rawSecret, 'secret', 'tenant-secret-http');

    const secretCheckTool = defineTool({
      id: 'http.secretCheck',
      version: '1.0.0',
      summary: 'Validates secret prefix with tenant scrubbing',
      mutates: true,
      policy: { minRole: 'team', requireDryRunBeforeExecute: false },
      input: z.object({
        apiKey: pii(
          z.string().superRefine((val, ctx) => {
            if (val.startsWith('sk-live-')) {
              ctx.addIssue({ code: 'custom', message: `Forbidden live key: ${val}` });
            }
          }),
          { category: 'secret', redaction: 'omit' }
        ),
      }),
      output: z.object({ accepted: z.boolean() }),
      execute: async () => ({ data: { accepted: true }, undoPayload: {} }),
      undo: async () => {},
      goldenTests: [
        {
          name: 'gt',
          input: { apiKey: 'sk-test-safe' },
          mockPorts: () => ({ computeStateHash: async () => 'gt-sec-http' }),
          verifyUndo: false,
          expectOutput: (o) => o.accepted === true,
        },
      ],
    });

    const secRegistry = await createRegistry([secretCheckTool] as const);
    const secRuntime = createRuntime({
      registry: secRegistry,
      undoLedger: new InMemoryUndoLedger(),
      piiVault: vault,
    });
    const secApp = createHttpAdapter(secRuntime, {
      contextFactory: () => ({
        tenantId: 'tenant-secret-http',
        callerId: 'op-1',
        callerRole: 'team',
        recipient: 'ai',
      }),
    });

    const errRes = await secApp.request('http://localhost/taac/tools/http.secretCheck/execute', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ apiKey: secretToken }),
    });
    assert.equal(errRes.status, 400);
    const errText = await errRes.text();
    const errJson = JSON.parse(errText) as any;
    assert.equal(errJson.error.code, TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED);
    assert.equal(errText.includes(rawSecret), false, 'HTTP validation error leaked raw tenant secret');
  });
});
