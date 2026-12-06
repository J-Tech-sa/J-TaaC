/**
 * J-TaaC Core In-Process Dispatch Overhead Benchmark Suite
 *
 * Verifies that end-to-end in-process tool dispatch overhead remains strictly < 0.5 ms p95:
 * 1. 4-Tier Sovereign NCA ECC RBAC check
 * 2. Inbound Saudi PDPL Article 29 RAM detokenization (pii_ref handles -> raw in RAM before validation)
 * 3. Zod v4 schema validation (input parsing)
 * 4. Business execution handler (in-memory)
 * 5. Input and output canonicalization (RFC 8785 JCS) + SHA-256 hash generation
 * 6. Zod v4 schema validation (output parsing)
 * 7. Outbound Saudi PDPL Article 29 privacy scrubbing (raw PII -> session pii_ref handles for AI callers)
 *
 * High-resolution timing: performance.now()
 * Protocol: 100 warmup iterations, then 1,000 measured iterations.
 * Reports: p50, p90, p95, p99, mean, min, max.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';

if (!globalThis.crypto) {
  (globalThis as any).crypto = webcrypto;
}

import { z } from 'zod';

import {
  executeTool,
  dryRunTool,
  createRuntime,
  createRegistry,
  WebCryptoProvider,
  InMemoryUndoLedger,
  pii,
  PiiSessionVault,
  toToolJsonSchema,
  toCompactCatalog,
  type ToolDefinition,
  type ToolContext,
} from '../src/index.ts';
import { NodeCryptoProvider } from '../src/node/index.ts';

interface LatencyStats {
  count: number;
  min: number;
  max: number;
  mean: number;
  p50: number;
  p90: number;
  p95: number;
  p99: number;
}

function calculatePercentiles(latencies: number[]): LatencyStats {
  const sorted = [...latencies].sort((a, b) => a - b);
  const count = sorted.length;
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const mean = sum / count;
  const min = sorted[0]!;
  const max = sorted[count - 1]!;
  const p50 = sorted[Math.floor(count * 0.5)]!;
  const p90 = sorted[Math.floor(count * 0.9)]!;
  const p95 = sorted[Math.floor(count * 0.95)]!;
  const p99 = sorted[Math.floor(count * 0.99)]!;
  return { count, min, max, mean, p50, p90, p95, p99 };
}

function formatStats(label: string, stats: LatencyStats): string {
  return [
    `[BENCHMARK] ${label}`,
    `  iterations: ${stats.count}`,
    `  min:        ${stats.min.toFixed(4)} ms (${(stats.min * 1000).toFixed(1)} µs)`,
    `  mean:       ${stats.mean.toFixed(4)} ms (${(stats.mean * 1000).toFixed(1)} µs)`,
    `  p50:        ${stats.p50.toFixed(4)} ms (${(stats.p50 * 1000).toFixed(1)} µs)`,
    `  p90:        ${stats.p90.toFixed(4)} ms (${(stats.p90 * 1000).toFixed(1)} µs)`,
    `  p95:        ${stats.p95.toFixed(4)} ms (${(stats.p95 * 1000).toFixed(1)} µs) [SLA: < 0.5000 ms]`,
    `  p99:        ${stats.p99.toFixed(4)} ms (${(stats.p99 * 1000).toFixed(1)} µs)`,
    `  max:        ${stats.max.toFixed(4)} ms (${(stats.max * 1000).toFixed(1)} µs)`,
  ].join('\n');
}

describe('Core In-Process Dispatch Overhead Benchmark', () => {
  const WARMUP_ROUNDS = 100;
  const MEASURED_ROUNDS = 1000;
  const P95_DISPATCH_SLA_MS = 0.5; // Dispatch SLA Limit: < 0.5 ms p95

  // Standard benchmark tool with RBAC, Zod schemas, and bidirectional Saudi PDPL PII fields
  const customerLookupTool: ToolDefinition = {
    id: 'benchmark.customer.lookup',
    version: '1.0.0',
    summary: 'Lookup citizen profile',
    mutates: false,
    policy: {
      minRole: 'team',
    },
    input: z.object({
      requestId: z.string(),
      nationalId: pii(z.string().regex(/^[12]\d{9}$/), {
        category: 'saudi_national_id',
        redaction: 'mask',
      }),
      reason: z.string(),
    }),
    output: z.object({
      found: z.boolean(),
      nationalId: pii(z.string(), {
        category: 'saudi_national_id',
        redaction: 'mask',
      }),
      email: pii(z.string(), {
        category: 'email',
        redaction: 'mask',
      }),
      fullName: z.string(),
      status: z.string(),
    }),
    execute: async (input: any) => ({
      data: {
        found: true,
        nationalId: input.nationalId,
        email: 'user@example.sa',
        fullName: 'Example Citizen',
        status: 'verified',
      },
    }),
    goldenTests: [
      {
        name: 'perf test verification',
        input: { requestId: 'req-0', nationalId: '1098765432', reason: 'bench' },
        expectOutput: (out) => out.found === true,
      },
    ],
  };

  const context: ToolContext = {
    tenantId: 'tenant-sa-benchmark',
    callerId: 'agent-benchmark-worker',
    callerRole: 'team',
  };

  it('proves < 0.5 ms p95 dispatch latency with NodeCryptoProvider', async () => {
    const vault = new PiiSessionVault({ secret: 'benchmark-vault-secret-node' });
    const crypto = new NodeCryptoProvider();

    // Setup input with a pre-tokenized pii_ref handle to exercise in-RAM detokenization
    const rawNationalId = '1098765432';
    const nationalIdHandle = vault.tokenize(rawNationalId, 'saudi_national_id');
    const inputPayload = {
      requestId: 'req-bench-100',
      nationalId: nationalIdHandle,
      reason: 'security_audit',
    };

    const options = {
      piiVault: vault,
      crypto,
      recipient: 'ai' as const,
      systemSecret: 'benchmark-system-secret',
    };

    // 1. Warmup phase (100 iterations)
    for (let i = 0; i < WARMUP_ROUNDS; i++) {
      const res = await executeTool(customerLookupTool, context, inputPayload, options);
      assert.equal(res.data.found, true);
    }

    // 2. Measured phase (1,000 iterations)
    const latencies: number[] = new Array(MEASURED_ROUNDS);
    for (let i = 0; i < MEASURED_ROUNDS; i++) {
      const t0 = performance.now();
      const receipt = await executeTool(customerLookupTool, context, inputPayload, options);
      const t1 = performance.now();
      latencies[i] = t1 - t0;

      // Sanity check: confirm outbound PII handle scrubbed (0.0 B raw PII)
      assert.ok(receipt.data.nationalId.startsWith('pii_ref:'));
    }

    const stats = calculatePercentiles(latencies);
    console.log('\n' + formatStats('NodeCryptoProvider Dispatch', stats));

    // Assertions
    assert.equal(stats.count, MEASURED_ROUNDS);
    assert.ok(
      stats.p95 < P95_DISPATCH_SLA_MS,
      `p95 dispatch latency ${stats.p95.toFixed(4)} ms exceeds SLA threshold of ${P95_DISPATCH_SLA_MS} ms`
    );
    assert.ok(stats.p50 < P95_DISPATCH_SLA_MS, 'p50 latency must be well below 0.5 ms');
    assert.ok(stats.p90 < P95_DISPATCH_SLA_MS, 'p90 latency must be well below 0.5 ms');
  });

  it('proves < 0.5 ms p95 dispatch latency with isomorphic WebCryptoProvider', async () => {
    const vault = new PiiSessionVault('benchmark-vault-secret-web');
    const crypto = new WebCryptoProvider();

    const rawNationalId = '1098765432';
    const nationalIdHandle = vault.tokenize(rawNationalId, 'saudi_national_id');
    const inputPayload = {
      requestId: 'req-bench-200',
      nationalId: nationalIdHandle,
      reason: 'compliance_review',
    };

    const options = {
      piiVault: vault,
      crypto,
      recipient: 'ai' as const,
      systemSecret: 'benchmark-system-secret',
    };

    // 1. Warmup phase (100 iterations)
    for (let i = 0; i < WARMUP_ROUNDS; i++) {
      const res = await executeTool(customerLookupTool, context, inputPayload, options);
      assert.equal(res.data.found, true);
    }

    // 2. Measured phase (1,000 iterations)
    const latencies: number[] = new Array(MEASURED_ROUNDS);
    for (let i = 0; i < MEASURED_ROUNDS; i++) {
      const t0 = performance.now();
      const receipt = await executeTool(customerLookupTool, context, inputPayload, options);
      const t1 = performance.now();
      latencies[i] = t1 - t0;

      assert.ok(receipt.data.nationalId.startsWith('pii_ref:'));
    }

    const stats = calculatePercentiles(latencies);
    console.log('\n' + formatStats('WebCryptoProvider Dispatch (Isomorphic)', stats));

    assert.equal(stats.count, MEASURED_ROUNDS);
    assert.ok(
      stats.p95 < P95_DISPATCH_SLA_MS,
      `p95 dispatch latency ${stats.p95.toFixed(4)} ms exceeds SLA threshold of ${P95_DISPATCH_SLA_MS} ms`
    );
    assert.ok(stats.p50 < P95_DISPATCH_SLA_MS, 'p50 latency must be below 0.5 ms');
  });

  it('proves < 0.5 ms p95 dispatch latency through createRuntime facade coordinator', async () => {
    const registry = await createRegistry();
    const ledger = new InMemoryUndoLedger();
    const vault = new PiiSessionVault({ secret: 'benchmark-runtime-secret' });
    const crypto = new NodeCryptoProvider();

    await registry.registerTool(customerLookupTool);

    const runtime = createRuntime({
      registry,
      undoLedger: ledger,
      piiVault: vault,
      crypto,
      systemSecret: 'benchmark-runtime-system-secret',
    });

    const rawNationalId = '1098765432';
    const nationalIdHandle = vault.tokenize(rawNationalId, 'saudi_national_id');
    const inputPayload = {
      requestId: 'req-runtime-300',
      nationalId: nationalIdHandle,
      reason: 'automated_dispatch',
    };

    // Warmup
    for (let i = 0; i < WARMUP_ROUNDS; i++) {
      await runtime.execute(customerLookupTool.id, context, inputPayload, { recipient: 'ai' });
    }

    // Measured
    const latencies: number[] = new Array(MEASURED_ROUNDS);
    for (let i = 0; i < MEASURED_ROUNDS; i++) {
      const t0 = performance.now();
      const receipt = await runtime.execute<any>(
        customerLookupTool.id,
        context,
        inputPayload,
        { recipient: 'ai' }
      );
      const t1 = performance.now();
      latencies[i] = t1 - t0;

      assert.equal(receipt.data.found, true);
    }

    const stats = calculatePercentiles(latencies);
    console.log('\n' + formatStats('createRuntime Facade Dispatch', stats));

    assert.equal(stats.count, MEASURED_ROUNDS);
    assert.ok(
      stats.p95 < P95_DISPATCH_SLA_MS,
      `p95 runtime facade dispatch latency ${stats.p95.toFixed(4)} ms exceeds ${P95_DISPATCH_SLA_MS} ms`
    );
  });

  it('proves < 0.5 ms p95 dispatch latency for mutating tool with atomic UndoRecord persistence', async () => {
    const ledger = new InMemoryUndoLedger();
    const crypto = new NodeCryptoProvider();

    let accountBalance = 1000000;
    const mutatingTransferTool: ToolDefinition = {
      id: 'benchmark.wallet.transfer',
      version: '1.0.0',
      summary: 'Perform atomic wallet balance update',
      mutates: true,
      policy: { minRole: 'team' },
      input: z.object({
        account: z.string(),
        amount: z.number().int().positive(),
      }),
      output: z.object({
        success: z.boolean(),
        newBalance: z.number(),
      }),
      execute: async (input: any) => {
        accountBalance -= input.amount;
        return {
          data: { success: true, newBalance: accountBalance },
          undoPayload: { refundAmount: input.amount },
        };
      },
      undo: async (undoData: any) => {
        accountBalance += undoData.refundAmount;
      },
      goldenTests: [
        {
          name: 'wallet transfer smoke',
          input: { account: 'ACC-001', amount: 10 },
          expectOutput: (out) => out.success === true,
        },
      ],
    };

    const inputPayload = { account: 'SA-BENCH-999', amount: 10 };
    const options = {
      undoLedger: ledger,
      crypto,
      systemSecret: 'benchmark-mutating-secret',
    };

    // Warmup
    for (let i = 0; i < WARMUP_ROUNDS; i++) {
      await executeTool(mutatingTransferTool, context, inputPayload, options);
    }

    // Measured
    const latencies: number[] = new Array(MEASURED_ROUNDS);
    for (let i = 0; i < MEASURED_ROUNDS; i++) {
      const t0 = performance.now();
      const receipt = await executeTool(mutatingTransferTool, context, inputPayload, options);
      const t1 = performance.now();
      latencies[i] = t1 - t0;

      assert.ok(receipt.undoToken);
    }

    const stats = calculatePercentiles(latencies);
    console.log('\n' + formatStats('Mutating Tool Dispatch + UndoRecord Persistence', stats));

    assert.equal(stats.count, MEASURED_ROUNDS);
    assert.ok(
      stats.p95 < P95_DISPATCH_SLA_MS,
      `p95 mutating tool dispatch latency ${stats.p95.toFixed(4)} ms exceeds ${P95_DISPATCH_SLA_MS} ms`
    );
  });

  it('measures progressive disclosure schema compilation overhead (< 0.2 ms p95)', () => {
    // Warmup
    for (let i = 0; i < WARMUP_ROUNDS; i++) {
      toToolJsonSchema(customerLookupTool);
      toCompactCatalog([customerLookupTool]);
    }

    const latencies: number[] = new Array(MEASURED_ROUNDS);
    for (let i = 0; i < MEASURED_ROUNDS; i++) {
      const t0 = performance.now();
      const schema = toToolJsonSchema(customerLookupTool);
      const catalog = toCompactCatalog([customerLookupTool]);
      const t1 = performance.now();
      latencies[i] = t1 - t0;

      assert.ok(schema);
      assert.ok(catalog.length > 0);
    }

    const stats = calculatePercentiles(latencies);
    console.log('\n' + formatStats('Progressive Disclosure Schema Compilation', stats));

    assert.equal(stats.count, MEASURED_ROUNDS);
    assert.ok(stats.p95 < 0.2, `p95 schema compilation latency ${stats.p95.toFixed(4)} ms exceeds 0.2 ms`);
  });
});
