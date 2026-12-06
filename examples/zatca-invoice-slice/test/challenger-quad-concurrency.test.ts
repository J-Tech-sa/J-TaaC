/**
 * Empirical Challenger Suite: Quad-Surface Concurrency, Race Conditions & Referential Integrity
 *
 * Adversarially challenges:
 * 1. High concurrency across HTTP REST, MCP, and J-Agent UDS simultaneously
 * 2. Race conditions: duplicate registration with identical nationalId across REST and UDS
 * 3. Race conditions: atomic double-undo defense (CAS markUndone) across REST and UDS
 * 4. Referential integrity: attempting customer undo while active invoice references it (FK constraint)
 * 5. State machine integrity: attempting discount undo on an already VOIDED invoice (resurrection bug)
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto, { webcrypto } from 'node:crypto';

if (!globalThis.crypto) {
  // @ts-expect-error Node polyfill
  globalThis.crypto = webcrypto;
}

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  createResidentClient,
  ResidentClient,
} from '@j-tech-sa/taac-j-agent';
import { TaacError, type Role } from '@j-tech-sa/taac';
import {
  startZatcaUnifiedServer,
  SqliteSliceRepository,
  type ZatcaUnifiedServerInstance,
} from '../src/index.ts';

function getText(res: unknown): string {
  const content = ((res as any)?.content ?? []) as Array<{ type: string; text: string }>;
  return content[0]?.text ?? '';
}

function issueBearer(role: Role, tenantId: string, secret: string): string {
  const payloadB64 = Buffer.from(
    JSON.stringify({ role, tenantId, callerId: `stress-${role}` }),
    'utf8'
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payloadB64, 'utf8').digest('hex');
  return `Bearer ${payloadB64}.${sig}`;
}

function verifyBearer(
  header: string | undefined,
  secret: string
): { callerRole: Role; tenantId: string; callerId: string } | undefined {
  if (!header?.startsWith('Bearer ')) return undefined;
  const raw = header.slice(7).trim();
  const idx = raw.indexOf('.');
  if (idx <= 0) throw TaacError.rbacDenied('Malformed Bearer token');
  const payloadB64 = raw.slice(0, idx);
  const sig = raw.slice(idx + 1);
  const expected = crypto.createHmac('sha256', secret).update(payloadB64, 'utf8').digest('hex');
  const a = Buffer.from(sig, 'hex');
  const b = Buffer.from(expected, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw TaacError.rbacDenied('Invalid Bearer token signature');
  }
  const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
    role: Role;
    tenantId: string;
    callerId: string;
  };
  return { callerRole: parsed.role, tenantId: parsed.tenantId, callerId: parsed.callerId };
}

describe('Challenger: Quad-Surface Concurrency & Invariant Stress', () => {
  let tmpDir: string;
  let dbPath: string;
  let udsSocketPath: string;
  let unified: ZatcaUnifiedServerInstance;
  let mcpClient: Client;
  let jAgentClient: ResidentClient;
  let repo: SqliteSliceRepository;
  const TENANT_ID = 'tenant-sa-01';
  const authSecret = crypto.randomBytes(32).toString('hex');
  const systemSecret = crypto.randomBytes(32).toString('hex');
  const jAgentSecret = crypto.randomBytes(32).toString('hex');
  const teamAuth = issueBearer('team', TENANT_ID, authSecret);
  const userAuth = issueBearer('user', TENANT_ID, authSecret);

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'j-taac-challenger-quad-'));
    dbPath = path.join(tmpDir, 'zatca-stress.sqlite');
    udsSocketPath = path.join(tmpDir, 'resident-stress.sock');

    unified = await startZatcaUnifiedServer({
      port: 0,
      host: '127.0.0.1',
      dbPath,
      defaultTenantId: TENANT_ID,
      defaultCallerRole: 'team',
      systemSecret,
      jAgentSocketPath: udsSocketPath,
      jAgentSecret,
      enableJAgent: true,
      surfaces: ['ui', 'http', 'mcp', 'j-agent'],
      httpContextFactory: (c) => verifyBearer(c.req.header('authorization'), authSecret) ?? {},
    });

    repo = unified.ports as SqliteSliceRepository;

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await unified.mcp.connect(serverTransport);
    mcpClient = new Client(
      { name: 'challenger-mcp', version: '1.0.0' },
      { capabilities: {} }
    );
    await mcpClient.connect(clientTransport);

    jAgentClient = await createResidentClient({
      socketPath: udsSocketPath,
      secret: jAgentSecret,
    });
  });

  after(async () => {
    if (mcpClient) await mcpClient.close();
    if (jAgentClient) await jAgentClient.close();
    if (unified) await unified.close();
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  // Helper to register customer via REST with proper 2-phase dry-run
  async function registerCustomerRest(payload: {
    name: string;
    nationalId: string;
    iban: string;
    phone: string;
    email: string;
  }) {
    const dryRes = await fetch(`${unified.apiUrl}/tools/customer.register/dry-run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: teamAuth },
      body: JSON.stringify(payload),
    });
    const dryBody = (await dryRes.json()) as any;
    if (dryRes.status !== 200 || !dryBody.canExecute) {
      return { status: dryRes.status, body: dryBody };
    }

    const execRes = await fetch(`${unified.apiUrl}/tools/customer.register/execute`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: teamAuth },
      body: JSON.stringify({
        ...payload,
        dryRunApprovalToken: dryBody.dryRunApprovalToken,
      }),
    });
    const execBody = (await execRes.json()) as any;
    return { status: execRes.status, body: execBody };
  }

  // Helper to issue invoice via REST
  async function issueInvoiceRest(payload: {
    sellerName: string;
    vatNumber: string;
    customerId: string;
    subtotalHalalas: number;
  }) {
    const dryRes = await fetch(`${unified.apiUrl}/tools/invoice.issueZatca/dry-run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: teamAuth },
      body: JSON.stringify(payload),
    });
    const dryBody = (await dryRes.json()) as any;
    if (dryRes.status !== 200 || !dryBody.canExecute) {
      return { status: dryRes.status, body: dryBody };
    }

    const execRes = await fetch(`${unified.apiUrl}/tools/invoice.issueZatca/execute`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: teamAuth },
      body: JSON.stringify({
        ...payload,
        dryRunApprovalToken: dryBody.dryRunApprovalToken,
      }),
    });
    const execBody = (await execRes.json()) as any;
    return { status: execRes.status, body: execBody };
  }

  // Helper to apply discount via REST
  async function applyDiscountRest(payload: {
    invoiceId: string;
    discountHalalas: number;
    reason: string;
  }) {
    const dryRes = await fetch(`${unified.apiUrl}/tools/invoice.applyDiscount/dry-run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: teamAuth },
      body: JSON.stringify(payload),
    });
    const dryBody = (await dryRes.json()) as any;
    if (dryRes.status !== 200 || !dryBody.canExecute) {
      return { status: dryRes.status, body: dryBody };
    }

    const execRes = await fetch(`${unified.apiUrl}/tools/invoice.applyDiscount/execute`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: teamAuth },
      body: JSON.stringify({
        ...payload,
        dryRunApprovalToken: dryBody.dryRunApprovalToken,
      }),
    });
    const execBody = (await execRes.json()) as any;
    return { status: execRes.status, body: execBody };
  }

  describe('1. Quad-Surface Concurrency Flood', () => {
    it('handles 30 simultaneous requests mixed across REST, MCP, and UDS without deadlock or corruption', async () => {
      // First seed a customer
      const seedCustomer = {
        name: 'Concurrency Seed Corp',
        nationalId: '1088776655',
        iban: 'SA0380000000608010167519',
        phone: '0501234567',
        email: 'seed@corp.sa',
      };
      const reg = await registerCustomerRest(seedCustomer);
      assert.equal(reg.status, 200);

      // Launch 30 concurrent operations (10 REST, 10 MCP, 10 UDS)
      const tasks: Promise<any>[] = [];

      // 10 REST lookups
      for (let i = 0; i < 10; i++) {
        tasks.push(
          fetch(`${unified.apiUrl}/tools/customer.lookup/execute`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: userAuth },
            body: JSON.stringify({ nationalId: '1088776655' }),
          }).then(async (r) => {
            assert.equal(r.status, 200);
            const b = (await r.json()) as any;
            assert.equal(b.data.found, true);
          })
        );
      }

      // 10 MCP audit summary queries
      for (let i = 0; i < 10; i++) {
        tasks.push(
          mcpClient
            .callTool({
              name: 'ledger.exportAuditSummary',
              arguments: { format: 'summary' },
            })
            .then((r) => {
              const parsed = JSON.parse(getText(r));
              assert.ok(parsed.data);
            })
        );
      }

      // 10 UDS customer lookups
      for (let i = 0; i < 10; i++) {
        const env = jAgentClient.createEnvelope({
          callerRole: 'user',
          plane: 'plane-3',
          tenantId: TENANT_ID,
        });
        tasks.push(
          jAgentClient
            .send({
              id: `uds-concurrent-${i}`,
              type: 'dispatch',
              action: 'execute',
              toolId: 'customer.lookup',
              args: { nationalId: '1088776655' },
              plane: 'plane-3',
              envelope: env,
            })
            .then((r) => {
              assert.equal(r.status, 'ok');
              assert.equal((r.data as any).found, true);
            })
        );
      }

      await Promise.all(tasks);
    });
  });

  describe('2. Concurrent Mutating Race Condition: Idempotency & Unique Constraints', () => {
    it('simultaneous registration of identical nationalId across REST and UDS yields exactly 1 success and 1 conflict', async () => {
      const dupPayload = {
        name: 'Duplicate Contender',
        nationalId: '1099999999',
        iban: 'SA0380000000608010167519',
        phone: '0509999999',
        email: 'dup@contender.sa',
      };

      // Both perform dry-run first
      const [restDry, udsDry] = await Promise.all([
        fetch(`${unified.apiUrl}/tools/customer.register/dry-run`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: teamAuth },
          body: JSON.stringify(dupPayload),
        }).then(async (r) => (await r.json()) as any),

        (async () => {
          const env = jAgentClient.createEnvelope({
            callerRole: 'team',
            plane: 'plane-2',
            tenantId: TENANT_ID,
          });
          const res = await jAgentClient.send({
            id: 'uds-dup-dry',
            type: 'dispatch',
            action: 'dryRun',
            toolId: 'customer.register',
            args: dupPayload,
            plane: 'plane-2',
            envelope: env,
          });
          return res;
        })(),
      ]);

      const restToken = restDry.dryRunApprovalToken;
      const udsToken = udsDry.dryRunApprovalToken ?? (udsDry.data as any)?.dryRunApprovalToken;

      // Now fire simultaneous execute requests!
      const restAttempt = fetch(`${unified.apiUrl}/tools/customer.register/execute`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: teamAuth },
        body: JSON.stringify({ ...dupPayload, dryRunApprovalToken: restToken }),
      }).then(async (r) => ({
        surface: 'rest',
        status: r.status,
        body: await r.json(),
      }));

      const udsEnv = jAgentClient.createEnvelope({
        callerRole: 'team',
        plane: 'plane-2',
        tenantId: TENANT_ID,
      });
      const udsAttempt = jAgentClient
        .send({
          id: 'uds-dup-exec-race',
          type: 'dispatch',
          action: 'execute',
          toolId: 'customer.register',
          args: dupPayload,
          plane: 'plane-2',
          envelope: udsEnv,
          dryRunApprovalToken: udsToken,
        })
        .then((r) => ({
          surface: 'uds',
          status: r.status === 'ok' ? 200 : (r.error?.status ?? 500),
          body: r,
        }));

      const [res1, res2] = await Promise.all([restAttempt, udsAttempt]);

      const statuses = [res1.status, res2.status];
      // One must succeed (200) and one must fail (409 conflict)
      assert.ok(statuses.includes(200), `At least one registration must succeed: ${JSON.stringify(statuses)}`);
      assert.ok(statuses.includes(409), `The duplicate registration must fail with 409 conflict: ${JSON.stringify(statuses)}`);

      // Verify exactly ONE customer exists in SQLite
      const found = await repo.customerRepo.findByNationalId('1099999999');
      assert.ok(found);
    });
  });

  describe('3. Race Condition: Atomic Double-Undo Defense across Surfaces', () => {
    it('simultaneous undo requests with identical undoToken across REST and UDS results in strictly one success and one 409', async () => {
      // Register a customer to get an undoToken
      const reg = await registerCustomerRest({
        name: 'Double Undo Target',
        nationalId: '1077777777',
        iban: 'SA0380000000608010167519',
        phone: '0507777777',
        email: 'double@undo.sa',
      });
      assert.equal(reg.status, 200);
      const undoToken = reg.body.undoToken;
      assert.ok(undoToken);

      // Fire simultaneous undo requests across REST and UDS
      const restUndo = fetch(`${unified.apiUrl}/tools/customer.register/undo`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: teamAuth },
        body: JSON.stringify({ undoToken }),
      }).then(async (r) => ({
        surface: 'rest',
        status: r.status,
        body: await r.json(),
      }));

      const udsEnv = jAgentClient.createEnvelope({
        callerRole: 'team',
        plane: 'plane-2',
        tenantId: TENANT_ID,
      });
      const udsUndo = jAgentClient
        .send({
          id: 'uds-double-undo-race',
          type: 'dispatch',
          action: 'undo',
          undoToken,
          plane: 'plane-2',
          envelope: udsEnv,
        })
        .then((r) => ({
          surface: 'uds',
          status: r.status === 'ok' ? 200 : (r.error?.status ?? 500),
          body: r,
        }));

      const [u1, u2] = await Promise.all([restUndo, udsUndo]);

      const undoStatuses = [u1.status, u2.status];
      assert.ok(undoStatuses.includes(200), `One undo must succeed with 200: ${JSON.stringify(undoStatuses)}`);
      assert.ok(undoStatuses.includes(409), `The duplicate undo must be rejected with 409 ERR_ALREADY_UNDONE: ${JSON.stringify(undoStatuses)}`);

      // Verify customer was indeed deleted
      const checkCust = await repo.customerRepo.findByNationalId('1077777777');
      assert.equal(checkCust, null);
    });
  });

  describe('4. Referential Integrity: Foreign Key Violation During Compensating Undo', () => {
    it('customer undo is blocked by SQLite foreign key constraint when an issued invoice references it', async () => {
      // 1. Register customer
      const cust = await registerCustomerRest({
        name: 'Protected Parent LLC',
        nationalId: '1066666666',
        iban: 'SA0380000000608010167519',
        phone: '0506666666',
        email: 'protected@parent.sa',
      });
      assert.equal(cust.status, 200);
      const custId = cust.body.data.customerId;
      const custUndoToken = cust.body.undoToken;

      // 2. Issue invoice referencing this customer
      const inv = await issueInvoiceRest({
        sellerName: 'J-Tech Test LLC',
        vatNumber: '310987654300003',
        customerId: custId,
        subtotalHalalas: 100000,
      });
      assert.equal(inv.status, 200);
      const invId = inv.body.data.invoiceId;

      // 3. Attempt to undo customer registration while invoice exists
      const undoCustRes = await fetch(`${unified.apiUrl}/tools/customer.register/undo`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: teamAuth },
        body: JSON.stringify({ undoToken: custUndoToken }),
      });

      // Must fail because SQLite enforces FOREIGN KEY (customer_id REFERENCES customers(id))
      assert.equal(undoCustRes.status, 500);
      const errBody = (await undoCustRes.json()) as any;
      assert.equal(errBody.error?.code, 'ERR_COMPENSATION_FAILED');
      assert.ok(errBody.error?.message?.includes('FOREIGN KEY constraint failed'));

      // Verify customer STILL EXISTS in SQLite
      const customerStillThere = await repo.customerRepo.findById(custId);
      assert.ok(customerStillThere, 'Customer must NOT be deleted when FK fails');

      // Verify invoice STILL EXISTS in SQLite
      const invoiceStillThere = await repo.invoiceRepo.findById(invId);
      assert.ok(invoiceStillThere, 'Invoice must remain intact');
    });
  });

  describe('5. Voided Invoice Resurrection Bug Verification', () => {
    it('ADVERSARIAL ATTACK: Attempting to undo discount AFTER invoice is voided', async () => {
      // 1. Create customer
      const cust = await registerCustomerRest({
        name: 'Resurrection Attack LLC',
        nationalId: '1055555555',
        iban: 'SA0380000000608010167519',
        phone: '0505555555',
        email: 'attack@resurrection.sa',
      });
      assert.equal(cust.status, 200);

      // 2. Issue Invoice
      const inv = await issueInvoiceRest({
        sellerName: 'J-Tech Cloud LLC',
        vatNumber: '310987654300003',
        customerId: cust.body.data.customerId,
        subtotalHalalas: 200000,
      });
      assert.equal(inv.status, 200);
      const invId = inv.body.data.invoiceId;
      const invUndoToken = inv.body.undoToken;

      // 3. Apply Discount -> get discountUndoToken
      const disc = await applyDiscountRest({
        invoiceId: invId,
        discountHalalas: 20000,
        reason: 'Initial discount',
      });
      assert.equal(disc.status, 200);
      const discUndoToken = disc.body.undoToken;
      assert.ok(discUndoToken);

      // Verify status is DISCOUNTED
      let invoiceRecord = await repo.invoiceRepo.findById(invId);
      assert.equal(invoiceRecord?.status, 'DISCOUNTED');

      // 4. Void Invoice via invoice undo
      const voidRes = await fetch(`${unified.apiUrl}/tools/invoice.issueZatca/undo`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: teamAuth },
        body: JSON.stringify({ undoToken: invUndoToken }),
      });
      assert.equal(voidRes.status, 200);

      // Verify invoice is VOIDED in SQLite
      invoiceRecord = await repo.invoiceRepo.findById(invId);
      assert.equal(invoiceRecord?.status, 'VOIDED');

      // 5. ATTACK: Now call undo on the DISCOUNT!
      const undoDiscRes = await fetch(`${unified.apiUrl}/tools/invoice.applyDiscount/undo`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: teamAuth },
        body: JSON.stringify({ undoToken: discUndoToken }),
      });

      invoiceRecord = await repo.invoiceRepo.findById(invId);

      // VERIFY DEFENSE:
      // Discount undo must fail with 500 ERR_COMPENSATION_FAILED (wrapping 403 ERR_FORBIDDEN),
      // and invoice status must remain strictly VOIDED!
      assert.equal(undoDiscRes.status, 500);
      const undoErrBody = (await undoDiscRes.json()) as any;
      assert.equal(undoErrBody.error?.code, 'ERR_COMPENSATION_FAILED');
      assert.ok(undoErrBody.error?.message?.includes('permanently locked for tax audit compliance'));

      assert.equal(
        invoiceRecord?.status,
        'VOIDED',
        'Security invariant verified: voided invoice remains permanently VOIDED'
      );
    });
  });
});
