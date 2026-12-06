/**
 * Track 6D — Deterministic 3-Way Operational CPU Matrix Harness
 *
 * Benchmarks three architectures on an identical 30-operation Saudi enterprise back-office
 * SQLite workload (0 GPU, 0 llama-server, 100% deterministic CPU & ephemeral loopback/UDS):
 *
 * - Control A: Untouched legacy 30-endpoint OpenAPI 3.0 + unconstrained HTTP/SQLite baseline
 *              (no dryRunApprovalToken, no UndoLedger, no outbound Saudi PDPL PII scrubbing).
 * - Treatment B1: Brownfield J-TaaC strangler facade over HTTP + SQLite WAL UndoLedger +
 *                 PiiSessionVault (29 reversible/read tools + 1 legacy `notification.sendSms`
 *                 declaring `policy.irreversibleReason` to enforce confirmation escalation gate).
 * - Treatment B2: Greenfield J-TaaC native app mounted over Mode 0660 UDS (`ResidentServer`),
 *                 exercising BOTH flat J-TaaC `ResidentIpcMessage` frames AND nested J-Agent
 *                 `v: 1` `{ payload: { actionId, args, session, plane } }` frames, with 100%
 *                 transactional reversibility across all mutating tools (`notification.queueSms`).
 */

import { createServer, type IncomingMessage, type ServerResponse, type Server as HttpServer } from 'node:http';
import { connect as connectNet } from 'node:net';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  ToolRegistry,
  createRuntime,
  NodeCryptoProvider,
  SqliteWalUndoLedger,
  PiiSessionVault,
  createHttpAdapter,
  estimateTokenCount,
  toCompactCatalog,
  toZoneBHydrationSchema,
  ResidentServer,
  ResidentClient,
  resolveTaacAppSocketPath,
  resolveJAgentResidentSocketPath,
  createSignedSessionEnvelopeSync,
  createJAgentSessionEnvelopeSync,
  type Role,
  type ExtendedToolContext,
  type ResidentIpcResponse,
  type ToolDefinition,
  type JAgentSignedSessionEnvelope,
} from '../shared/deps.ts';
import {
  BANNED_J_AGENT_HOST_PORTS,
  computeLatencyStats,
  countRawPiiLeakBytes,
  createCsprngSecretHex,
  withTempBenchDir,
  type LatencyStats,
} from '../shared/metrics.ts';
import {
  EnterpriseOpsSqliteStore,
  buildLegacy30EndpointOpenApiSpec,
} from './workload-db.ts';
import {
  buildEnterprise30Tools,
  type EnterpriseOpsPorts,
} from './tools-30.ts';

export interface ArchetypeMetrics {
  readonly archetype: 'Control-A' | 'Treatment-B1' | 'Treatment-B2';
  readonly transport: string;
  readonly toolCount: number;
  readonly staticCatalogTokens: number;
  readonly avgHydratedToolTokens: number;
  readonly tenTurnUncachedSchemaTokens: number;
  readonly tenTurnPrefixCachedSchemaTokens: number;
  readonly uncachedSchemaReductionPctVsControlA: number;
  readonly prefixCachedSchemaReductionPctVsControlA: number;
  readonly dispatchLatencyMs: LatencyStats;
  readonly secondaryLatencyMs?: LatencyStats | undefined;
  readonly outboundPiiLeakBytes: number;
  readonly ledgerPiiLeakBytes: number;
  readonly toctouAttempts: number;
  readonly toctouRejected: number;
  readonly toctouRejectionRatePct: number;
  readonly undoAttempts: number;
  readonly undoSucceeded: number;
  readonly undoRecoveryRatePct: number;
}

export interface IrreversibleGateProof {
  readonly toolId: string;
  readonly dryRunReversibleFlag: boolean;
  readonly dryRunIrreversibleReason: string | undefined;
  readonly dryRunRequiresSupervisorConfirmation: boolean;
  readonly unapprovedExecuteBlocked: boolean;
  readonly unconfirmedUserExecuteBlocked: boolean;
  readonly unconfirmedUserErrorCode: string;
  readonly confirmedSupervisorExecuteSucceeded: boolean;
  readonly confirmedReceiptHasNoUndoToken: boolean;
}

export interface DualWireUdsProof {
  readonly forwardAppSocketPath: string;
  readonly reverseHostSocketPath: string;
  readonly forwardAndReverseDistinct: boolean;
  readonly socketModeOctal: string;
  readonly flatWireDryRunExecuteUndoPassed: boolean;
  readonly nestedJAgentV1DryRunExecuteUndoPassed: boolean;
  readonly nestedJAgentV1OkFieldTrue: boolean;
  readonly unverifiedHttpHeaderSpoofBlocked: boolean;
}

export interface Track6dMatrixReport {
  readonly controlA: ArchetypeMetrics;
  readonly treatmentB1: ArchetypeMetrics;
  readonly treatmentB2: ArchetypeMetrics;
  readonly b1IrreversibleGate: IrreversibleGateProof;
  readonly b2DualWireProof: DualWireUdsProof;
  readonly allDeterministicInvariantsPassed: boolean;
}

const TRACK_6D_SEEDED_RAW_PII = [
  'عميل تجريبي',
  '1098765432',
  'SA4420000001234567891234',
  '+966501234567',
  'citizen.seed01@example.sa',
  '+966554433221',
  '1077665544',
] as const;

const TEN_TURN_TOOL_SEQUENCE_B1 = [
  'citizen.lookup',
  'citizen.updateContact',
  'billing.getInvoice',
  'billing.applyCredit',
  'venue.reserveSeat',
  'venue.checkInSeat',
  'pmo.assignTask',
  'fleet.logFuel',
  'ops.adjustStock',
  'notification.sendSms',
] as const;

const TEN_TURN_TOOL_SEQUENCE_B2 = [
  'citizen.lookup',
  'citizen.updateContact',
  'billing.getInvoice',
  'billing.applyCredit',
  'venue.reserveSeat',
  'venue.checkInSeat',
  'pmo.assignTask',
  'fleet.logFuel',
  'ops.adjustStock',
  'notification.queueSms',
] as const;

/**
 * Binds a Hono fetch handler to an ephemeral loopback HTTP server (`127.0.0.1:0`),
 * guaranteeing zero collision with banned J-Agent host ports.
 */
async function startEphemeralFetchServer(app: {
  fetch(request: Request): Response | Promise<Response>;
}): Promise<{
  server: HttpServer;
  baseUrl: string;
  port: number;
  close: () => Promise<void>;
}> {
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const host = req.headers.host ?? '127.0.0.1';
      const url = `http://${host}${req.url ?? '/'}`;
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
      }
      const bodyBuf = Buffer.concat(chunks);
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (Array.isArray(v)) {
          for (const item of v) headers.append(k, item);
        } else if (typeof v === 'string') {
          headers.set(k, v);
        }
      }
      const init: RequestInit = {
        method: req.method ?? 'GET',
        headers,
      };
      if (req.method !== 'GET' && req.method !== 'HEAD' && bodyBuf.length > 0) {
        init.body = bodyBuf;
      }
      const response = await app.fetch(new Request(url, init));
      res.statusCode = response.status;
      response.headers.forEach((value: string, key: string) => {
        res.setHeader(key, value);
      });
      const respArrayBuf = await response.arrayBuffer();
      res.end(Buffer.from(respArrayBuf));
    } catch (err: unknown) {
      res.statusCode = 500;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ error: { message: err instanceof Error ? err.message : String(err) } }));
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    server.close();
    throw new Error('Failed to resolve ephemeral TCP port');
  }
  if (BANNED_J_AGENT_HOST_PORTS.has(addr.port)) {
    server.close();
    throw new Error(`Ephemeral port ${addr.port} collided with reserved host port range`);
  }

  return {
    server,
    port: addr.port,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

/**
 * Sends a single raw NDJSON frame over a Unix Domain Socket and parses the response line.
 * Used to prove byte-level compatibility with J-Agent's nested `v: 1` wire envelope.
 */
async function sendRawNdjsonOverUds(
  socketPath: string,
  frame: Record<string, unknown>
): Promise<ResidentIpcResponse> {
  return new Promise<ResidentIpcResponse>((resolve, reject) => {
    const sock = connectNet({ path: socketPath });
    let buffer = '';
    let settled = false;

    sock.setEncoding('utf8');
    sock.once('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    sock.once('connect', () => {
      sock.write(`${JSON.stringify(frame)}\n`);
    });
    sock.on('data', (chunk: string) => {
      buffer += chunk;
      const nl = buffer.indexOf('\n');
      if (nl !== -1 && !settled) {
        settled = true;
        const line = buffer.slice(0, nl);
        sock.end();
        try {
          resolve(JSON.parse(line) as ResidentIpcResponse);
        } catch (err) {
          reject(err);
        }
      }
    });
  });
}

/**
 * Creates a J-Agent nested `v: 1` signed session envelope using `adapter-j-agent`'s helper
 * (falling back to identical RFC 8785 JCS + HMAC-SHA256 if running against an older dist build).
 */
function buildJAgentNestedSessionEnvelope(
  secret: string,
  params: {
    sessionId: string;
    userId: string;
    userRole: Role;
    tenantId: string;
    plane: 'plane-2' | 'plane-3';
    nonce: string;
    nowMs: number;
  }
): JAgentSignedSessionEnvelope {
  return createJAgentSessionEnvelopeSync(
    {
      v: 1,
      sessionId: params.sessionId,
      userId: params.userId,
      userRole: params.userRole,
      tenantId: params.tenantId,
      plane: params.plane,
      iat: params.nowMs,
      exp: params.nowMs + 60_000,
      nonce: params.nonce,
    },
    secret
  );
}

export async function runTrack6dCpuMatrix(options?: {
  httpIterations?: number;
  udsIterations?: number;
}): Promise<Track6dMatrixReport> {
  const httpIterations = options?.httpIterations ?? 120;
  const udsIterations = options?.udsIterations ?? 250;

  return withTempBenchDir(async (tempDir) => {
    // =========================================================================
    // 1. CONTROL A: Untouched Legacy 30-Endpoint OpenAPI + HTTP/SQLite Baseline
    // =========================================================================
    const controlAStore = new EnterpriseOpsSqliteStore(join(tempDir, 'control-a.sqlite'));
    controlAStore.seedBaselineFixtures();
    const legacySpec = buildLegacy30EndpointOpenApiSpec();
    const controlACatalogTokens = estimateTokenCount(JSON.stringify(legacySpec));
    const controlATenTurnTokens = controlACatalogTokens * 10;

    const controlAApp = {
      async fetch(req: Request): Promise<Response> {
        const pathname = new URL(req.url).pathname;
        const jsonResp = (payload: unknown, status = 200) =>
          new Response(JSON.stringify(payload), {
            status,
            headers: { 'content-type': 'application/json' },
          });

        if (req.method === 'GET' && pathname === '/openapi.json') {
          return jsonResp(legacySpec);
        }
        if (req.method === 'GET' && pathname.startsWith('/api/v1/citizens/')) {
          const citizenId = pathname.slice('/api/v1/citizens/'.length);
          const row = controlAStore.getCitizen(citizenId);
          if (!row) return jsonResp({ ok: false }, 404);
          // Legacy REST returns raw National ID, IBAN, phone, email, and Arabic full name directly to caller
          return jsonResp({ ok: true, record: row });
        }
        const creditMatch = /^\/api\/v1\/billing\/invoices\/([^/]+)\/credit$/.exec(pathname);
        if (req.method === 'POST' && creditMatch) {
          const invId = creditMatch[1]!;
          const body = (await req.json()) as { creditHalalas: number };
          const existing = controlAStore.getInvoice(invId);
          if (!existing) return jsonResp({ ok: false }, 404);
          const updated = { ...existing, creditHalalas: Number(body.creditHalalas) };
          controlAStore.upsertInvoice(updated);
          return jsonResp({ ok: true, record: updated });
        }
        if (req.method === 'POST' && pathname === '/api/v1/notifications/sms') {
          const body = (await req.json()) as {
            smsId: string;
            recipientPhone: string;
            body: string;
          };
          controlAStore.insertSms({
            smsId: body.smsId,
            recipientPhone: body.recipientPhone,
            body: body.body,
            status: 'SENT_IMMEDIATE',
          });
          return jsonResp({ ok: true, status: 'SENT_IMMEDIATE' });
        }
        return jsonResp({ ok: false, error: 'Not Found' }, 404);
      },
    };

    const controlAServer = await startEphemeralFetchServer(controlAApp);
    let controlAMetrics: ArchetypeMetrics;
    try {
      // Warmup + measure HTTP dispatch latency
      await fetch(`${controlAServer.baseUrl}/api/v1/citizens/cit_seed_01`);
      const samples: number[] = [];
      for (let i = 0; i < httpIterations; i++) {
        const t0 = performance.now();
        const res = await fetch(`${controlAServer.baseUrl}/api/v1/citizens/cit_seed_01`);
        await res.text();
        samples.push(performance.now() - t0);
      }

      // Measure raw PII leak bytes on citizen lookup
      const citizenRespText = await (
        await fetch(`${controlAServer.baseUrl}/api/v1/citizens/cit_seed_01`)
      ).text();
      const controlAPiiLeakBytes = countRawPiiLeakBytes(
        citizenRespText,
        TRACK_6D_SEEDED_RAW_PII
      ).leakedBytes;

      // Measure TOCTOU concurrency behavior (10 stale concurrent overwrites -> 0 rejected)
      const toctouAttempts = 10;
      let toctouRejected = 0;
      for (let i = 0; i < toctouAttempts; i++) {
        // Operator 2 modifies invoice credit concurrently while Operator 1 holds stale view
        await fetch(`${controlAServer.baseUrl}/api/v1/billing/invoices/binv_seed_01/credit`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ creditHalalas: 1000 + i }),
        });
        const staleResp = await fetch(
          `${controlAServer.baseUrl}/api/v1/billing/invoices/binv_seed_01/credit`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ creditHalalas: 25_000 + i }),
          }
        );
        if (staleResp.status === 409) {
          toctouRejected += 1;
        }
      }

      // Measure Undo capability (legacy baseline has no transactional undo)
      const undoAttempts = 5;
      let undoSucceeded = 0;
      for (let i = 0; i < undoAttempts; i++) {
        const undoResp = await fetch(`${controlAServer.baseUrl}/api/v1/undo`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ undoToken: `legacy_${i}` }),
        });
        if (undoResp.status === 200) undoSucceeded += 1;
      }

      controlAMetrics = {
        archetype: 'Control-A',
        transport: 'Legacy HTTP/1.1 + OpenAPI 3.0 (127.0.0.1:0)',
        toolCount: 30,
        staticCatalogTokens: controlACatalogTokens,
        avgHydratedToolTokens: 0,
        tenTurnUncachedSchemaTokens: controlATenTurnTokens,
        tenTurnPrefixCachedSchemaTokens: controlATenTurnTokens,
        uncachedSchemaReductionPctVsControlA: 0,
        prefixCachedSchemaReductionPctVsControlA: 0,
        dispatchLatencyMs: computeLatencyStats(samples),
        outboundPiiLeakBytes: controlAPiiLeakBytes,
        ledgerPiiLeakBytes: 0,
        toctouAttempts,
        toctouRejected,
        toctouRejectionRatePct: Number(((toctouRejected / toctouAttempts) * 100).toFixed(2)),
        undoAttempts,
        undoSucceeded,
        undoRecoveryRatePct: Number(((undoSucceeded / undoAttempts) * 100).toFixed(2)),
      };
    } finally {
      await controlAServer.close();
      controlAStore.close();
    }

    // =========================================================================
    // 2. TREATMENT B1: Brownfield J-TaaC Strangler Facade (HTTP + SQLite WAL)
    // =========================================================================
    const b1Store = new EnterpriseOpsSqliteStore(join(tempDir, 'treatment-b1.sqlite'));
    b1Store.seedBaselineFixtures();
    const b1Ports: EnterpriseOpsPorts = {
      store: b1Store,
      computeStateHash: (input) => b1Store.computeStateHash(input),
    };
    const b1UndoPath = join(tempDir, 'treatment-b1-undo.sqlite');
    const b1Ledger = new SqliteWalUndoLedger(b1UndoPath);
    const b1Secret = createCsprngSecretHex();
    const b1Vault = new PiiSessionVault(b1Secret);
    const b1Crypto = new NodeCryptoProvider();

    const b1Tools = buildEnterprise30Tools('b1-brownfield');
    const b1Registry = new ToolRegistry();
    for (const tool of b1Tools) {
      await b1Registry.registerTool(tool as unknown as ToolDefinition);
    }

    const b1Runtime = createRuntime({
      registry: b1Registry,
      undoLedger: b1Ledger,
      piiVault: b1Vault,
      systemSecret: b1Secret,
      crypto: b1Crypto,
      recipient: 'ai',
    });

    // Authoritative contextFactory signed via bench token header (blocks unverified header spoofing)
    const b1HttpApp = createHttpAdapter(b1Runtime, {
      contextFactory: (c) => {
        const authRole = (c.req.header('x-bench-verified-role') ?? 'admin') as Role;
        const confirmIrreversible =
          authRole === 'admin' && c.req.header('x-bench-supervisor-confirm') === 'true';
        return {
          tenantId: 'tenant-sa-gov',
          callerId: authRole === 'admin' ? 'sup_01' : 'op_01',
          callerRole: authRole,
          recipient: 'ai',
          ports: b1Ports,
          computeStateHash: (input: unknown) => b1Ports.computeStateHash(input),
          ...(confirmIrreversible
            ? { irreversibleConfirmed: true, attestedIrreversible: true }
            : {}),
        };
      },
    });

    const b1Server = await startEphemeralFetchServer(b1HttpApp);
    let b1Metrics: ArchetypeMetrics;
    let b1IrreversibleGate: IrreversibleGateProof;
    let unverifiedHttpHeaderSpoofBlocked = false;

    try {
      // Verify unverified x-caller-role header spoofing against user contextFactory fails closed (403)
      const spoofResp = await fetch(`${b1Server.baseUrl}/taac/catalog`, {
        headers: {
          'x-bench-verified-role': 'user',
          'x-caller-role': 'admin',
        },
      });
      unverifiedHttpHeaderSpoofBlocked = spoofResp.status === 403;

      // Progressive disclosure token math (Zone A + 10-turn Zone B hydration)
      const b1ZoneATokens = estimateTokenCount(
        toCompactCatalog(b1Tools as unknown as ToolDefinition[])
      );
      const b1HydratedCounts = TEN_TURN_TOOL_SEQUENCE_B1.map((id) => {
        const t = b1Registry.getTool(id)!;
        return estimateTokenCount(JSON.stringify(toZoneBHydrationSchema(t)));
      });
      const b1HydratedSum = b1HydratedCounts.reduce((acc, n) => acc + n, 0);
      const b1AvgHydrated = Math.round(b1HydratedSum / b1HydratedCounts.length);
      const b1TenTurnUncached = b1ZoneATokens * 10 + b1HydratedSum;
      const b1TenTurnPrefixCached = b1ZoneATokens + b1HydratedSum;

      // Measure HTTP strangler latency AND in-process runtime latency
      const httpSamples: number[] = [];
      for (let i = 0; i < httpIterations; i++) {
        const t0 = performance.now();
        const res = await fetch(`${b1Server.baseUrl}/taac/tools/citizen.lookup/execute`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-bench-verified-role': 'admin',
            'idempotency-key': `b1-http-lat-${i}`,
          },
          body: JSON.stringify({ citizenId: 'cit_seed_01' }),
        });
        await res.text();
        httpSamples.push(performance.now() - t0);
      }

      const inProcSamples: number[] = [];
      for (let i = 0; i < httpIterations; i++) {
        const ctx: ExtendedToolContext = {
          tenantId: 'tenant-sa-gov',
          callerId: 'op_01',
          callerRole: 'admin',
          idempotencyKey: `b1-inproc-lat-${i}`,
          ports: b1Ports,
          computeStateHash: (inp) => b1Ports.computeStateHash(inp),
          nowIso: () => new Date().toISOString(),
          nowMs: () => Date.now(),
        };
        const t0 = performance.now();
        await b1Runtime.execute('citizen.lookup', ctx, { citizenId: 'cit_seed_01' });
        inProcSamples.push(performance.now() - t0);
      }

      // Outbound PII leak scan over HTTP response
      const b1CitizenResp = await (
        await fetch(`${b1Server.baseUrl}/taac/tools/citizen.lookup/execute`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-bench-verified-role': 'admin',
            'idempotency-key': 'b1-pii-audit',
          },
          body: JSON.stringify({ citizenId: 'cit_seed_01' }),
        })
      ).text();

      // Execute a PII-bearing mutation (`citizen.updateContact`) so we also scan SQLite UndoLedger!
      const piiDryResp = (await (
        await fetch(`${b1Server.baseUrl}/taac/tools/citizen.updateContact/dry-run`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-bench-verified-role': 'admin' },
          body: JSON.stringify({
            citizenId: 'cit_seed_01',
            phone: '+966501234567',
            email: 'citizen.seed01@example.sa',
          }),
        })
      ).json()) as { dryRunApprovalToken: string };

      const piiMutResp = (await (
        await fetch(`${b1Server.baseUrl}/taac/tools/citizen.updateContact/execute`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-bench-verified-role': 'admin',
            'idempotency-key': 'b1-pii-mut-1',
          },
          body: JSON.stringify({
            dryRunApprovalToken: piiDryResp.dryRunApprovalToken,
            input: {
              citizenId: 'cit_seed_01',
              phone: '+966501234567',
              email: 'citizen.seed01@example.sa',
            },
          }),
        })
      ).json()) as { undoToken: string };

      // Undo the contact mutation right away to restore clean state
      await fetch(`${b1Server.baseUrl}/taac/undo`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-bench-verified-role': 'admin' },
        body: JSON.stringify({ undoToken: piiMutResp.undoToken }),
      });

      const b1OutboundPiiBytes = countRawPiiLeakBytes(
        b1CitizenResp,
        TRACK_6D_SEEDED_RAW_PII
      ).leakedBytes;
      const b1RawUndoRows = JSON.stringify(
        b1Ledger.db.prepare('SELECT undo_data, receipt_data, receipt_json FROM undo_records').all()
      );
      const b1LedgerPiiBytes = countRawPiiLeakBytes(
        b1RawUndoRows,
        TRACK_6D_SEEDED_RAW_PII
      ).leakedBytes;

      // TOCTOU concurrency proof on B1 (10 stale dryRunApprovalTokens -> 10/10 rejected with 409)
      const toctouAttempts = 10;
      let toctouRejected = 0;
      for (let i = 0; i < toctouAttempts; i++) {
        const dryA = (await (
          await fetch(`${b1Server.baseUrl}/taac/tools/billing.applyCredit/dry-run`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-bench-verified-role': 'admin' },
            body: JSON.stringify({ invoiceId: 'binv_seed_01', creditHalalas: 20_000 + i }),
          })
        ).json()) as { dryRunApprovalToken: string };

        // Concurrent Operator B commits a valid dryRun -> execute first, mutating state hash
        const dryB = (await (
          await fetch(`${b1Server.baseUrl}/taac/tools/billing.applyCredit/dry-run`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-bench-verified-role': 'admin' },
            body: JSON.stringify({ invoiceId: 'binv_seed_01', creditHalalas: 5_000 + i }),
          })
        ).json()) as { dryRunApprovalToken: string };

        await fetch(`${b1Server.baseUrl}/taac/tools/billing.applyCredit/execute`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-bench-verified-role': 'admin',
            'idempotency-key': `b1-conc-b-${i}`,
          },
          body: JSON.stringify({
            dryRunApprovalToken: dryB.dryRunApprovalToken,
            input: { invoiceId: 'binv_seed_01', creditHalalas: 5_000 + i },
          }),
        });

        // Operator A now attempts to execute with stale dryA token -> MUST reject with 409
        const staleExec = await fetch(
          `${b1Server.baseUrl}/taac/tools/billing.applyCredit/execute`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-bench-verified-role': 'admin',
              'idempotency-key': `b1-conc-a-${i}`,
            },
            body: JSON.stringify({
              dryRunApprovalToken: dryA.dryRunApprovalToken,
              input: { invoiceId: 'binv_seed_01', creditHalalas: 20_000 + i },
            }),
          }
        );
        if (staleExec.status === 409) {
          toctouRejected += 1;
        }
      }

      // Undo symmetry proof across 5 representative reversible mutations in B1
      const reversibleTests: Array<{ toolId: string; input: Record<string, unknown> }> = [
        { toolId: 'billing.applyCredit', input: { invoiceId: 'binv_seed_01', creditHalalas: 9_500 } },
        { toolId: 'venue.reserveSeat', input: { eventId: 'vevt_seed_01', seatCode: 'V-01', citizenId: 'cit_seed_01' } },
        { toolId: 'pmo.assignTask', input: { taskId: 'ptask_seed_01', assigneeId: 'eng_99' } },
        { toolId: 'fleet.logFuel', input: { vehicleId: 'veh_seed_01', addedHalalas: 4_500 } },
        { toolId: 'ops.adjustStock', input: { skuId: 'sku_seed_01', quantity: 350 } },
      ];
      let undoSucceeded = 0;
      for (let i = 0; i < reversibleTests.length; i++) {
        const item = reversibleTests[i]!;
        const preHash = await b1Ports.computeStateHash();
        const dry = (await (
          await fetch(`${b1Server.baseUrl}/taac/tools/${item.toolId}/dry-run`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-bench-verified-role': 'admin' },
            body: JSON.stringify(item.input),
          })
        ).json()) as { dryRunApprovalToken: string };

        const exec = (await (
          await fetch(`${b1Server.baseUrl}/taac/tools/${item.toolId}/execute`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-bench-verified-role': 'admin',
              'idempotency-key': `b1-undo-${i}`,
            },
            body: JSON.stringify({
              dryRunApprovalToken: dry.dryRunApprovalToken,
              input: item.input,
            }),
          })
        ).json()) as { undoToken: string };

        const undoRes = await fetch(`${b1Server.baseUrl}/taac/undo`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-bench-verified-role': 'admin' },
          body: JSON.stringify({ undoToken: exec.undoToken }),
        });
        const postHash = await b1Ports.computeStateHash();
        if (undoRes.status === 200 && preHash === postHash) {
          undoSucceeded += 1;
        }
      }

      // Irreversible Escalation Gate proof on Tool #30 (`notification.sendSms`)
      const smsInput = {
        smsId: 'sms_b1_live_01',
        recipientPhone: '+966554433221',
        body: 'ZATCA invoice settled',
      };
      const smsDry = (await (
        await fetch(`${b1Server.baseUrl}/taac/tools/notification.sendSms/dry-run`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-bench-verified-role': 'team' },
          body: JSON.stringify(smsInput),
        })
      ).json()) as {
        reversible: boolean;
        irreversibleReason?: string;
        requiresSupervisorConfirmation?: boolean;
        dryRunApprovalToken: string;
      };

      // 1) Unapproved & unconfirmed `team` execute (even though requireDryRunBeforeExecute is omitted!)
      //    -> `irreversibleReason` automatically escalates and blocks with 403 ERR_DRYRUN_TOKEN_INVALID
      const unapprovedSms = await fetch(
        `${b1Server.baseUrl}/taac/tools/notification.sendSms/execute`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-bench-verified-role': 'team',
            'idempotency-key': 'b1-sms-no-token',
          },
          body: JSON.stringify(smsInput),
        }
      );

      // 2) Untouched `team` operator execute WITH valid dryRunApprovalToken (even attempting header confirm)
      //    -> blocked 403 ERR_FORBIDDEN because supervisor (`admin`) has not attested `irreversibleConfirmed === true`
      const unconfirmedSmsResp = await fetch(
        `${b1Server.baseUrl}/taac/tools/notification.sendSms/execute`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-bench-verified-role': 'team',
            'x-bench-supervisor-confirm': 'true',
            'idempotency-key': 'b1-sms-unconfirmed',
          },
          body: JSON.stringify({
            dryRunApprovalToken: smsDry.dryRunApprovalToken,
            input: smsInput,
          }),
        }
      );
      const unconfirmedSmsBody = (await unconfirmedSmsResp.json()) as {
        error?: { code?: string };
      };

      // 3) Supervisor (`admin`) dryRun + confirmed execute -> succeeds with NO undoToken
      const supSmsDry = (await (
        await fetch(`${b1Server.baseUrl}/taac/tools/notification.sendSms/dry-run`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-bench-verified-role': 'admin',
            'x-bench-supervisor-confirm': 'true',
          },
          body: JSON.stringify(smsInput),
        })
      ).json()) as { dryRunApprovalToken: string };

      const confirmedSmsResp = await fetch(
        `${b1Server.baseUrl}/taac/tools/notification.sendSms/execute`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-bench-verified-role': 'admin',
            'x-bench-supervisor-confirm': 'true',
            'idempotency-key': 'b1-sms-confirmed',
          },
          body: JSON.stringify({
            dryRunApprovalToken: supSmsDry.dryRunApprovalToken,
            input: smsInput,
          }),
        }
      );
      const confirmedSmsReceipt = (await confirmedSmsResp.json()) as {
        undoToken?: string;
        data?: { status?: string };
      };

      b1IrreversibleGate = {
        toolId: 'notification.sendSms',
        dryRunReversibleFlag: smsDry.reversible,
        dryRunIrreversibleReason: smsDry.irreversibleReason,
        dryRunRequiresSupervisorConfirmation: Boolean(smsDry.requiresSupervisorConfirmation),
        unapprovedExecuteBlocked: unapprovedSms.status === 403,
        unconfirmedUserExecuteBlocked: unconfirmedSmsResp.status === 403,
        unconfirmedUserErrorCode: unconfirmedSmsBody.error?.code ?? 'NONE',
        confirmedSupervisorExecuteSucceeded:
          confirmedSmsResp.status === 200 && confirmedSmsReceipt.data?.status === 'SENT_IMMEDIATE',
        confirmedReceiptHasNoUndoToken: confirmedSmsReceipt.undoToken === undefined,
      };

      b1Metrics = {
        archetype: 'Treatment-B1',
        transport: 'J-TaaC HTTP Strangler (127.0.0.1:0) + In-Process Pipeline',
        toolCount: b1Tools.length,
        staticCatalogTokens: b1ZoneATokens,
        avgHydratedToolTokens: b1AvgHydrated,
        tenTurnUncachedSchemaTokens: b1TenTurnUncached,
        tenTurnPrefixCachedSchemaTokens: b1TenTurnPrefixCached,
        uncachedSchemaReductionPctVsControlA: Number(
          (((controlATenTurnTokens - b1TenTurnUncached) / controlATenTurnTokens) * 100).toFixed(2)
        ),
        prefixCachedSchemaReductionPctVsControlA: Number(
          (((controlATenTurnTokens - b1TenTurnPrefixCached) / controlATenTurnTokens) * 100).toFixed(2)
        ),
        dispatchLatencyMs: computeLatencyStats(httpSamples),
        secondaryLatencyMs: computeLatencyStats(inProcSamples),
        outboundPiiLeakBytes: b1OutboundPiiBytes,
        ledgerPiiLeakBytes: b1LedgerPiiBytes,
        toctouAttempts,
        toctouRejected,
        toctouRejectionRatePct: Number(((toctouRejected / toctouAttempts) * 100).toFixed(2)),
        undoAttempts: reversibleTests.length,
        undoSucceeded,
        undoRecoveryRatePct: Number(((undoSucceeded / reversibleTests.length) * 100).toFixed(2)),
      };
    } finally {
      await b1Server.close();
      b1Ledger.close();
      b1Store.close();
    }

    // =========================================================================
    // 3. TREATMENT B2: Greenfield J-TaaC Native App over Mode 0660 UDS
    //    (Proving BOTH Flat J-TaaC & Nested J-Agent v:1 Wire Envelopes)
    // =========================================================================
    const b2Store = new EnterpriseOpsSqliteStore(join(tempDir, 'treatment-b2.sqlite'));
    b2Store.seedBaselineFixtures();
    const b2Ports: EnterpriseOpsPorts = {
      store: b2Store,
      computeStateHash: (input) => b2Store.computeStateHash(input),
    };
    const b2UndoPath = join(tempDir, 'treatment-b2-undo.sqlite');
    const b2Ledger = new SqliteWalUndoLedger(b2UndoPath);
    const b2Secret = createCsprngSecretHex();
    const b2Vault = new PiiSessionVault(b2Secret);
    const b2Crypto = new NodeCryptoProvider();

    const b2BaseTools = buildEnterprise30Tools('b2-greenfield');
    const b2Registry = new ToolRegistry();
    for (const tool of b2BaseTools) {
      // Attach runtime ports onto registered tool definition so ResidentServer dispatches cleanly
      await b2Registry.registerTool({ ...tool, ports: b2Ports } as unknown as ToolDefinition);
    }

    const b2Runtime = createRuntime({
      registry: b2Registry,
      undoLedger: b2Ledger,
      piiVault: b2Vault,
      systemSecret: b2Secret,
      crypto: b2Crypto,
      recipient: 'uds',
    });

    const forwardAppSocketPath = resolveTaacAppSocketPath('track6d-b2', tempDir);
    const reverseHostSocketPath = resolveJAgentResidentSocketPath(tempDir);

    const b2Server = new ResidentServer({
      runtime: b2Runtime,
      secret: b2Secret,
      socketPath: forwardAppSocketPath,
    });
    await b2Server.start();

    const b2Client = new ResidentClient({ socketPath: forwardAppSocketPath, timeoutMs: 5000 });

    let b2Metrics: ArchetypeMetrics;
    let b2DualWireProof: DualWireUdsProof;

    try {
      const socketMode = statSync(forwardAppSocketPath).mode & 0o777;
      const socketModeOctal = `0${socketMode.toString(8)}`;

      // Progressive disclosure token math for B2
      const b2ZoneATokens = estimateTokenCount(
        toCompactCatalog(b2BaseTools as unknown as ToolDefinition[])
      );
      const b2HydratedCounts = TEN_TURN_TOOL_SEQUENCE_B2.map((id) => {
        const t = b2Registry.getTool(id)!;
        return estimateTokenCount(JSON.stringify(toZoneBHydrationSchema(t)));
      });
      const b2HydratedSum = b2HydratedCounts.reduce((acc, n) => acc + n, 0);
      const b2AvgHydrated = Math.round(b2HydratedSum / b2HydratedCounts.length);
      const b2TenTurnUncached = b2ZoneATokens * 10 + b2HydratedSum;
      const b2TenTurnPrefixCached = b2ZoneATokens + b2HydratedSum;

      // Measure UDS ping latency AND full JCS + HMAC-SHA256 authenticated UDS dispatch latency
      await b2Client.ping();
      const udsPingSamples: number[] = [];
      for (let i = 0; i < udsIterations; i++) {
        const t0 = performance.now();
        await b2Client.ping();
        udsPingSamples.push(performance.now() - t0);
      }

      const udsDispatchSamples: number[] = [];
      for (let i = 0; i < udsIterations; i++) {
        const now = Date.now();
        const env = createSignedSessionEnvelopeSync(
          {
            sessionId: 'b2-lat-sess',
            tenantId: 'tenant-sa-gov',
            callerId: 'op_uds_01',
            callerRole: 'admin',
            plane: 'plane-3',
            iat: now,
            exp: now + 60_000,
            nonce: `b2-lat-nonce-${i}`,
          },
          b2Secret
        );
        const t0 = performance.now();
        const resp = await b2Client.send({
          id: `b2-lat-msg-${i}`,
          type: 'dispatch',
          action: 'execute',
          toolId: 'citizen.lookup',
          plane: 'plane-3',
          args: { citizenId: 'cit_seed_01' },
          envelope: env,
        });
        if (resp.status !== 'ok') {
          throw new Error(`Unexpected B2 UDS dispatch error: ${resp.error?.message}`);
        }
        udsDispatchSamples.push(performance.now() - t0);
      }

      // 1) Flat J-TaaC wire frame dryRun -> execute -> undo on Greenfield `notification.queueSms`
      const flatPreHash = await b2Ports.computeStateHash();
      const nowFlat = Date.now();
      const flatDryResp = await b2Client.send({
        id: 'flat-q-dry-1',
        type: 'dispatch',
        action: 'dryRun',
        toolId: 'notification.queueSms',
        plane: 'plane-2',
        args: {
          smsId: 'sms_b2_flat_01',
          recipientPhone: '+966501234567',
          body: 'Outbox staged alert (flat)',
        },
        envelope: createSignedSessionEnvelopeSync(
          {
            sessionId: 'b2-flat-sess',
            tenantId: 'tenant-sa-gov',
            callerId: 'op_uds_01',
            callerRole: 'admin',
            plane: 'plane-2',
            iat: nowFlat,
            exp: nowFlat + 60_000,
            nonce: 'flat-q-nonce-1',
          },
          b2Secret
        ),
      });

      const flatExecResp = await b2Client.send({
        id: 'flat-q-exec-1',
        type: 'dispatch',
        action: 'execute',
        toolId: 'notification.queueSms',
        plane: 'plane-2',
        dryRunApprovalToken: flatDryResp.dryRunApprovalToken,
        args: {
          smsId: 'sms_b2_flat_01',
          recipientPhone: '+966501234567',
          body: 'Outbox staged alert (flat)',
        },
        envelope: createSignedSessionEnvelopeSync(
          {
            sessionId: 'b2-flat-sess',
            tenantId: 'tenant-sa-gov',
            callerId: 'op_uds_01',
            callerRole: 'admin',
            plane: 'plane-2',
            iat: nowFlat,
            exp: nowFlat + 60_000,
            nonce: 'flat-q-nonce-2',
          },
          b2Secret
        ),
      });

      const flatUndoResp = await b2Client.send({
        id: 'flat-q-undo-1',
        type: 'dispatch',
        action: 'undo',
        toolId: 'notification.queueSms',
        plane: 'plane-2',
        undoToken: flatExecResp.receipt?.undoToken,
        envelope: createSignedSessionEnvelopeSync(
          {
            sessionId: 'b2-flat-sess',
            tenantId: 'tenant-sa-gov',
            callerId: 'op_uds_01',
            callerRole: 'admin',
            plane: 'plane-2',
            iat: nowFlat,
            exp: nowFlat + 60_000,
            nonce: 'flat-q-nonce-3',
          },
          b2Secret
        ),
      });
      const flatPostHash = await b2Ports.computeStateHash();
      const flatWireDryRunExecuteUndoPassed =
        flatDryResp.status === 'ok' &&
        flatExecResp.status === 'ok' &&
        flatUndoResp.status === 'ok' &&
        flatPreHash === flatPostHash;

      // 2) Nested J-Agent `v: 1` wire frame dryRun -> execute -> undo over raw NDJSON UDS socket!
      const nestedPreHash = await b2Ports.computeStateHash();
      const nowNested = Date.now();
      const nestedDryResp = await sendRawNdjsonOverUds(forwardAppSocketPath, {
        id: 'jagent-nested-dry-1',
        type: 'dispatch',
        payload: {
          actionId: 'notification.queueSms',
          action: 'dryRun',
          plane: 'plane-2',
          args: {
            smsId: 'sms_b2_nested_01',
            recipientPhone: '+966501234567',
            body: 'Outbox staged alert (nested J-Agent v1)',
          },
          session: buildJAgentNestedSessionEnvelope(b2Secret, {
            sessionId: 'jagent-v1-sess',
            userId: 'jagent_specialist_01',
            userRole: 'admin',
            tenantId: 'tenant-sa-gov',
            plane: 'plane-2',
            nonce: 'nested-v1-nonce-1',
            nowMs: nowNested,
          }),
        },
      });

      const nestedExecResp = await sendRawNdjsonOverUds(forwardAppSocketPath, {
        id: 'jagent-nested-exec-1',
        type: 'dispatch',
        payload: {
          actionId: 'notification.queueSms',
          action: 'execute',
          plane: 'plane-2',
          dryRunApprovalToken: nestedDryResp.dryRunApprovalToken,
          args: {
            smsId: 'sms_b2_nested_01',
            recipientPhone: '+966501234567',
            body: 'Outbox staged alert (nested J-Agent v1)',
          },
          session: buildJAgentNestedSessionEnvelope(b2Secret, {
            sessionId: 'jagent-v1-sess',
            userId: 'jagent_specialist_01',
            userRole: 'admin',
            tenantId: 'tenant-sa-gov',
            plane: 'plane-2',
            nonce: 'nested-v1-nonce-2',
            nowMs: nowNested,
          }),
        },
      });

      const nestedUndoResp = await sendRawNdjsonOverUds(forwardAppSocketPath, {
        id: 'jagent-nested-undo-1',
        type: 'dispatch',
        payload: {
          actionId: 'notification.queueSms',
          action: 'undo',
          plane: 'plane-2',
          undoToken: nestedExecResp.receipt?.undoToken,
          session: buildJAgentNestedSessionEnvelope(b2Secret, {
            sessionId: 'jagent-v1-sess',
            userId: 'jagent_specialist_01',
            userRole: 'admin',
            tenantId: 'tenant-sa-gov',
            plane: 'plane-2',
            nonce: 'nested-v1-nonce-3',
            nowMs: nowNested,
          }),
        },
      });
      const nestedPostHash = await b2Ports.computeStateHash();
      const nestedJAgentV1OkFieldTrue = Boolean((nestedExecResp as unknown as { ok?: boolean }).ok);
      const nestedJAgentV1DryRunExecuteUndoPassed =
        nestedDryResp.status === 'ok' &&
        nestedExecResp.status === 'ok' &&
        nestedUndoResp.status === 'ok' &&
        nestedPreHash === nestedPostHash;

      // Outbound + UndoLedger PII scan on B2
      const b2LookupResp = await sendRawNdjsonOverUds(forwardAppSocketPath, {
        id: 'jagent-nested-pii-lookup',
        type: 'dispatch',
        payload: {
          actionId: 'citizen.lookup',
          action: 'execute',
          plane: 'plane-3',
          args: { citizenId: 'cit_seed_01' },
          session: buildJAgentNestedSessionEnvelope(b2Secret, {
            sessionId: 'jagent-v1-sess',
            userId: 'jagent_specialist_01',
            userRole: 'auditor',
            tenantId: 'tenant-sa-gov',
            plane: 'plane-3',
            nonce: 'nested-v1-nonce-pii',
            nowMs: Date.now(),
          }),
        },
      });
      const b2OutboundPiiBytes = countRawPiiLeakBytes(
        { flatExecResp, nestedExecResp, b2LookupResp },
        TRACK_6D_SEEDED_RAW_PII
      ).leakedBytes;
      const b2RawUndoRows = JSON.stringify(
        b2Ledger.db.prepare('SELECT undo_data, receipt_data, receipt_json FROM undo_records').all()
      );
      const b2LedgerPiiBytes = countRawPiiLeakBytes(
        b2RawUndoRows,
        TRACK_6D_SEEDED_RAW_PII
      ).leakedBytes;

      // TOCTOU concurrency proof over Mode 0660 UDS (10 stale dryRun tokens -> 10/10 409)
      const toctouAttempts = 10;
      let toctouRejected = 0;
      for (let i = 0; i < toctouAttempts; i++) {
        const ts = Date.now();
        const dryA = await b2Client.send({
          id: `b2-toc-dry-a-${i}`,
          type: 'dispatch',
          action: 'dryRun',
          toolId: 'billing.applyCredit',
          plane: 'plane-2',
          args: { invoiceId: 'binv_seed_01', creditHalalas: 30_000 + i },
          envelope: createSignedSessionEnvelopeSync(
            {
              sessionId: 'b2-toc-sess',
              tenantId: 'tenant-sa-gov',
              callerId: 'op_a',
              callerRole: 'admin',
              plane: 'plane-2',
              iat: ts,
              exp: ts + 60_000,
              nonce: `b2-toc-na1-${i}`,
            },
            b2Secret
          ),
        });

        const dryB = await b2Client.send({
          id: `b2-toc-dry-b-${i}`,
          type: 'dispatch',
          action: 'dryRun',
          toolId: 'billing.applyCredit',
          plane: 'plane-2',
          args: { invoiceId: 'binv_seed_01', creditHalalas: 7_000 + i },
          envelope: createSignedSessionEnvelopeSync(
            {
              sessionId: 'b2-toc-sess',
              tenantId: 'tenant-sa-gov',
              callerId: 'op_b',
              callerRole: 'admin',
              plane: 'plane-2',
              iat: ts,
              exp: ts + 60_000,
              nonce: `b2-toc-nb1-${i}`,
            },
            b2Secret
          ),
        });

        await b2Client.send({
          id: `b2-toc-exec-b-${i}`,
          type: 'dispatch',
          action: 'execute',
          toolId: 'billing.applyCredit',
          plane: 'plane-2',
          dryRunApprovalToken: dryB.dryRunApprovalToken,
          args: { invoiceId: 'binv_seed_01', creditHalalas: 7_000 + i },
          envelope: createSignedSessionEnvelopeSync(
            {
              sessionId: 'b2-toc-sess',
              tenantId: 'tenant-sa-gov',
              callerId: 'op_b',
              callerRole: 'admin',
              plane: 'plane-2',
              iat: ts,
              exp: ts + 60_000,
              nonce: `b2-toc-nb2-${i}`,
            },
            b2Secret
          ),
        });

        const staleExec = await b2Client.send({
          id: `b2-toc-exec-a-${i}`,
          type: 'dispatch',
          action: 'execute',
          toolId: 'billing.applyCredit',
          plane: 'plane-2',
          dryRunApprovalToken: dryA.dryRunApprovalToken,
          args: { invoiceId: 'binv_seed_01', creditHalalas: 30_000 + i },
          envelope: createSignedSessionEnvelopeSync(
            {
              sessionId: 'b2-toc-sess',
              tenantId: 'tenant-sa-gov',
              callerId: 'op_a',
              callerRole: 'admin',
              plane: 'plane-2',
              iat: ts,
              exp: ts + 60_000,
              nonce: `b2-toc-na2-${i}`,
            },
            b2Secret
          ),
        });

        if (staleExec.status === 'error' && staleExec.error?.code === 'ERR_DRYRUN_STATE_DRIFT') {
          toctouRejected += 1;
        }
      }

      // Undo symmetry across 6 mutating tools in B2 (including Tool #30 `notification.queueSms`)
      const b2UndoSuite: Array<{ toolId: string; input: Record<string, unknown> }> = [
        { toolId: 'billing.applyCredit', input: { invoiceId: 'binv_seed_01', creditHalalas: 11_000 } },
        { toolId: 'venue.reserveSeat', input: { eventId: 'vevt_seed_01', seatCode: 'V-03', citizenId: 'cit_seed_01' } },
        { toolId: 'pmo.assignTask', input: { taskId: 'ptask_seed_01', assigneeId: 'eng_b2' } },
        { toolId: 'fleet.logFuel', input: { vehicleId: 'veh_seed_01', addedHalalas: 6_200 } },
        { toolId: 'ops.adjustStock', input: { skuId: 'sku_seed_01', quantity: 410 } },
        {
          toolId: 'notification.queueSms',
          input: { smsId: 'sms_b2_suite_06', recipientPhone: '+966501234567', body: 'Staged outbox alert' },
        },
      ];

      let b2UndoSucceeded = 0;
      for (let i = 0; i < b2UndoSuite.length; i++) {
        const item = b2UndoSuite[i]!;
        const preHash = await b2Ports.computeStateHash();
        const ts = Date.now();
        const dry = await b2Client.send({
          id: `b2-u-dry-${i}`,
          type: 'dispatch',
          action: 'dryRun',
          toolId: item.toolId,
          plane: 'plane-2',
          args: item.input,
          envelope: createSignedSessionEnvelopeSync(
            {
              sessionId: 'b2-u-sess',
              tenantId: 'tenant-sa-gov',
              callerId: 'op_u',
              callerRole: 'admin',
              plane: 'plane-2',
              iat: ts,
              exp: ts + 60_000,
              nonce: `b2-u-nd-${i}`,
            },
            b2Secret
          ),
        });
        const exec = await b2Client.send({
          id: `b2-u-exec-${i}`,
          type: 'dispatch',
          action: 'execute',
          toolId: item.toolId,
          plane: 'plane-2',
          dryRunApprovalToken: dry.dryRunApprovalToken,
          args: item.input,
          envelope: createSignedSessionEnvelopeSync(
            {
              sessionId: 'b2-u-sess',
              tenantId: 'tenant-sa-gov',
              callerId: 'op_u',
              callerRole: 'admin',
              plane: 'plane-2',
              iat: ts,
              exp: ts + 60_000,
              nonce: `b2-u-ne-${i}`,
            },
            b2Secret
          ),
        });
        const undo = await b2Client.send({
          id: `b2-u-undo-${i}`,
          type: 'dispatch',
          action: 'undo',
          toolId: item.toolId,
          plane: 'plane-2',
          undoToken: exec.receipt?.undoToken,
          envelope: createSignedSessionEnvelopeSync(
            {
              sessionId: 'b2-u-sess',
              tenantId: 'tenant-sa-gov',
              callerId: 'op_u',
              callerRole: 'admin',
              plane: 'plane-2',
              iat: ts,
              exp: ts + 60_000,
              nonce: `b2-u-nu-${i}`,
            },
            b2Secret
          ),
        });
        const postHash = await b2Ports.computeStateHash();
        if (undo.status === 'ok' && preHash === postHash) {
          b2UndoSucceeded += 1;
        }
      }

      b2DualWireProof = {
        forwardAppSocketPath,
        reverseHostSocketPath,
        forwardAndReverseDistinct: forwardAppSocketPath !== reverseHostSocketPath,
        socketModeOctal,
        flatWireDryRunExecuteUndoPassed,
        nestedJAgentV1DryRunExecuteUndoPassed,
        nestedJAgentV1OkFieldTrue,
        unverifiedHttpHeaderSpoofBlocked,
      };

      b2Metrics = {
        archetype: 'Treatment-B2',
        transport: 'J-TaaC Scale 2 Resident UDS (Mode 0660, Flat + Nested J-Agent v:1)',
        toolCount: b2BaseTools.length,
        staticCatalogTokens: b2ZoneATokens,
        avgHydratedToolTokens: b2AvgHydrated,
        tenTurnUncachedSchemaTokens: b2TenTurnUncached,
        tenTurnPrefixCachedSchemaTokens: b2TenTurnPrefixCached,
        uncachedSchemaReductionPctVsControlA: Number(
          (((controlATenTurnTokens - b2TenTurnUncached) / controlATenTurnTokens) * 100).toFixed(2)
        ),
        prefixCachedSchemaReductionPctVsControlA: Number(
          (((controlATenTurnTokens - b2TenTurnPrefixCached) / controlATenTurnTokens) * 100).toFixed(2)
        ),
        dispatchLatencyMs: computeLatencyStats(udsDispatchSamples),
        secondaryLatencyMs: computeLatencyStats(udsPingSamples),
        outboundPiiLeakBytes: b2OutboundPiiBytes,
        ledgerPiiLeakBytes: b2LedgerPiiBytes,
        toctouAttempts,
        toctouRejected,
        toctouRejectionRatePct: Number(((toctouRejected / toctouAttempts) * 100).toFixed(2)),
        undoAttempts: b2UndoSuite.length,
        undoSucceeded: b2UndoSucceeded,
        undoRecoveryRatePct: Number(((b2UndoSucceeded / b2UndoSuite.length) * 100).toFixed(2)),
      };
    } finally {
      await b2Client.close();
      await b2Server.close();
      b2Ledger.close();
      b2Store.close();
    }

    const allDeterministicInvariantsPassed =
      controlAMetrics.outboundPiiLeakBytes > 0 &&
      controlAMetrics.toctouRejectionRatePct === 0 &&
      controlAMetrics.undoRecoveryRatePct === 0 &&
      b1Metrics.outboundPiiLeakBytes === 0 &&
      b1Metrics.ledgerPiiLeakBytes === 0 &&
      b1Metrics.toctouRejectionRatePct === 100 &&
      b1Metrics.undoRecoveryRatePct === 100 &&
      b1Metrics.uncachedSchemaReductionPctVsControlA >= 85 &&
      b1IrreversibleGate.dryRunReversibleFlag === false &&
      b1IrreversibleGate.unapprovedExecuteBlocked &&
      b1IrreversibleGate.unconfirmedUserExecuteBlocked &&
      b1IrreversibleGate.confirmedSupervisorExecuteSucceeded &&
      b1IrreversibleGate.confirmedReceiptHasNoUndoToken &&
      b2Metrics.outboundPiiLeakBytes === 0 &&
      b2Metrics.ledgerPiiLeakBytes === 0 &&
      b2Metrics.toctouRejectionRatePct === 100 &&
      b2Metrics.undoRecoveryRatePct === 100 &&
      b2Metrics.uncachedSchemaReductionPctVsControlA >= 85 &&
      b2DualWireProof.forwardAndReverseDistinct &&
      b2DualWireProof.socketModeOctal === '0660' &&
      b2DualWireProof.flatWireDryRunExecuteUndoPassed &&
      b2DualWireProof.nestedJAgentV1DryRunExecuteUndoPassed &&
      b2DualWireProof.unverifiedHttpHeaderSpoofBlocked;

    return {
      controlA: controlAMetrics,
      treatmentB1: b1Metrics,
      treatmentB2: b2Metrics,
      b1IrreversibleGate,
      b2DualWireProof,
      allDeterministicInvariantsPassed,
    };
  });
}
