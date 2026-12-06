/**
 * J-Tech Tools-as-a-Core (J-TaaC) — ZATCA Invoice Slice
 * REST & OpenAPI 3.1 Wire Surface Test Suite
 *
 * Verifies:
 * 1. Ephemeral 127.0.0.1:0 Port Allocation & BANNED_HOST_PORTS Protection
 * 2. GET /taac/catalog (JSON & Compact Zone A Mode)
 * 3. GET /taac/openapi.json (OpenAPI 3.1 Specification)
 * 4. Mutating Tool REST Lifecycle (customer.register: dry-run -> execute -> undo)
 * 5. ZATCA Invoice Issuance & 15% VAT TLV QR Verification (invoice.issueZatca)
 * 6. Invoice Discounting & Compensation (invoice.applyDiscount)
 * 7. Read-Only Tools (customer.lookup & ledger.exportAuditSummary)
 * 8. NCA ECC-2:2024 4-Tier RBAC & Auditor Mutation Invariant
 * 9. Idempotency Key Replay Protection
 * 10. Unified Server Simultaneous Surface Mounting
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto, { webcrypto } from 'node:crypto';

if (!globalThis.crypto) {
  // @ts-expect-error Node environment polyfill
  globalThis.crypto = webcrypto;
}

import { TaacError, type Role } from '@j-tech-sa/taac';
import {
  BANNED_HOST_PORTS,
  startZatcaHttpServer,
  startZatcaUnifiedServer,
  SqliteSliceRepository,
  decodeZatcaPhase2Tlv,
  ZatcaTlvTag,
  type ZatcaHttpServerInstance,
} from '../src/index.ts';

describe('ZATCA Invoice Slice — REST & OpenAPI 3.1 Surface', () => {
  let tmpDir: string;
  let repo: SqliteSliceRepository;
  let serverInstance: ZatcaHttpServerInstance;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'j-taac-test-http-'));
    const dbPath = path.join(tmpDir, 'zatca-http-test.sqlite');
    repo = new SqliteSliceRepository({ dbPath });

    serverInstance = await startZatcaHttpServer({
      port: 0,
      host: '127.0.0.1',
      ports: repo,
      defaultTenantId: 'tenant-sa-01',
      defaultCallerRole: 'team',
      systemSecret: crypto.randomBytes(32).toString('hex'),
      allowUnverifiedClaimsForDev: true,
    });
  });

  afterEach(async () => {
    if (serverInstance) {
      await serverInstance.close();
    }
    if (repo) {
      repo.close();
    }
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('1. binds strictly to ephemeral port > 1024 and asserts zero BANNED_HOST_PORTS collision', async () => {
    assert.ok(serverInstance.port > 1024, `Port must be > 1024, got ${serverInstance.port}`);
    assert.strictEqual(
      BANNED_HOST_PORTS.has(serverInstance.port),
      false,
      `Port ${serverInstance.port} collided with banned host benchmark ports`
    );

    const res = await fetch(`${serverInstance.baseUrl}/health`);
    assert.strictEqual(res.status, 200);
    const body = (await res.json()) as { status: string; toolsCount: number };
    assert.strictEqual(body.status, 'ok');
    assert.strictEqual(body.toolsCount, 5);
  });

  it('2. GET /taac/catalog returns full tool metadata in JSON mode and compact Zone A string', async () => {
    // 2.1 JSON Catalog Mode
    const resJson = await fetch(`${serverInstance.apiUrl}/catalog`, {
      headers: { 'x-caller-role': 'team' },
    });
    assert.strictEqual(resJson.status, 200);
    const catalog = (await resJson.json()) as { tools: Array<{ id: string; mutates: boolean }> };
    assert.strictEqual(catalog.tools.length, 5);

    const toolIds = catalog.tools.map((t) => t.id).sort();
    assert.deepStrictEqual(toolIds, [
      'customer.lookup',
      'customer.register',
      'invoice.applyDiscount',
      'invoice.issueZatca',
      'ledger.exportAuditSummary',
    ]);

    // 2.2 Compact Zone A Mode via query param ?mode=compact
    const resCompact = await fetch(`${serverInstance.apiUrl}/catalog?mode=compact`, {
      headers: { 'x-caller-role': 'team' },
    });
    assert.strictEqual(resCompact.status, 200);
    const compactText = await resCompact.text();
    assert.ok(compactText.includes('customer.register'), 'Compact catalog must contain customer.register');
    assert.ok(compactText.includes('invoice.issueZatca'), 'Compact catalog must contain invoice.issueZatca');
    assert.ok(compactText.includes('[mut]'), 'Compact catalog must include [mut] markers for mutating tools');
  });

  it('3. GET /taac/openapi.json serves valid offline OpenAPI 3.1 specification', async () => {
    const res = await fetch(`${serverInstance.apiUrl}/openapi.json`);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers.get('content-type')?.includes('application/json'), true);

    const spec = (await res.json()) as {
      openapi: string;
      info: { title: string; version: string };
      paths: Record<string, unknown>;
    };

    assert.strictEqual(spec.openapi, '3.1.0');
    assert.strictEqual(spec.info.title, 'ZATCA Phase-2 Invoicing API');
    assert.strictEqual(spec.info.version, '1.0.0');

    // Assert paths are generated for domain tools
    assert.ok(spec.paths['/taac/catalog']);
    assert.ok(spec.paths['/taac/tools/customer.register/dry-run']);
    assert.ok(spec.paths['/taac/tools/customer.register/execute']);
    assert.ok(spec.paths['/taac/tools/customer.register/undo']);
    assert.ok(spec.paths['/taac/tools/invoice.issueZatca/execute']);
  });

  it('4. performs complete REST lifecycle for customer.register (dry-run -> execute -> undo)', async () => {
    const customerPayload = {
      name: 'Customer One',
      nationalId: '1087654321',
      iban: 'SA0380000000608010167519',
      phone: '0551234567',
      email: 'customer1@example.com',
    };

    // 4.1 Dry Run
    const dryRunRes = await fetch(`${serverInstance.apiUrl}/tools/customer.register/dry-run`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-caller-role': 'team',
      },
      body: JSON.stringify(customerPayload),
    });
    assert.strictEqual(dryRunRes.status, 200);
    const dryRunBody = (await dryRunRes.json()) as {
      canExecute: boolean;
      dryRunApprovalToken: string;
      diff: { before: unknown; after: { name: string } };
    };
    assert.strictEqual(dryRunBody.canExecute, true);
    assert.ok(dryRunBody.dryRunApprovalToken, 'Approval token must be generated');
    assert.match(dryRunBody.diff.after.name, /^pii_ref:[a-f0-9]{16}$/);

    // 4.2 Execute with dryRunApprovalToken
    const execRes = await fetch(`${serverInstance.apiUrl}/tools/customer.register/execute`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-caller-role': 'team',
      },
      body: JSON.stringify({
        ...customerPayload,
        dryRunApprovalToken: dryRunBody.dryRunApprovalToken,
      }),
    });
    assert.strictEqual(execRes.status, 200);
    const execBody = (await execRes.json()) as {
      data: { customerId: string; status: string; nationalId: string };
      undoToken: string;
    };
    assert.strictEqual(execBody.data.status, 'ACTIVE');
    assert.ok(execBody.data.customerId);
    assert.ok(execBody.undoToken, 'Undo token must be returned for mutating execution');

    // Verify customer exists in database
    const savedCustomer = await repo.customerRepo.findById(execBody.data.customerId);
    assert.ok(savedCustomer);
    assert.strictEqual(savedCustomer.name, 'Customer One');

    // 4.3 Compensating Undo via POST /taac/tools/:toolId/undo
    const undoRes = await fetch(`${serverInstance.apiUrl}/tools/customer.register/undo`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-caller-role': 'team',
      },
      body: JSON.stringify({
        undoToken: execBody.undoToken,
      }),
    });
    assert.strictEqual(undoRes.status, 200);
    const undoBody = (await undoRes.json()) as { status: string; customerId: string };
    assert.strictEqual(undoBody.status, 'UNDONE');

    // Verify customer has been removed by compensating undo
    const deletedCustomer = await repo.customerRepo.findById(execBody.data.customerId);
    assert.strictEqual(deletedCustomer, null, 'Customer should be deleted after undo');
  });

  it('5. issues authentic ZATCA invoice, verifies 15% VAT and TLV QR, and reverses via undo', async () => {
    // Register a customer first
    const customer = {
      id: 'cust-test-two-01',
      name: 'Customer Two',
      nationalId: '1098765432',
      iban: 'SA0380000000608010167519',
      phone: '0569876543',
      email: 'customer2@example.com',
      status: 'ACTIVE' as const,
      createdAtIso: new Date().toISOString(),
    };
    await repo.customerRepo.insert(customer);

    const invoicePayload = {
      sellerName: 'J-Tech Technologies LLC',
      vatNumber: '310123456700003',
      customerId: customer.id,
      subtotalHalalas: 200000, // 2,000.00 SAR
    };

    // 5.1 Dry Run
    const dryRunRes = await fetch(`${serverInstance.apiUrl}/tools/invoice.issueZatca/dry-run`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-caller-role': 'team',
      },
      body: JSON.stringify(invoicePayload),
    });
    assert.strictEqual(dryRunRes.status, 200);
    const dryRunData = (await dryRunRes.json()) as { dryRunApprovalToken: string };

    // 5.2 Execute
    const execRes = await fetch(`${serverInstance.apiUrl}/tools/invoice.issueZatca/execute`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-caller-role': 'team',
      },
      body: JSON.stringify({
        ...invoicePayload,
        dryRunApprovalToken: dryRunData.dryRunApprovalToken,
      }),
    });
    assert.strictEqual(execRes.status, 200);
    const execData = (await execRes.json()) as {
      data: {
        invoiceId: string;
        subtotalHalalas: number;
        vatHalalas: number;
        totalWithVatHalalas: number;
        zatcaTlvBlob: string;
        status: string;
      };
      undoToken: string;
    };

    // Verify 15% VAT mathematical calculation
    assert.strictEqual(execData.data.subtotalHalalas, 200000);
    assert.strictEqual(execData.data.vatHalalas, 30000); // 15% of 2,000 SAR = 300 SAR
    assert.strictEqual(execData.data.totalWithVatHalalas, 230000); // 2,300 SAR
    assert.strictEqual(execData.data.status, 'ISSUED');

    // Verify content-addressed blob handle (zero raw Base64 bloat over wire)
    assert.match(execData.data.zatcaTlvBlob, /^blob:sha256:[a-f0-9]{64}$/);
    const savedInv = await repo.invoiceRepo.findById(execData.data.invoiceId);
    assert.ok(savedInv);
    const expectedHash = crypto.createHash('sha256').update(savedInv.zatcaTlvBase64).digest('hex');
    assert.strictEqual(execData.data.zatcaTlvBlob, `blob:sha256:${expectedHash}`);
    const tlvMap = decodeZatcaPhase2Tlv(savedInv.zatcaTlvBase64);
    assert.strictEqual(tlvMap[ZatcaTlvTag.SELLER_NAME], 'J-Tech Technologies LLC');
    assert.strictEqual(tlvMap[ZatcaTlvTag.VAT_NUMBER], '310123456700003');
    assert.ok(tlvMap[ZatcaTlvTag.INVOICE_TIMESTAMP]);
    assert.strictEqual(tlvMap[ZatcaTlvTag.TOTAL_WITH_VAT], '2300.00');
    assert.strictEqual(tlvMap[ZatcaTlvTag.VAT_TOTAL], '300.00');

    // 5.3 Undo (voids the invoice with a compensating credit note record)
    const undoRes = await fetch(`${serverInstance.apiUrl}/tools/invoice.issueZatca/undo`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-caller-role': 'team',
      },
      body: JSON.stringify({ undoToken: execData.undoToken }),
    });
    assert.strictEqual(undoRes.status, 200);
    const undoData = (await undoRes.json()) as { status: string; invoiceId: string };
    assert.strictEqual(undoData.status, 'UNDONE');

    const voidedInvoice = await repo.invoiceRepo.findById(execData.data.invoiceId);
    assert.ok(voidedInvoice);
    assert.strictEqual(voidedInvoice.status, 'VOIDED');
  });

  it('6. applies discount to invoice and reverses it cleanly via undo', async () => {
    const customer = {
      id: 'cust-test-three-01',
      name: 'Customer Three',
      nationalId: '1055555555',
      iban: 'SA0380000000608010167519',
      phone: '0555555555',
      email: 'customer3@example.com',
      status: 'ACTIVE' as const,
      createdAtIso: new Date().toISOString(),
    };
    await repo.customerRepo.insert(customer);

    const invoice = {
      invoiceId: 'INV-TEST-DISC-01',
      sellerName: 'J-Tech Technologies LLC',
      vatNumber: '310123456700003',
      customerId: customer.id,
      customerNationalId: customer.nationalId,
      subtotalHalalas: 100000, // 1,000 SAR
      vatHalalas: 15000,
      totalWithVatHalalas: 115000,
      discountHalalas: 0,
      zatcaTlvBase64: 'dGVzdA==',
      status: 'ISSUED' as const,
      createdAtIso: new Date().toISOString(),
    };
    await repo.invoiceRepo.insert(invoice);

    // 6.1 Dry Run applyDiscount (100 SAR discount = 10000 Halalas)
    const discountPayload = {
      invoiceId: invoice.invoiceId,
      discountHalalas: 10000,
      reason: 'VIP Partner Discount',
    };
    const dryRunRes = await fetch(`${serverInstance.apiUrl}/tools/invoice.applyDiscount/dry-run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-caller-role': 'team' },
      body: JSON.stringify(discountPayload),
    });
    assert.strictEqual(dryRunRes.status, 200);
    const dryRunData = (await dryRunRes.json()) as { dryRunApprovalToken: string };

    // 6.2 Execute applyDiscount
    const execRes = await fetch(`${serverInstance.apiUrl}/tools/invoice.applyDiscount/execute`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-caller-role': 'team' },
      body: JSON.stringify({
        ...discountPayload,
        dryRunApprovalToken: dryRunData.dryRunApprovalToken,
      }),
    });
    assert.strictEqual(execRes.status, 200);
    const execData = (await execRes.json()) as {
      data: {
        netSubtotalHalalas: number;
        newVatHalalas: number;
        newTotalWithVatHalalas: number;
        discountHalalas: number;
      };
      undoToken: string;
    };

    // Subtotal: 1000 - 100 = 900 SAR (90000 Halalas), VAT: 135 SAR (13500 Halalas), Total: 1035 SAR (103500 Halalas)
    assert.strictEqual(execData.data.discountHalalas, 10000);
    assert.strictEqual(execData.data.netSubtotalHalalas, 90000);
    assert.strictEqual(execData.data.newVatHalalas, 13500);
    assert.strictEqual(execData.data.newTotalWithVatHalalas, 103500);

    // 6.3 Undo discount: reverts back to original amounts
    const undoRes = await fetch(`${serverInstance.apiUrl}/tools/invoice.applyDiscount/undo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-caller-role': 'team' },
      body: JSON.stringify({ undoToken: execData.undoToken }),
    });
    assert.strictEqual(undoRes.status, 200);

    const reverted = await repo.invoiceRepo.findById(invoice.invoiceId);
    assert.ok(reverted);
    assert.strictEqual(reverted.subtotalHalalas, 100000);
    assert.strictEqual(reverted.totalWithVatHalalas, 115000);
  });

  it('7. queries read-only tools customer.lookup and ledger.exportAuditSummary with PDPL privacy protection', async () => {
    const customer = {
      id: 'cust-test-four-01',
      name: 'Customer Four',
      nationalId: '1077777777',
      iban: 'SA0380000000608010167519',
      phone: '0577777777',
      email: 'customer4@example.com',
      status: 'ACTIVE' as const,
      createdAtIso: new Date().toISOString(),
    };
    await repo.customerRepo.insert(customer);

    // 7.1 customer.lookup via execute (AI recipient receives Saudi PDPL Article 29 pii_ref handles)
    const lookupAiRes = await fetch(`${serverInstance.apiUrl}/tools/customer.lookup/execute`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-caller-role': 'user', 'x-recipient': 'ai' },
      body: JSON.stringify({ id: customer.id }),
    });
    assert.strictEqual(lookupAiRes.status, 200);
    const lookupAiData = (await lookupAiRes.json()) as {
      data: { found: boolean; customer: { name: string; nationalId: string } };
    };
    assert.strictEqual(lookupAiData.data.found, true);
    assert.ok(lookupAiData.data.customer.name.startsWith('pii_ref:'));
    assert.ok(lookupAiData.data.customer.nationalId.startsWith('pii_ref:'));

    // 7.2 customer.lookup via execute (Human recipient receives masked human format)
    const lookupHumanRes = await fetch(`${serverInstance.apiUrl}/tools/customer.lookup/execute`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-caller-role': 'user', 'x-recipient': 'human' },
      body: JSON.stringify({ id: customer.id }),
    });
    assert.strictEqual(lookupHumanRes.status, 200);
    const lookupHumanData = (await lookupHumanRes.json()) as {
      data: { found: boolean; customer: { name: string; nationalId: string } };
    };
    assert.strictEqual(lookupHumanData.data.found, true);
    assert.ok(!lookupHumanData.data.customer.name.startsWith('pii_ref:'));

    // 7.3 ledger.exportAuditSummary via execute
    const summaryRes = await fetch(`${serverInstance.apiUrl}/tools/ledger.exportAuditSummary/execute`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-caller-role': 'auditor' },
      body: JSON.stringify({ format: 'summary' }),
    });
    assert.strictEqual(summaryRes.status, 200);
    const summaryData = (await summaryRes.json()) as {
      data: { totalInvoices: number; totalVatSar: string };
    };
    assert.ok(summaryData.data.totalInvoices >= 0);
    assert.ok(summaryData.data.totalVatSar);
  });

  it('8. enforces NCA ECC-2:2024 4-Tier RBAC: auditor cannot mutate and cannot undo (HTTP 403)', async () => {
    // Auditor attempting to call mutating dry-run
    const mutateRes = await fetch(`${serverInstance.apiUrl}/tools/customer.register/dry-run`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-caller-role': 'auditor',
      },
      body: JSON.stringify({
        name: 'Unauthorized User',
        nationalId: '1033333333',
        iban: 'SA0380000000608010167519',
        phone: '0533333333',
        email: 'unauth@example.com',
      }),
    });
    assert.strictEqual(mutateRes.status, 403);
    const errorBody = (await mutateRes.json()) as { error: { code: string } };
    assert.strictEqual(errorBody.error.code, 'ERR_RBAC_DENIED');

    // Auditor attempting undo
    const undoRes = await fetch(`${serverInstance.apiUrl}/tools/customer.register/undo`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-caller-role': 'auditor',
      },
      body: JSON.stringify({ undoToken: 'fake-token' }),
    });
    assert.strictEqual(undoRes.status, 403);
  });

  it('9. prevents double execution via Idempotency Key replay cache', async () => {
    const customerPayload = {
      name: 'Customer Five',
      nationalId: '1044444444',
      iban: 'SA0380000000608010167519',
      phone: '0544444444',
      email: 'customer5@example.com',
    };

    // Dry Run
    const dryRunRes = await fetch(`${serverInstance.apiUrl}/tools/customer.register/dry-run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-caller-role': 'team' },
      body: JSON.stringify(customerPayload),
    });
    const { dryRunApprovalToken } = (await dryRunRes.json()) as { dryRunApprovalToken: string };

    const idempotencyKey = 'idemp-key-rest-test-999';

    // First Execute
    const firstRes = await fetch(`${serverInstance.apiUrl}/tools/customer.register/execute`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-caller-role': 'team',
        'x-idempotency-key': idempotencyKey,
      },
      body: JSON.stringify({
        ...customerPayload,
        dryRunApprovalToken,
      }),
    });
    assert.strictEqual(firstRes.status, 200);
    const firstData = (await firstRes.json()) as { data: { customerId: string } };

    // Second Execute with SAME idempotency key (must replay cached response)
    const replayRes = await fetch(`${serverInstance.apiUrl}/tools/customer.register/execute`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-caller-role': 'team',
        'x-idempotency-key': idempotencyKey,
      },
      body: JSON.stringify({
        ...customerPayload,
        dryRunApprovalToken,
      }),
    });
    assert.strictEqual(replayRes.status, 200);
    const replayData = (await replayRes.json()) as { data: { customerId: string }; replay?: boolean };
    assert.strictEqual(replayData.data.customerId, firstData.data.customerId);
    assert.strictEqual(replayData.replay, true);
  });

  it('10. boots startZatcaUnifiedServer and serves UI, REST, and OpenAPI on ephemeral 127.0.0.1:0', async () => {
    const unified = await startZatcaUnifiedServer({
      port: 0,
      host: '127.0.0.1',
      dbPath: ':memory:',
      defaultCallerRole: 'team',
    });

    try {
      assert.ok(unified.port > 1024);
      assert.strictEqual(BANNED_HOST_PORTS.has(unified.port), false);

      // 10.1 Health check
      const healthRes = await fetch(`${unified.url}/health`);
      assert.strictEqual(healthRes.status, 200);
      const health = (await healthRes.json()) as { status: string; surfaces: string[] };
      assert.strictEqual(health.status, 'ok');
      assert.deepStrictEqual(health.surfaces, ['ui', 'http', 'mcp']);

      // 10.2 UI Dashboard at / and /ui
      const uiRes = await fetch(`${unified.url}/ui`);
      assert.strictEqual(uiRes.status, 200);
      const uiHtml = await uiRes.text();
      assert.ok(uiHtml.includes('J-Tech'), 'UI must contain J-Tech brand in Latin letters');
      assert.ok(uiHtml.includes('J-TaaC'), 'UI must contain J-TaaC brand in Latin letters');
      assert.ok(uiHtml.includes('customer.register'));

      // 10.3 REST Catalog (no spoofed dev claim headers in production default mode)
      const catRes = await fetch(unified.catalogUrl);
      assert.strictEqual(catRes.status, 200);
      const cat = (await catRes.json()) as { total: number };
      assert.strictEqual(cat.total, 5);
    } finally {
      await unified.close();
    }
  });

  it('11. enforces production fail-closed auth: rejects spoofed X-Caller-Role, X-Tenant-Id, X-Caller-Id, X-Recipient, and body claims with 403 ERR_RBAC_DENIED', async () => {
    await repo.customerRepo.insert({
      id: 'cust-prod-sec-01',
      name: 'Customer Six',
      nationalId: '1011112222',
      iban: 'SA0380000000608010167519',
      phone: '0501112222',
      email: 'customer6@example.sa',
      status: 'ACTIVE',
      createdAtIso: new Date().toISOString(),
    });

    const prodServer = await startZatcaHttpServer({
      port: 0,
      host: '127.0.0.1',
      ports: repo,
      defaultTenantId: 'tenant-sa-01',
      defaultCallerRole: 'auditor',
      systemSecret: crypto.randomBytes(32).toString('hex'),
      // allowUnverifiedClaimsForDev intentionally omitted (defaults to false / fail-closed)
    });

    try {
      const spoofVectors: Array<{ label: string; headers?: Record<string, string>; body: Record<string, unknown> }> = [
        {
          label: 'X-Caller-Role header escalation',
          headers: { 'x-caller-role': 'admin' },
          body: { id: 'cust-prod-sec-01' },
        },
        {
          label: 'X-Tenant-Id header spoofing',
          headers: { 'x-tenant-id': 'tenant-evil' },
          body: { id: 'cust-prod-sec-01' },
        },
        {
          label: 'X-Caller-Id header spoofing',
          headers: { 'x-caller-id': 'attacker-01' },
          body: { id: 'cust-prod-sec-01' },
        },
        {
          label: 'X-Recipient human PII escalation',
          headers: { 'x-recipient': 'human' },
          body: { id: 'cust-prod-sec-01' },
        },
        {
          label: 'JSON body callerRole injection',
          body: { id: 'cust-prod-sec-01', callerRole: 'admin' },
        },
        {
          label: 'JSON body recipient human injection',
          body: { id: 'cust-prod-sec-01', recipient: 'human' },
        },
      ];

      for (const vec of spoofVectors) {
        const res = await fetch(`${prodServer.apiUrl}/tools/customer.lookup/execute`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(vec.headers ?? {}),
          },
          body: JSON.stringify(vec.body),
        });
        assert.strictEqual(res.status, 403, `Expected 403 for ${vec.label}, got ${res.status}`);
        const rawText = await res.text();
        assert.strictEqual(rawText.includes('1011112222'), false, `Raw National ID leaked on ${vec.label}`);
        assert.strictEqual(rawText.includes('SA0380000000608010167519'), false, `Raw IBAN leaked on ${vec.label}`);
        const parsed = JSON.parse(rawText) as { error: { code: string } };
        assert.strictEqual(parsed.error.code, 'ERR_RBAC_DENIED');
      }

      // Clean read-only request without spoofed headers succeeds under defaultCallerRole: 'auditor' with pii_ref tokenization
      const cleanRead = await fetch(`${prodServer.apiUrl}/tools/customer.lookup/execute`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'cust-prod-sec-01' }),
      });
      assert.strictEqual(cleanRead.status, 200);
      const cleanReadText = await cleanRead.text();
      assert.strictEqual(cleanReadText.includes('1011112222'), false);
      assert.ok(cleanReadText.includes('pii_ref:'));

      // Mutating call without spoofed headers fails closed under defaultCallerRole: 'auditor'
      const blockedMut = await fetch(`${prodServer.apiUrl}/tools/customer.register/execute`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Blocked Auditor Write',
          nationalId: '1022223333',
          iban: 'SA0380000000608010167519',
          phone: '0502223333',
          email: 'blocked@auditor.sa',
        }),
      });
      assert.strictEqual(blockedMut.status, 403);
      const blockedBody = (await blockedMut.json()) as { error: { code: string } };
      assert.ok(
        blockedBody.error.code === 'ERR_RBAC_DENIED' || blockedBody.error.code === 'ERR_FORBIDDEN'
      );
    } finally {
      await prodServer.close();
    }
  });

  it('12. enforces authoritative contextFactory with HMAC-signed Bearer token and rejects conflicting headers or CSPRNG cross-server token replay', async () => {
    const authSecret = crypto.randomBytes(32).toString('hex');
    const signToken = (role: Role, tenantId: string, callerId: string) => {
      const payload = Buffer.from(JSON.stringify({ role, tenantId, callerId }), 'utf8').toString('base64url');
      const sig = crypto.createHmac('sha256', authSecret).update(payload, 'utf8').digest('hex');
      return `${payload}.${sig}`;
    };

    const serverA = await startZatcaHttpServer({
      port: 0,
      host: '127.0.0.1',
      ports: repo,
      systemSecret: crypto.randomBytes(32).toString('hex'),
      contextFactory: (c) => {
        const auth = c.req.header('authorization');
        if (!auth?.startsWith('Bearer ')) {
          throw TaacError.rbacDenied('Missing Authorization Bearer header');
        }
        const [payload, sig] = auth.slice(7).split('.');
        if (!payload || !sig) throw TaacError.rbacDenied('Malformed token');
        const expected = crypto.createHmac('sha256', authSecret).update(payload, 'utf8').digest('hex');
        const a = Buffer.from(sig, 'hex');
        const b = Buffer.from(expected, 'hex');
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
          throw TaacError.rbacDenied('Invalid token signature');
        }
        const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
          role: Role;
          tenantId: string;
          callerId: string;
        };
        return {
          callerRole: decoded.role,
          tenantId: decoded.tenantId,
          callerId: decoded.callerId,
        };
      },
    });

    const serverB = await startZatcaHttpServer({
      port: 0,
      host: '127.0.0.1',
      ports: repo,
      // Independent default CSPRNG systemSecret
      defaultCallerRole: 'team',
      defaultTenantId: 'tenant-sa-01',
    });

    try {
      const teamToken = signToken('team', 'tenant-sa-01', 'verified-operator-1');
      const userToken = signToken('user', 'tenant-sa-01', 'verified-reader-1');

      const custPayload = {
        name: 'Verified Session Corp',
        nationalId: '1066554433',
        iban: 'SA0380000000608010167519',
        phone: '0506655443',
        email: 'verified@session.sa',
      };

      // 12.1 Conflicting X-Caller-Role header against authoritative user token -> 403 ERR_RBAC_DENIED
      const conflictRes = await fetch(`${serverA.apiUrl}/tools/customer.register/dry-run`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${userToken}`,
          'x-caller-role': 'admin',
        },
        body: JSON.stringify(custPayload),
      });
      assert.strictEqual(conflictRes.status, 403);
      const conflictJson = (await conflictRes.json()) as { error: { code: string } };
      assert.strictEqual(conflictJson.error.code, 'ERR_RBAC_DENIED');

      // 12.2 Verified team token succeeds on dry-run
      const dryRes = await fetch(`${serverA.apiUrl}/tools/customer.register/dry-run`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${teamToken}`,
        },
        body: JSON.stringify(custPayload),
      });
      assert.strictEqual(dryRes.status, 200);
      const dryJson = (await dryRes.json()) as { dryRunApprovalToken: string };
      assert.ok(dryJson.dryRunApprovalToken);

      // 12.3 Replaying Server A's dryRunApprovalToken against Server B (distinct CSPRNG systemSecret) fails closed!
      const crossReplayRes = await fetch(`${serverB.apiUrl}/tools/customer.register/execute`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...custPayload,
          dryRunApprovalToken: dryJson.dryRunApprovalToken,
        }),
      });
      assert.strictEqual(crossReplayRes.status, 403);

      // 12.4 Executing on Server A with matching CSPRNG systemSecret & verified team token succeeds
      const execRes = await fetch(`${serverA.apiUrl}/tools/customer.register/execute`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${teamToken}`,
        },
        body: JSON.stringify({
          ...custPayload,
          dryRunApprovalToken: dryJson.dryRunApprovalToken,
        }),
      });
      assert.strictEqual(execRes.status, 200);
    } finally {
      await serverA.close();
      await serverB.close();
    }
  });
});
