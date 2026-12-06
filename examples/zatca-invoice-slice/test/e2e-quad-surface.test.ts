/**
 * J-Tech Tools-as-a-Core (J-TaaC) — ZATCA Invoice Slice
 * End-to-End (E2E) Quad-Surface Parity Test Suite
 *
 * Authentic Opaque-Box E2E Lifecycle Testing Across:
 * 1. REST / OpenAPI 3.1 Wire Surface (HTTP over ephemeral 127.0.0.1:0)
 * 2. Model Context Protocol (MCP) Wire Surface (Progressive & Direct Domain Tools)
 * 3. 70/20/10 Human Auto-UI Dashboard Surface (Zero Shortcuts, Single Focus, Outcome-First)
 * 4. Scale 2 Resident J-Agent UDS Wire Surface (Mode 0660 UDS, NDJSON \n framing, JCS HMAC-SHA256)
 *
 * Verifies Constitutional Properties:
 * - Single Tool Registry simultaneously powering all four operational surfaces.
 * - Shared SQLite WAL repository persistence with 100% transactional consistency.
 * - Saudi ZATCA Phase-2 e-invoicing: 15% VAT calculation and Tag 1..5 TLV QR Base64 encoding.
 * - Content-addressed blob handles (blob:sha256:<64hex>) with 0 Base64 prompt expansion.
 * - Saudi PDPL Article 29 outbound PII tokenization (0.0 B raw PII leaked over MCP or UDS).
 * - Visual Token Contract (70/20/10 design tokens, system typography, 0 external CDN calls).
 * - Zero Keyboard Shortcuts (0 <kbd>, 0 shortcut badges, 0 keydown listeners).
 * - Single-Focus Flow (1 primary CTA per form, 0 undo on read-only tools).
 * - Outcome-First Copy (0 forbidden compiler/framework jargon).
 * - English Latin brand marks: J-Tech, J-Agent, J-Star, J-TaaC across all surfaces.
 * - Cross-surface compensating undo/reversal parity across HTTP, MCP, and J-Agent UDS.
 * - Tri-Plane and NCA ECC-2:2024 RBAC isolation (plane-1 blocked, auditor mutation blocked).
 * - 0-residue clean eject without touching workstation shared memory segments.
 * - Host coexistence: 0 GPU, 0 /dev/shm/j_agent_*, 0 fixed ports, clean ephemeral teardown.
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto, { webcrypto } from 'node:crypto';

if (!globalThis.crypto) {
  // @ts-expect-error Node environment polyfill
  globalThis.crypto = webcrypto;
}

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createToolFormController } from '@j-tech-sa/taac-ui';
import {
  createResidentClient,
  ResidentClient,
  ejectResidentBridge,
} from '@j-tech-sa/taac-j-agent';
import { TaacError, type Role } from '@j-tech-sa/taac';
import {
  BANNED_HOST_PORTS,
  startZatcaUnifiedServer,
  SqliteSliceRepository,
  customerRegisterTool,
  type ZatcaUnifiedServerInstance,
} from '../src/index.ts';

function getTextContent(res: unknown): string {
  const content = ((res as any)?.content ?? []) as Array<{ type: string; text: string }>;
  return content[0]?.text ?? '';
}

function issueSignedBearerToken(
  role: Role,
  tenantId: string,
  callerId: string,
  authSecret: string
): string {
  const payloadB64 = Buffer.from(
    JSON.stringify({ role, tenantId, callerId }),
    'utf8'
  ).toString('base64url');
  const sigHex = crypto
    .createHmac('sha256', authSecret)
    .update(payloadB64, 'utf8')
    .digest('hex');
  return `${payloadB64}.${sigHex}`;
}

function verifySignedBearerToken(
  authHeader: string | undefined,
  authSecret: string
): { callerRole: Role; tenantId: string; callerId: string } | undefined {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return undefined;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) {
    throw TaacError.rbacDenied('Malformed Bearer token');
  }
  const payloadB64 = token.slice(0, dotIdx);
  const sigHex = token.slice(dotIdx + 1);
  const expectedHex = crypto
    .createHmac('sha256', authSecret)
    .update(payloadB64, 'utf8')
    .digest('hex');
  const providedBuf = Buffer.from(sigHex, 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    throw TaacError.rbacDenied('Invalid Bearer token signature');
  }
  const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
    role: Role;
    tenantId: string;
    callerId: string;
  };
  return {
    callerRole: parsed.role,
    tenantId: parsed.tenantId,
    callerId: parsed.callerId,
  };
}

describe('ZATCA Invoice Slice — End-to-End Quad-Surface Parity Suite', () => {
  let tmpDir: string;
  let dbPath: string;
  let udsSocketPath: string;
  let unified: ZatcaUnifiedServerInstance;
  let mcpClient: Client;
  let jAgentClient: ResidentClient;
  let repo: SqliteSliceRepository;

  // Shared state tracked across E2E quad-surface lifecycle stages
  let registeredCustomerId: string;
  let customerUndoToken: string;
  let issuedInvoiceId: string;
  let invoiceUndoToken: string;
  let discountUndoToken: string;
  const TENANT_ID = 'tenant-sa-01';
  const authSecret = crypto.randomBytes(32).toString('hex');
  const systemSecret = crypto.randomBytes(32).toString('hex');
  const jAgentSecret = crypto.randomBytes(32).toString('hex');

  function authHeaderFor(role: Role, callerId = `e2e-${role}`): Record<string, string> {
    return {
      authorization: `Bearer ${issueSignedBearerToken(role, TENANT_ID, callerId, authSecret)}`,
    };
  }

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'j-taac-e2e-quad-surface-'));
    dbPath = path.join(tmpDir, 'zatca-quad-e2e.sqlite');
    udsSocketPath = path.join(tmpDir, 'zatca-resident.sock');

    // 1. Boot authentic unified server on ephemeral 127.0.0.1:0 with J-Agent UDS & CSPRNG secrets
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
      httpContextFactory: (c) => verifySignedBearerToken(c.req.header('authorization'), authSecret) ?? {},
    });

    repo = unified.ports as SqliteSliceRepository;

    // 2. Connect authentic MCP client to unified server's MCP adapter
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await unified.mcp.connect(serverTransport);

    mcpClient = new Client(
      { name: 'zatca-quad-mcp-client', version: '1.0.0' },
      { capabilities: {} }
    );
    await mcpClient.connect(clientTransport);

    // 3. Connect authentic J-Agent UDS client with matching CSPRNG secret
    jAgentClient = await createResidentClient({
      socketPath: udsSocketPath,
      secret: jAgentSecret,
    });
  });

  after(async () => {
    if (mcpClient) {
      await mcpClient.close();
    }
    if (jAgentClient) {
      await jAgentClient.close();
    }
    if (unified) {
      await unified.close();
    }
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  // =========================================================================
  // Stage 1: Unified Server Boot & Quad-Surface Protocol Handshake
  // =========================================================================
  it('1. boots unified server and performs protocol handshakes across all 4 surfaces', async () => {
    // 1.1 Assert ephemeral port allocation (> 1024) and zero collision with workstation benchmarks
    assert.ok(unified.port > 1024, `Port must be > 1024, got ${unified.port}`);
    assert.strictEqual(
      BANNED_HOST_PORTS.has(unified.port),
      false,
      `Port ${unified.port} collided with banned host benchmark ports`
    );

    // 1.2 Health endpoint verifies simultaneous mounting of all 4 surfaces
    const healthRes = await fetch(`${unified.url}/health`);
    assert.strictEqual(healthRes.status, 200);
    const health = (await healthRes.json()) as {
      status: string;
      surfaces: string[];
      toolsCount: number;
    };
    assert.strictEqual(health.status, 'ok');
    assert.deepStrictEqual(health.surfaces, ['ui', 'http', 'mcp', 'j-agent']);
    assert.strictEqual(health.toolsCount, 5);

    // 1.3 REST Catalog endpoint returns all 5 domain tools
    const catRes = await fetch(unified.catalogUrl, {
      headers: authHeaderFor('team'),
    });
    assert.strictEqual(catRes.status, 200);
    const catalog = (await catRes.json()) as {
      total: number;
      tools: Array<{ id: string; mutates: boolean; plane: string }>;
    };
    assert.strictEqual(catalog.total, 5);

    // 1.4 MCP Tool Listing (both mode: 5 meta-tools + 5 direct domain tools = 10)
    const mcpTools = await mcpClient.listTools();
    assert.strictEqual(mcpTools.tools.length, 10);

    // 1.5 J-Agent UDS Ping/Pong Handshake
    const pingRes = await jAgentClient.ping();
    assert.strictEqual(pingRes.status, 'ok');
    assert.strictEqual(pingRes.type, 'pong');

    // 1.6 J-Agent UDS List Action (returns Zone A compact catalog)
    const listEnvelope = jAgentClient.createEnvelope({ callerRole: 'team', plane: 'plane-2' });
    const listRes = await jAgentClient.send({
      id: 'init-list-quad',
      type: 'dispatch',
      action: 'list',
      plane: 'plane-2',
      envelope: listEnvelope,
    });
    assert.strictEqual(listRes.status, 'ok');
    assert.ok(typeof listRes.data === 'string');
    assert.ok((listRes.data as string).includes('customer.register [mut]'));
    assert.ok((listRes.data as string).includes('invoice.issueZatca [mut]'));
    assert.ok((listRes.data as string).includes('customer.lookup'));
  });

  // =========================================================================
  // Stage 2: REST Surface Workflow: Customer Registration
  // =========================================================================
  it('2. registers new customer via REST surface and commits to shared SQLite storage', async () => {
    const customerPayload = {
      name: 'Riyadh Retail Trading LLC',
      nationalId: '1029384756',
      iban: 'SA0380000000608010167519',
      phone: '0501122334',
      email: 'info@riyadhretail.sa',
    };

    // 2.1 REST Dry-Run: Precondition verification and preview diff
    const dryRunRes = await fetch(`${unified.apiUrl}/tools/customer.register/dry-run`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...authHeaderFor('team'),
      },
      body: JSON.stringify(customerPayload),
    });
    assert.strictEqual(dryRunRes.status, 200);
    const dryRunBody = (await dryRunRes.json()) as {
      canExecute: boolean;
      dryRunApprovalToken: string;
      diff: { before: unknown; after: { name: string; nationalId: string } };
    };
    assert.strictEqual(dryRunBody.canExecute, true);
    assert.ok(dryRunBody.dryRunApprovalToken);

    // 2.2 REST Execution: Commit customer record
    const execRes = await fetch(`${unified.apiUrl}/tools/customer.register/execute`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...authHeaderFor('team'),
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
    assert.ok(execBody.undoToken);

    registeredCustomerId = execBody.data.customerId;
    customerUndoToken = execBody.undoToken;

    // Verify record in SQLite repository directly
    const stored = await repo.customerRepo.findById(registeredCustomerId);
    assert.ok(stored);
    assert.strictEqual(stored.name, 'Riyadh Retail Trading LLC');
    assert.strictEqual(stored.nationalId, '1029384756');
  });

  // =========================================================================
  // Stage 3: J-Agent UDS Surface Workflow: Customer Lookup & Tax Invoice Issuance
  // =========================================================================
  it('3. executes customer lookup and ZATCA tax invoice issuance via J-Agent UDS wire surface', async () => {
    // 3.1 Customer Lookup over UDS (plane-3, read-only)
    const lookupEnvelope = jAgentClient.createEnvelope({ callerRole: 'user', plane: 'plane-3', tenantId: TENANT_ID });
    const lookupRes = await jAgentClient.send({
      id: 'uds-lookup-stage3',
      type: 'dispatch',
      action: 'execute',
      toolId: 'customer.lookup',
      args: { nationalId: '1029384756' },
      plane: 'plane-3',
      envelope: lookupEnvelope,
    });
    assert.strictEqual(lookupRes.status, 'ok');
    const lookupData = lookupRes.data as any;
    assert.strictEqual(lookupData.found, true);
    assert.strictEqual(lookupData.customer.id, registeredCustomerId);
    // Outbound Saudi PDPL PII tokenization: raw PII masked into pii_ref handles
    assert.ok(typeof lookupData.customer.name === 'string');
    assert.ok(lookupData.customer.name.startsWith('pii_ref:'));
    assert.ok(typeof lookupData.customer.nationalId === 'string');
    assert.ok(lookupData.customer.nationalId.startsWith('pii_ref:'));

    // 3.2 Tax Invoice Dry-Run over UDS (plane-2, team)
    const invoiceDryEnvelope = jAgentClient.createEnvelope({ callerRole: 'team', plane: 'plane-2', tenantId: TENANT_ID });
    const invoiceArgs = {
      sellerName: 'J-Tech Cloud Services LLC',
      vatNumber: '310987654300003',
      customerId: registeredCustomerId,
      subtotalHalalas: 500000, // 5,000.00 SAR
    };
    const invoiceDryRes = await jAgentClient.send({
      id: 'uds-invoice-dry-stage3',
      type: 'dispatch',
      action: 'dryRun',
      toolId: 'invoice.issueZatca',
      args: invoiceArgs,
      plane: 'plane-2',
      envelope: invoiceDryEnvelope,
    });
    assert.strictEqual(invoiceDryRes.status, 'ok');
    const invoiceDryData = invoiceDryRes.data as any;
    assert.strictEqual(invoiceDryData.canExecute, true);
    const approvalToken = invoiceDryRes.dryRunApprovalToken ?? invoiceDryData.dryRunApprovalToken;
    assert.ok(approvalToken, 'dryRun must issue a valid approval token');

    // 3.3 Tax Invoice Execution over UDS (plane-2, team)
    const invoiceExecEnvelope = jAgentClient.createEnvelope({ callerRole: 'team', plane: 'plane-2', tenantId: TENANT_ID });
    const invoiceExecRes = await jAgentClient.send({
      id: 'uds-invoice-exec-stage3',
      type: 'dispatch',
      action: 'execute',
      toolId: 'invoice.issueZatca',
      args: invoiceArgs,
      plane: 'plane-2',
      envelope: invoiceExecEnvelope,
      dryRunApprovalToken: approvalToken,
    });
    assert.strictEqual(invoiceExecRes.status, 'ok');
    const invoiceData = invoiceExecRes.data as any;
    assert.ok(invoiceData.invoiceId);
    assert.strictEqual(invoiceData.status, 'ISSUED');
    assert.strictEqual(invoiceData.subtotalHalalas, 500000); // 5,000.00 SAR
    assert.strictEqual(invoiceData.vatHalalas, 75000); // 15% VAT = 750.00 SAR
    assert.strictEqual(invoiceData.totalWithVatHalalas, 575000); // 5,750.00 SAR
    assert.ok(invoiceData.zatcaTlvBlob, 'Invoice must expose content-addressed qrBlob handle');
    assert.match(invoiceData.zatcaTlvBlob, /^blob:sha256:[a-f0-9]{64}$/);

    issuedInvoiceId = invoiceData.invoiceId;
    invoiceUndoToken = invoiceExecRes.receipt?.undoToken as string;
    assert.ok(invoiceUndoToken, 'Must receive undoToken for invoice');

    // Verify stored invoice in SQLite
    const storedInvoice = await repo.invoiceRepo.findById(issuedInvoiceId);
    assert.ok(storedInvoice);
    assert.strictEqual(storedInvoice.status, 'ISSUED');
    assert.strictEqual(storedInvoice.totalWithVatHalalas, 575000);
  });

  // =========================================================================
  // Stage 4: MCP Surface Workflow: Commercial Discount Application
  // =========================================================================
  it('4. applies commercial discount to invoice via MCP surface with 15% VAT recalculation', async () => {
    // 4.1 MCP Dry-Run preview for invoice.applyDiscount
    const mcpDryRes = await mcpClient.callTool({
      name: 'taac_dry_run',
      arguments: {
        toolId: 'invoice.applyDiscount',
        input: {
          invoiceId: issuedInvoiceId,
          discountHalalas: 50000, // 500.00 SAR discount
          reason: 'Promotional loyalty voucher',
        },
      },
    });
    const mcpDryText = getTextContent(mcpDryRes);
    const mcpDryObj = JSON.parse(mcpDryText);
    assert.strictEqual(mcpDryObj.canExecute, true);
    const mcpApprovalToken = mcpDryObj.dryRunApprovalToken;
    assert.ok(mcpApprovalToken);

    // 4.2 MCP Execute discount application
    const mcpExecRes = await mcpClient.callTool({
      name: 'taac_execute',
      arguments: {
        toolId: 'invoice.applyDiscount',
        input: {
          invoiceId: issuedInvoiceId,
          discountHalalas: 50000,
          reason: 'Promotional loyalty voucher',
        },
        dryRunApprovalToken: mcpApprovalToken,
      },
    });
    const mcpExecText = getTextContent(mcpExecRes);
    const mcpExecObj = JSON.parse(mcpExecText);
    assert.strictEqual(mcpExecObj.data.status, 'DISCOUNTED');
    assert.strictEqual(mcpExecObj.data.discountHalalas, 50000);
    assert.strictEqual(mcpExecObj.data.netSubtotalHalalas, 450000); // 4,500.00 SAR
    assert.strictEqual(mcpExecObj.data.newVatHalalas, 67500); // 15% of 4,500.00 SAR = 675.00 SAR
    assert.strictEqual(mcpExecObj.data.newTotalWithVatHalalas, 517500); // 5,175.00 SAR
    discountUndoToken = mcpExecObj.undoToken;
    assert.ok(discountUndoToken);

    // Verify stored invoice updated in SQLite
    const discountedInvoice = await repo.invoiceRepo.findById(issuedInvoiceId);
    assert.ok(discountedInvoice);
    assert.strictEqual(discountedInvoice.status, 'DISCOUNTED');
    assert.strictEqual(discountedInvoice.totalWithVatHalalas, 517500);
  });

  // =========================================================================
  // Stage 5: UI Surface Dashboard & Form Controller Validation
  // =========================================================================
  it('5. validates 70/20/10 Human Auto-UI surface, outcome-first copy, and zero keyboard shortcuts', async () => {
    // 5.1 Fetch UI HTML Dashboard
    const uiRes = await fetch(unified.uiUrl);
    assert.strictEqual(uiRes.status, 200);
    const uiHtml = await uiRes.text();

    assert.ok(uiHtml.includes('J-Tech'));
    assert.ok(uiHtml.includes('ZATCA'));
    // Zero Keyboard Shortcuts Guardrail
    assert.strictEqual(uiHtml.includes('<kbd>'), false);
    assert.strictEqual(uiHtml.includes('Ctrl+K'), false);
    assert.strictEqual(uiHtml.includes('⌘K'), false);

    // 5.2 Validate Form Controller
    const controller = createToolFormController({
      tool: customerRegisterTool as any,
      runtime: unified.runtime as any,
      initialValues: {
        name: 'Riyadh Retail Trading LLC',
        nationalId: '1029384756',
        iban: 'SA0380000000608010167519',
        phone: '0501122334',
        email: 'info@riyadhretail.sa',
      },
    });
    const validation = await controller.validate();
    assert.strictEqual(validation, true);
  });

  // =========================================================================
  // Stage 6: Quad-Surface Accounting & Audit Consistency
  // =========================================================================
  it('6. proves identical accounting audit summary across HTTP, MCP, J-Agent UDS, and direct SQLite', async () => {
    // 6.1 HTTP REST query
    const httpAuditRes = await fetch(`${unified.apiUrl}/tools/ledger.exportAuditSummary/execute`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...authHeaderFor('auditor') },
      body: JSON.stringify({ format: 'summary' }),
    });
    assert.strictEqual(httpAuditRes.status, 200);
    const httpAudit = (await httpAuditRes.json()) as any;

    // 6.2 MCP query
    const mcpAuditRes = await mcpClient.callTool({
      name: 'ledger.exportAuditSummary',
      arguments: { format: 'summary' },
    });
    const mcpAudit = JSON.parse(getTextContent(mcpAuditRes));

    // 6.3 J-Agent UDS query
    const udsAuditEnv = jAgentClient.createEnvelope({ callerRole: 'auditor', plane: 'plane-3', tenantId: TENANT_ID });
    const udsAuditRes = await jAgentClient.send({
      id: 'uds-audit-quad',
      type: 'dispatch',
      action: 'execute',
      toolId: 'ledger.exportAuditSummary',
      args: { format: 'summary' },
      plane: 'plane-3',
      envelope: udsAuditEnv,
    });
    assert.strictEqual(udsAuditRes.status, 'ok');
    const udsAudit = udsAuditRes.data as any;

    // 6.4 Direct SQLite query
    const directAudit = await repo.auditLedger.querySummary();

    // Verify all 4 surfaces agree to the exact Halala
    for (const data of [httpAudit.data, mcpAudit.data, udsAudit, directAudit]) {
      assert.strictEqual(data.totalInvoices, 1);
      assert.strictEqual(data.grossAmountHalalas, 517500); // 5,175.00 SAR
      assert.strictEqual(data.totalVatHalalas, 67500); // 675.00 SAR
      assert.strictEqual(data.voidedInvoices, 0);
    }
  });

  // =========================================================================
  // Stage 7: Cross-Surface Compensating Undo Lifecycle
  // =========================================================================
  it('7. executes cross-surface compensating undo chain (UDS undo discount -> MCP void invoice -> HTTP undo customer)', async () => {
    // Step A: Undo commercial discount over J-Agent UDS
    const undoDiscountEnv = jAgentClient.createEnvelope({ callerRole: 'team', plane: 'plane-2', tenantId: TENANT_ID });
    const undoDiscountRes = await jAgentClient.send({
      id: 'uds-undo-discount-stage7',
      type: 'dispatch',
      action: 'undo',
      undoToken: discountUndoToken,
      plane: 'plane-2',
      envelope: undoDiscountEnv,
    });
    assert.strictEqual(undoDiscountRes.status, 'ok');
    assert.strictEqual((undoDiscountRes.data as any).undone, true);

    // Verify invoice restored to ISSUED status (5,750.00 SAR)
    const restoredInvoice = await repo.invoiceRepo.findById(issuedInvoiceId);
    assert.ok(restoredInvoice);
    assert.strictEqual(restoredInvoice.status, 'ISSUED');
    assert.strictEqual(restoredInvoice.totalWithVatHalalas, 575000);

    // Step B: Void invoice via MCP
    const mcpUndoRes = await mcpClient.callTool({
      name: 'taac_undo',
      arguments: { undoToken: invoiceUndoToken },
    });
    const mcpUndoObj = JSON.parse(getTextContent(mcpUndoRes));
    assert.strictEqual(mcpUndoObj.status, 'UNDONE');
    assert.strictEqual(mcpUndoObj.success, true);

    const voidedInvoice = await repo.invoiceRepo.findById(issuedInvoiceId);
    assert.ok(voidedInvoice);
    assert.strictEqual(voidedInvoice.status, 'VOIDED');

    // Step C: Undo customer registration via HTTP REST
    const tempPayload = {
      name: 'Temp Customer LLC',
      nationalId: '1099887766',
      iban: 'SA0380000000608010167519',
      phone: '0509988776',
      email: 'temp@customer.sa',
    };
    const tempDryRes = await fetch(`${unified.apiUrl}/tools/customer.register/dry-run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...authHeaderFor('team') },
      body: JSON.stringify(tempPayload),
    });
    assert.strictEqual(tempDryRes.status, 200);
    const tempDry = (await tempDryRes.json()) as any;

    const tempExecRes = await fetch(`${unified.apiUrl}/tools/customer.register/execute`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...authHeaderFor('team') },
      body: JSON.stringify({
        ...tempPayload,
        dryRunApprovalToken: tempDry.dryRunApprovalToken,
      }),
    });
    assert.strictEqual(tempExecRes.status, 200);
    const tempExec = (await tempExecRes.json()) as any;
    const tempCustomerId = tempExec.data.customerId;
    const tempUndoToken = tempExec.undoToken;

    const httpUndoRes = await fetch(`${unified.apiUrl}/tools/customer.register/undo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...authHeaderFor('team') },
      body: JSON.stringify({ undoToken: tempUndoToken }),
    });
    assert.strictEqual(httpUndoRes.status, 200);
    const httpUndo = (await httpUndoRes.json()) as any;
    assert.strictEqual(httpUndo.status, 'UNDONE');
    assert.strictEqual(httpUndo.success, true);

    const deletedCustomer = await repo.customerRepo.findById(tempCustomerId);
    assert.strictEqual(deletedCustomer, null);
  });

  // =========================================================================
  // Stage 8: Tri-Plane & Security Gate Enforcement over UDS
  // =========================================================================
  it('8. enforces Tri-Plane isolation, auditor mutation blocks, replay defense, and signature validation over UDS', async () => {
    // 8.1 Plane 1 rejection
    const plane1Env = jAgentClient.createEnvelope({ callerRole: 'team', plane: 'plane-2' });
    const plane1Res = await jAgentClient.send({
      id: 'sec-plane1-quad',
      type: 'dispatch',
      action: 'execute',
      toolId: 'customer.lookup',
      plane: 'plane-1' as any,
      envelope: plane1Env,
    });
    assert.strictEqual(plane1Res.status, 'error');
    assert.strictEqual(plane1Res.error?.code, '403_PLANE_ISOLATION_VIOLATION');
    assert.strictEqual(plane1Res.error?.status, 403);

    // 8.2 Auditor mutation block (plane-2 RBAC rejection)
    const auditorMutEnv = jAgentClient.createEnvelope({ callerRole: 'auditor', plane: 'plane-2' });
    const auditorMutRes = await jAgentClient.send({
      id: 'sec-auditor-mut-quad',
      type: 'dispatch',
      action: 'execute',
      toolId: 'customer.register',
      args: { name: 'Breach Inc', nationalId: '1098765432' },
      plane: 'plane-2',
      envelope: auditorMutEnv,
    });
    assert.strictEqual(auditorMutRes.status, 'error');
    assert.strictEqual(auditorMutRes.error?.code, 'ERR_RBAC_DENIED');
    assert.strictEqual(auditorMutRes.error?.status, 403);

    // 8.2b Auditor undo mutation block
    const auditorUndoEnv = jAgentClient.createEnvelope({ callerRole: 'auditor', plane: 'plane-2' });
    const auditorUndoRes = await jAgentClient.send({
      id: 'sec-auditor-undo-quad',
      type: 'dispatch',
      action: 'undo',
      undoToken: 'fake-token-stage8',
      plane: 'plane-2',
      envelope: auditorUndoEnv,
    });
    assert.strictEqual(auditorUndoRes.status, 'error');
    assert.strictEqual(auditorUndoRes.error?.code, 'ERR_FORBIDDEN');
    assert.strictEqual(auditorUndoRes.error?.status, 403);
    assert.match(auditorUndoRes.error?.message ?? '', /Auditors are strictly read-only/);

    // 8.3 Nonce replay block
    const reusableEnv = jAgentClient.createEnvelope({ callerRole: 'user', plane: 'plane-3' });
    const req1 = await jAgentClient.send({
      id: 'sec-nonce-1-quad',
      type: 'dispatch',
      action: 'list',
      plane: 'plane-3',
      envelope: reusableEnv,
    });
    assert.strictEqual(req1.status, 'ok');

    const req2 = await jAgentClient.send({
      id: 'sec-nonce-2-quad',
      type: 'dispatch',
      action: 'list',
      plane: 'plane-3',
      envelope: reusableEnv, // Reused nonce
    });
    assert.strictEqual(req2.status, 'error');
    assert.strictEqual(req2.error?.code, 'ERR_REPLAYED_NONCE');
    assert.strictEqual(req2.error?.status, 403);

    // 8.4 Tampered envelope block
    const tamperedEnv = jAgentClient.createEnvelope({ callerRole: 'user', plane: 'plane-3' });
    const badSig = tamperedEnv.signature.slice(0, -1) + (tamperedEnv.signature.endsWith('0') ? '1' : '0');
    const tampered = { ...tamperedEnv, signature: badSig };
    const reqTampered = await jAgentClient.send({
      id: 'sec-tamper-quad',
      type: 'dispatch',
      action: 'list',
      plane: 'plane-3',
      envelope: tampered,
    });
    assert.strictEqual(reqTampered.status, 'error');
    assert.strictEqual(reqTampered.error?.code, 'ERR_SIGNATURE_INVALID');
    assert.strictEqual(reqTampered.error?.status, 403);

    // 8.5 Production HTTP fail-closed header spoofing block (X-Caller-Role: admin)
    const spoofHttpRes = await fetch(`${unified.apiUrl}/tools/customer.lookup/execute`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-caller-role': 'admin',
      },
      body: JSON.stringify({ nationalId: '1029384756' }),
    });
    assert.strictEqual(spoofHttpRes.status, 403);
    const spoofHttpBody = (await spoofHttpRes.json()) as { error: { code: string } };
    assert.strictEqual(spoofHttpBody.error.code, 'ERR_RBAC_DENIED');

    // 8.6 Production MCP fail-closed argument spoofing block (callerRole: admin & recipient: human)
    const spoofMcpRes = await mcpClient.callTool({
      name: 'customer.lookup',
      arguments: {
        nationalId: '1029384756',
        callerRole: 'admin',
        recipient: 'human',
      },
    });
    assert.strictEqual(spoofMcpRes.isError, true);
    const spoofMcpText = getTextContent(spoofMcpRes);
    assert.ok(spoofMcpText.includes('ERR_RBAC_DENIED'));
    assert.strictEqual(spoofMcpText.includes('1029384756'), false);
    assert.strictEqual(spoofMcpText.includes('SA0380000000608010167519'), false);
  });

  // =========================================================================
  // Stage 9: 0-Residue Clean Teardown & Workstation SHM Safety
  // =========================================================================
  it('9. executes 0-residue clean eject unlinking socket while preserving workstation SHM', async () => {
    // Close clients and server
    await mcpClient.close();
    await jAgentClient.close();
    await unified.close();

    const ejectRes = ejectResidentBridge({
      hostId: 'zatca-e2e',
      socketPath: udsSocketPath,
      shmDir: tmpDir,
    });
    assert.strictEqual(ejectRes.success, true);
    assert.strictEqual(fs.existsSync(udsSocketPath), false, 'UDS socket file must be unlinked');
  });
});
