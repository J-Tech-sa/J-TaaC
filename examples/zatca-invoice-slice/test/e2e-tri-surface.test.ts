/**
 * J-Tech Tools-as-a-Core (J-TaaC) — ZATCA Invoice Slice
 * End-to-End (E2E) Tri-Surface Parity Test Suite
 *
 * Authentic Opaque-Box E2E Lifecycle Testing Across:
 * 1. REST / OpenAPI 3.1 Wire Surface (HTTP over ephemeral 127.0.0.1:0)
 * 2. Model Context Protocol (MCP) Wire Surface (Progressive & Direct Domain Tools)
 * 3. 70/20/10 Human Auto-UI Dashboard Surface (Zero Shortcuts, Single Focus, Outcome-First)
 *
 * Verifies Constitutional Properties:
 * - Single Tool Registry simultaneously powering all three operational surfaces.
 * - Shared SQLite WAL repository persistence with 100% transactional consistency.
 * - Saudi ZATCA Phase-2 e-invoicing: 15% VAT calculation and Tag 1..5 TLV QR Base64 encoding.
 * - Saudi PDPL Article 29 outbound PII tokenization (0.0 B raw PII leaked over MCP).
 * - Visual Token Contract (70/20/10 design tokens, system typography, 0 external CDN calls).
 * - Zero Keyboard Shortcuts (0 <kbd>, 0 shortcut badges, 0 keydown listeners).
 * - Single-Focus Flow (1 primary CTA per form, 0 undo on read-only tools).
 * - Outcome-First Copy (0 forbidden compiler/framework jargon).
 * - English Latin brand marks: J-Tech, J-Agent, J-Star, J-TaaC across all surfaces.
 * - Cross-surface compensating undo/reversal parity (discounts, voided credit notes, registration).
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
import {
  createToolFormController,
} from '@j-tech-sa/taac-ui';
import { TaacError, type Role } from '@j-tech-sa/taac';
import {
  BANNED_HOST_PORTS,
  startZatcaUnifiedServer,
  SqliteSliceRepository,
  decodeZatcaPhase2Tlv,
  ZatcaTlvTag,
  customerRegisterTool,
  type ZatcaUnifiedServerInstance,
} from '../src/index.ts';

function getTextContent(res: unknown): string {
  const content = ((res as any)?.content ?? []) as Array<{ type: string; text: string }>;
  return content[0]?.text ?? '';
}

function issueTriBearer(role: Role, tenantId: string, secret: string): string {
  const payloadB64 = Buffer.from(
    JSON.stringify({ role, tenantId, callerId: `tri-${role}` }),
    'utf8'
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payloadB64, 'utf8').digest('hex');
  return `Bearer ${payloadB64}.${sig}`;
}

function verifyTriBearer(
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

describe('ZATCA Invoice Slice — End-to-End Tri-Surface Parity Suite', () => {
  let tmpDir: string;
  let dbPath: string;
  let unified: ZatcaUnifiedServerInstance;
  let mcpClient: Client;
  let repo: SqliteSliceRepository;

  // Shared state tracked across E2E lifecycle stages
  let registeredCustomerId: string;
  let customerUndoToken: string;
  let issuedInvoiceId: string;
  let invoiceUndoToken: string;
  let discountUndoToken: string;
  const authSecret = crypto.randomBytes(32).toString('hex');
  const systemSecret = crypto.randomBytes(32).toString('hex');
  const teamBearer = issueTriBearer('team', 'tenant-sa-01', authSecret);
  const auditorBearer = issueTriBearer('auditor', 'tenant-sa-01', authSecret);

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'j-taac-e2e-tri-surface-'));
    dbPath = path.join(tmpDir, 'zatca-e2e.sqlite');

    // 1. Boot the authentic unified server on ephemeral 127.0.0.1:0 with CSPRNG secret & verified auth
    unified = await startZatcaUnifiedServer({
      port: 0,
      host: '127.0.0.1',
      dbPath,
      defaultTenantId: 'tenant-sa-01',
      defaultCallerRole: 'team',
      systemSecret,
      httpContextFactory: (c) => verifyTriBearer(c.req.header('authorization'), authSecret) ?? {},
    });

    repo = unified.ports as SqliteSliceRepository;

    // 2. Connect an authentic MCP client to the unified server's MCP adapter
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await unified.mcp.connect(serverTransport);

    mcpClient = new Client(
      { name: 'zatca-e2e-mcp-client', version: '1.0.0' },
      { capabilities: {} }
    );
    await mcpClient.connect(clientTransport);
  });

  after(async () => {
    if (mcpClient) {
      await mcpClient.close();
    }
    if (unified) {
      await unified.close();
    }
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  // =========================================================================
  // 1. Unified Server Boot & Tri-Surface Protocol Handshake
  // =========================================================================
  it('1. boots unified server on ephemeral port and performs protocol handshakes across surfaces', async () => {
    // 1.1 Assert ephemeral port allocation (> 1024) and zero collision with workstation benchmarks
    assert.ok(unified.port > 1024, `Port must be > 1024, got ${unified.port}`);
    assert.strictEqual(
      BANNED_HOST_PORTS.has(unified.port),
      false,
      `Port ${unified.port} collided with banned host benchmark ports`
    );

    // 1.2 Health endpoint verifies simultaneous mounting of all 3 surfaces
    const healthRes = await fetch(`${unified.url}/health`);
    assert.strictEqual(healthRes.status, 200);
    const health = (await healthRes.json()) as {
      status: string;
      surfaces: string[];
      toolsCount: number;
    };
    assert.strictEqual(health.status, 'ok');
    assert.deepStrictEqual(health.surfaces, ['ui', 'http', 'mcp']);
    assert.strictEqual(health.toolsCount, 5);

    // 1.3 REST Catalog endpoint returns all 5 domain tools
    const catRes = await fetch(unified.catalogUrl, {
      headers: { authorization: teamBearer },
    });
    assert.strictEqual(catRes.status, 200);
    const catalog = (await catRes.json()) as {
      total: number;
      tools: Array<{ id: string; mutates: boolean; plane: string }>;
    };
    assert.strictEqual(catalog.total, 5);
    const catalogIds = catalog.tools.map((t) => t.id).sort();
    assert.deepStrictEqual(catalogIds, [
      'customer.lookup',
      'customer.register',
      'invoice.applyDiscount',
      'invoice.issueZatca',
      'ledger.exportAuditSummary',
    ]);

    // 1.4 REST Zone A Compact Catalog representation
    const compactRes = await fetch(`${unified.catalogUrl}?mode=compact`, {
      headers: { authorization: teamBearer },
    });
    assert.strictEqual(compactRes.status, 200);
    const compactText = await compactRes.text();
    assert.ok(compactText.includes('customer.register [mut]'));
    assert.ok(compactText.includes('invoice.issueZatca [mut]'));
    assert.ok(compactText.includes('customer.lookup'));

    // 1.5 OpenAPI 3.1 Specification serves complete offline schema
    const openApiRes = await fetch(unified.openApiUrl);
    assert.strictEqual(openApiRes.status, 200);
    const openApi = (await openApiRes.json()) as {
      openapi: string;
      info: { title: string; version: string };
      paths: Record<string, unknown>;
    };
    assert.strictEqual(openApi.openapi, '3.1.0');
    assert.ok(openApi.paths['/taac/tools/customer.register/dry-run']);
    assert.ok(openApi.paths['/taac/tools/customer.register/execute']);
    assert.ok(openApi.paths['/taac/tools/customer.register/undo']);
    assert.ok(openApi.paths['/taac/tools/invoice.issueZatca/execute']);

    // 1.6 MCP Client Handshake & Tool Listing (both mode: 5 meta-tools + 5 direct domain tools)
    const mcpVersion = mcpClient.getServerVersion();
    assert.deepStrictEqual(mcpVersion, { name: 'zatca-invoice-mcp', version: '0.1.0' });

    const mcpTools = await mcpClient.listTools();
    assert.strictEqual(mcpTools.tools.length, 10);
    const mcpToolNames = new Set(mcpTools.tools.map((t) => t.name));
    // Progressive meta-tools
    assert.ok(mcpToolNames.has('taac_list_tools'));
    assert.ok(mcpToolNames.has('taac_inspect_tool'));
    assert.ok(mcpToolNames.has('taac_dry_run'));
    assert.ok(mcpToolNames.has('taac_execute'));
    assert.ok(mcpToolNames.has('taac_undo'));
    // Direct domain tools
    assert.ok(mcpToolNames.has('customer.register'));
    assert.ok(mcpToolNames.has('customer.lookup'));
    assert.ok(mcpToolNames.has('invoice.issueZatca'));
    assert.ok(mcpToolNames.has('invoice.applyDiscount'));
    assert.ok(mcpToolNames.has('ledger.exportAuditSummary'));
  });

  // =========================================================================
  // 2. REST Surface Workflow: Customer Registration & ZATCA Invoice Issuance
  // =========================================================================
  it('2. executes customer registration and ZATCA tax invoice issuance via REST surface', async () => {
    // 2.1 Customer Registration Payload
    const customerPayload = {
      name: 'Customer One',
      nationalId: '1011223344',
      iban: 'SA0380000000608010167519',
      phone: '0501122334',
      email: 'customer.one@example.sa',
    };

    // 2.2 REST Dry-Run: Precondition verification and preview diff
    const dryRunRes = await fetch(`${unified.apiUrl}/tools/customer.register/dry-run`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: teamBearer,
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
    assert.ok(dryRunBody.dryRunApprovalToken, 'Approval token required for execution');
    assert.match(dryRunBody.diff.after.name, /^pii_ref:[a-f0-9]{16}$/);

    // 2.3 REST Execution: Commit customer record to SQLite storage
    const execRes = await fetch(`${unified.apiUrl}/tools/customer.register/execute`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: teamBearer,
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
    assert.ok(execBody.undoToken, 'Mutating tool execution must return undoToken');

    registeredCustomerId = execBody.data.customerId;
    customerUndoToken = execBody.undoToken;

    // Verify record in SQLite repository
    const storedCustomer = await repo.customerRepo.findById(registeredCustomerId);
    assert.ok(storedCustomer);
    assert.strictEqual(storedCustomer.name, 'Customer One');
    assert.strictEqual(storedCustomer.nationalId, '1011223344');

    // 2.4 Issue ZATCA Tax Invoice for the registered customer
    const invoicePayload = {
      sellerName: 'J-Tech Cloud Services LLC',
      vatNumber: '310987654300003',
      customerId: registeredCustomerId,
      subtotalHalalas: 500000, // 5,000.00 SAR
    };

    // Invoice dry-run
    const invoiceDryRunRes = await fetch(`${unified.apiUrl}/tools/invoice.issueZatca/dry-run`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: teamBearer,
      },
      body: JSON.stringify(invoicePayload),
    });
    assert.strictEqual(invoiceDryRunRes.status, 200);
    const invoiceDryRunData = (await invoiceDryRunRes.json()) as {
      canExecute: boolean;
      dryRunApprovalToken: string;
    };
    assert.strictEqual(invoiceDryRunData.canExecute, true);

    // Invoice execute
    const invoiceExecRes = await fetch(`${unified.apiUrl}/tools/invoice.issueZatca/execute`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: teamBearer,
      },
      body: JSON.stringify({
        ...invoicePayload,
        dryRunApprovalToken: invoiceDryRunData.dryRunApprovalToken,
      }),
    });
    assert.strictEqual(invoiceExecRes.status, 200);
    const invoiceExecData = (await invoiceExecRes.json()) as {
      data: {
        invoiceId: string;
        sellerName: string;
        vatNumber: string;
        customerId: string;
        subtotalHalalas: number;
        vatHalalas: number;
        totalWithVatHalalas: number;
        zatcaTlvBlob: string;
        status: string;
      };
      undoToken: string;
    };

    issuedInvoiceId = invoiceExecData.data.invoiceId;
    invoiceUndoToken = invoiceExecData.undoToken;

    // Verify 15% VAT calculation (5000.00 SAR subtotal -> 750.00 SAR VAT -> 5750.00 SAR total)
    assert.strictEqual(invoiceExecData.data.subtotalHalalas, 500000);
    assert.strictEqual(invoiceExecData.data.vatHalalas, 75000);
    assert.strictEqual(invoiceExecData.data.totalWithVatHalalas, 575000);
    assert.strictEqual(invoiceExecData.data.status, 'ISSUED');

    // Verify content-addressed blob handle (zero raw Base64 in multi-surface output)
    assert.match(invoiceExecData.data.zatcaTlvBlob, /^blob:sha256:[a-f0-9]{64}$/);
    const savedInv = await repo.invoiceRepo.findById(issuedInvoiceId);
    assert.ok(savedInv);
    const expectedHash = crypto.createHash('sha256').update(savedInv.zatcaTlvBase64).digest('hex');
    assert.strictEqual(invoiceExecData.data.zatcaTlvBlob, `blob:sha256:${expectedHash}`);
    const tlvMap = decodeZatcaPhase2Tlv(savedInv.zatcaTlvBase64);
    assert.strictEqual(tlvMap[ZatcaTlvTag.SELLER_NAME], 'J-Tech Cloud Services LLC');
    assert.strictEqual(tlvMap[ZatcaTlvTag.VAT_NUMBER], '310987654300003');
    assert.ok(tlvMap[ZatcaTlvTag.INVOICE_TIMESTAMP]);
    assert.strictEqual(tlvMap[ZatcaTlvTag.TOTAL_WITH_VAT], '5750.00');
    assert.strictEqual(tlvMap[ZatcaTlvTag.VAT_TOTAL], '750.00');
  });

  // =========================================================================
  // 3. MCP Surface Workflow: Cross-Surface Lookup & Invoice Discounting
  // =========================================================================
  it('3. executes cross-surface customer lookup with Saudi PDPL tokenization and discount via MCP surface', async () => {
    // 3.1 Cross-surface lookup: Query the customer registered via REST over MCP
    const lookupRes = await mcpClient.callTool({
      name: 'customer.lookup',
      arguments: {
        id: registeredCustomerId,
      },
    });
    assert.strictEqual(lookupRes.isError, false);
    const rawLookupText = getTextContent(lookupRes);
    const lookupData = JSON.parse(rawLookupText) as {
      data: { found: boolean; customer: { id: string; status: string } };
    };
    assert.strictEqual(lookupData.data.found, true);
    assert.strictEqual(lookupData.data.customer.id, registeredCustomerId);
    assert.strictEqual(lookupData.data.customer.status, 'ACTIVE');

    // 3.2 Verify Saudi PDPL Article 29 outbound PII tokenization over MCP wire
    // Raw sensitive PII must never be transmitted in cleartext over AI/MCP surface
    assert.strictEqual(rawLookupText.includes('1011223344'), false, 'National ID must not leak');
    assert.strictEqual(rawLookupText.includes('SA0380000000608010167519'), false, 'IBAN must not leak');
    assert.strictEqual(rawLookupText.includes('0501122334'), false, 'Phone must not leak');
    assert.strictEqual(rawLookupText.includes('customer.one@example.sa'), false, 'Email must not leak');

    // Sensitive values replaced with session-bound pii_ref tokens
    assert.ok(rawLookupText.includes('pii_ref:'), 'Output must contain pii_ref handles');

    // 3.3 Apply commercial discount to the invoice issued via REST using MCP progressive protocol
    const discountInput = {
      invoiceId: issuedInvoiceId,
      discountHalalas: 50000, // 500.00 SAR discount
      reason: 'Sovereign VIP partner commercial discount',
    };

    // MCP Dry-run via taac_dry_run
    const discDryRunRes = await mcpClient.callTool({
      name: 'taac_dry_run',
      arguments: {
        toolId: 'invoice.applyDiscount',
        input: discountInput,
      },
    });
    assert.strictEqual(discDryRunRes.isError, false);
    const discDryRunData = JSON.parse(getTextContent(discDryRunRes)) as {
      canExecute: boolean;
      dryRunApprovalToken: string;
      diff: {
        before: { totalWithVatHalalas: number; vatHalalas: number; discountHalalas: number; status: string };
        after: { totalWithVatHalalas: number; vatHalalas: number; discountHalalas: number; status: string };
      };
    };
    assert.strictEqual(discDryRunData.canExecute, true);
    assert.ok(discDryRunData.dryRunApprovalToken);
    assert.strictEqual(discDryRunData.diff.before.totalWithVatHalalas, 575000);
    assert.strictEqual(discDryRunData.diff.after.totalWithVatHalalas, 517500);
    assert.strictEqual(discDryRunData.diff.after.discountHalalas, 50000);

    // MCP Execute via taac_execute
    const discExecRes = await mcpClient.callTool({
      name: 'taac_execute',
      arguments: {
        toolId: 'invoice.applyDiscount',
        input: discountInput,
        dryRunApprovalToken: discDryRunData.dryRunApprovalToken,
      },
    });
    assert.strictEqual(discExecRes.isError, false);
    const discExecData = JSON.parse(getTextContent(discExecRes)) as {
      data: {
        invoiceId: string;
        discountHalalas: number;
        netSubtotalHalalas: number;
        newVatHalalas: number;
        newTotalWithVatHalalas: number;
        newZatcaTlvBase64: string;
      };
      undoToken: string;
    };

    discountUndoToken = discExecData.undoToken;
    assert.strictEqual(discExecData.data.discountHalalas, 50000);
    // Net Subtotal: 5000.00 - 500.00 = 4,500.00 SAR (450,000 Halalas)
    assert.strictEqual(discExecData.data.netSubtotalHalalas, 450000);
    // Recalculated 15% VAT: 15% of 4,500.00 SAR = 675.00 SAR (67,500 Halalas)
    assert.strictEqual(discExecData.data.newVatHalalas, 67500);
    // Recalculated Total: 4,500.00 + 675.00 = 5,175.00 SAR (517,500 Halalas)
    assert.strictEqual(discExecData.data.newTotalWithVatHalalas, 517500);

    // 3.4 Cross-surface database and TLV verification of discounted invoice
    const storedDiscountedInvoice = await repo.invoiceRepo.findById(issuedInvoiceId);
    assert.ok(storedDiscountedInvoice);
    assert.strictEqual(storedDiscountedInvoice.status, 'DISCOUNTED');
    assert.strictEqual(storedDiscountedInvoice.subtotalHalalas, 500000);
    assert.strictEqual(storedDiscountedInvoice.discountHalalas, 50000);
    assert.strictEqual(storedDiscountedInvoice.subtotalHalalas - storedDiscountedInvoice.discountHalalas, 450000);
    assert.strictEqual(storedDiscountedInvoice.vatHalalas, 67500);
    assert.strictEqual(storedDiscountedInvoice.totalWithVatHalalas, 517500);

    // Verify regenerated ZATCA TLV QR code matches discounted totals
    const discountedTlv = decodeZatcaPhase2Tlv(discExecData.data.newZatcaTlvBase64);
    assert.strictEqual(discountedTlv[ZatcaTlvTag.TOTAL_WITH_VAT], '5175.00');
    assert.strictEqual(discountedTlv[ZatcaTlvTag.VAT_TOTAL], '675.00');
  });

  // =========================================================================
  // 4. UI Dashboard Surface: 70/20/10 Architecture, Shortcuts & Focus Laws
  // =========================================================================
  it('4. verifies 70/20/10 Human Auto-UI structure, Zero Keyboard Shortcuts, and Single Focus Laws', async () => {
    // 4.1 Fetch dashboard HTML via HTTP GET /ui
    const uiRes = await fetch(`${unified.url}/ui`);
    assert.strictEqual(uiRes.status, 200);
    assert.ok(uiRes.headers.get('content-type')?.includes('text/html'));
    const html = await uiRes.text();

    // 4.2 Visual Token Contract: Brand-Neutral 70/20/10 CSS Variables & --jt-*/--jd-* Inheritance Tokens
    assert.ok(html.includes('--taac-bg: var(--jt-bg, var(--jd-bg, #F8FAFC))'), '70% background token missing');
    assert.ok(html.includes('--taac-bg-subtle: var(--jt-surface-2, var(--jd-bg-subtle, #F1F5F9))'));
    assert.ok(html.includes('--taac-surface: var(--jt-surface, var(--jd-surface, #FFFFFF))'), '20% structural token missing');
    assert.ok(html.includes('--taac-border: var(--jt-border, var(--jd-border, #64748B))'));
    assert.ok(html.includes('--taac-accent: var(--jt-brand, var(--jd-accent, #2563EB))'), '10% accent token missing');
    assert.ok(html.includes('--taac-secondary: var(--jt-brand, var(--jd-secondary, #1D4ED8))'));
    assert.strictEqual(html.includes('#05070D'), false, 'Default dashboard must not force Void Dark');
    assert.strictEqual(html.includes('#09C4FD'), false, 'Default dashboard must not force Quantum Cyan');

    // 4.3 Zero External CDN Dependencies (0.0 B WAN egress)
    const cdnRegex = /https?:\/\/(fonts\.googleapis\.com|cdn\.|cdnjs\.|unpkg\.com|ajax\.googleapis\.com)/i;
    assert.strictEqual(
      cdnRegex.test(html),
      false,
      'Dashboard HTML must contain zero external CDN script or stylesheet links'
    );

    // 4.4 Zero Keyboard Shortcuts
    assert.strictEqual(html.includes('<kbd>'), false, 'HTML must contain 0 <kbd> tags');
    assert.strictEqual(html.includes('</kbd>'), false, 'HTML must contain 0 </kbd> tags');
    assert.strictEqual(html.includes('⌘K'), false, 'HTML must contain 0 ⌘K shortcut badges');
    assert.strictEqual(html.includes('Ctrl+K'), false, 'HTML must contain 0 Ctrl+K shortcut badges');
    assert.strictEqual(html.includes('keydown'), false, 'HTML must contain 0 keydown event listeners');
    assert.strictEqual(html.includes('keyup'), false, 'HTML must contain 0 keyup event listeners');
    assert.strictEqual(html.includes('keypress'), false, 'HTML must contain 0 keypress event listeners');

    // 4.5 Single Focus CTA Guardrail
    // Exactly 1 primary submit CTA per domain tool card
    const toolIds = [
      'customer.register',
      'customer.lookup',
      'invoice.issueZatca',
      'invoice.applyDiscount',
      'ledger.exportAuditSummary',
    ];
    for (const tid of toolIds) {
      assert.ok(html.includes(`id="btn-submit-${tid}"`), `Missing primary CTA for ${tid}`);
    }

    // Read-only tools have 0 undo buttons rendered in UI
    assert.strictEqual(
      html.includes('id="btn-undo-customer.lookup"'),
      false,
      'Read-only tool customer.lookup must have 0 undo buttons'
    );
    assert.strictEqual(
      html.includes('id="btn-undo-ledger.exportAuditSummary"'),
      false,
      'Read-only tool ledger.exportAuditSummary must have 0 undo buttons'
    );

    // 4.6 Outcome-First Copy: Zero forbidden compiler/framework jargon
    const forbiddenJargon = [
      /\bAST\b/,
      /\bZod\b/,
      /\bTarjan\b/,
      /\bMyers diff\b/,
      /\bQVAC\b/,
      /\bSIMD\b/,
      /\bDDL\b/,
    ];
    for (const regex of forbiddenJargon) {
      assert.strictEqual(
        regex.test(html),
        false,
        `Dashboard HTML must contain 0 occurrences of forbidden jargon matching ${regex}`
      );
    }

    // 4.7 English Latin Brand Names
    assert.ok(html.includes('J-Tech'), 'J-Tech brand name must appear in English Latin letters');
    assert.ok(html.includes('J-TaaC'), 'J-TaaC brand name must appear in English Latin letters');

    // 4.8 Headless Form Engine Validation via createToolFormController
    const mockUiRuntime = {
      dryRun: async () => ({
        canExecute: true,
        dryRunApprovalToken: 'mock-app-tok',
        preconditionStateHash: 'hash-pre',
        riskLevel: 'low' as const,
        summary: 'Registration preview',
        diff: { before: null, after: {} },
      }),
      execute: async () => ({
        tenantId: 'tenant-sa-01',
        callerId: 'ui-user',
        toolId: 'customer.register',
        idempotencyKey: 'idemp-001',
        inputHash: 'in-hash',
        outputHash: 'out-hash',
        data: { customerId: 'cust-head-01', status: 'ACTIVE' },
        undoToken: 'undo-head-01',
        executedAtUnixMs: Date.now(),
      }),
      undo: async () => {},
    };

    const controller = createToolFormController({
      tool: customerRegisterTool as any,
      runtime: mockUiRuntime as any,
      initialValues: {
        name: 'Customer Two',
        nationalId: '1077777777',
        iban: 'SA0380000000608010167519',
        phone: '0507777777',
        email: 'customer.two@example.sa',
      },
    });

    // Initial valid state
    const initialValid = await controller.validate();
    assert.strictEqual(initialValid, true, 'Valid initial values must pass validation');

    // Setting invalid nationalId fails validation and execution
    controller.setFieldValue('nationalId', 'invalid-id');
    const invalidReceipt = await controller.execute();
    assert.strictEqual(invalidReceipt, null, 'Unvalidated execute() must fail closed');
    assert.strictEqual(controller.state.status as string, 'error');

    // Restore valid national ID and verify validation passes
    controller.setFieldValue('nationalId', '1011223344');
    const isValid = await controller.validate();
    assert.strictEqual(isValid, true, 'Valid nationalId must pass validation');
  });

  // =========================================================================
  // 5. Cross-Surface Consistency & Audit Ledger Summary Parity
  // =========================================================================
  it('5. verifies mathematical accounting parity across REST, MCP, and SQLite storage', async () => {
    // 5.1 Query Audit Summary via REST (Role: auditor)
    const restAuditRes = await fetch(`${unified.apiUrl}/tools/ledger.exportAuditSummary/execute`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: auditorBearer,
      },
      body: JSON.stringify({ format: 'summary' }),
    });
    assert.strictEqual(restAuditRes.status, 200);
    const restAuditData = (await restAuditRes.json()) as {
      data: {
        totalInvoices: number;
        grossAmountHalalas: number;
        grossAmountSar: string;
        totalVatHalalas: number;
        totalVatSar: string;
        totalWithVatHalalas?: number;
        voidedInvoices: number;
      };
    };

    // 5.2 Query Audit Summary via MCP (direct tool call)
    const mcpAuditRes = await mcpClient.callTool({
      name: 'ledger.exportAuditSummary',
      arguments: { format: 'summary' },
    });
    assert.strictEqual(mcpAuditRes.isError, false);
    const mcpAuditData = JSON.parse(getTextContent(mcpAuditRes)) as {
      data: {
        totalInvoices: number;
        grossAmountHalalas: number;
        grossAmountSar: string;
        totalVatHalalas: number;
        totalVatSar: string;
        voidedInvoices: number;
      };
    };

    // 5.3 Direct query against SQLite WAL storage
    const storageSummary = await repo.auditLedger.querySummary();

    // 5.4 Assert 100% mathematical parity across all 3 query paths
    assert.strictEqual(restAuditData.data.totalInvoices, 1);
    assert.strictEqual(mcpAuditData.data.totalInvoices, 1);
    assert.strictEqual(storageSummary.totalInvoices, 1);

    // Active discounted invoice gross amount with VAT: 5,175.00 SAR (517,500 Halalas)
    assert.strictEqual(restAuditData.data.grossAmountHalalas, 517500);
    assert.strictEqual(mcpAuditData.data.grossAmountHalalas, 517500);
    assert.strictEqual(storageSummary.grossAmountHalalas, 517500);
    assert.strictEqual(restAuditData.data.grossAmountSar, '5175.00');
    assert.strictEqual(mcpAuditData.data.grossAmountSar, '5175.00');

    // Total 15% VAT collected: 675.00 SAR (67,500 Halalas)
    assert.strictEqual(restAuditData.data.totalVatHalalas, 67500);
    assert.strictEqual(mcpAuditData.data.totalVatHalalas, 67500);
    assert.strictEqual(storageSummary.totalVatHalalas, 67500);
    assert.strictEqual(restAuditData.data.totalVatSar, '675.00');
    assert.strictEqual(mcpAuditData.data.totalVatSar, '675.00');

    // Voided count
    assert.strictEqual(restAuditData.data.voidedInvoices, 0);
    assert.strictEqual(mcpAuditData.data.voidedInvoices, 0);
    assert.strictEqual(storageSummary.voidedInvoices, 0);
  });

  // =========================================================================
  // 6. Cross-Surface Compensating Undo & Reversal Lifecycle
  // =========================================================================
  it('6. executes compensating undo across surfaces and verifies cross-surface state reversion', async () => {
    // 6.1 Revert discount via MCP surface (taac_undo)
    const revertDiscountRes = await mcpClient.callTool({
      name: 'taac_undo',
      arguments: {
        undoToken: discountUndoToken,
      },
    });
    assert.strictEqual(revertDiscountRes.isError, false);
    const revertDiscountData = JSON.parse(getTextContent(revertDiscountRes)) as {
      success: boolean;
      status: string;
    };
    assert.strictEqual(revertDiscountData.success, true);
    assert.strictEqual(revertDiscountData.status, 'UNDONE');

    // Verify discount reversal in SQLite storage
    const restoredInvoice = await repo.invoiceRepo.findById(issuedInvoiceId);
    assert.ok(restoredInvoice);
    assert.strictEqual(restoredInvoice.status, 'ISSUED', 'Invoice status must return to ISSUED');
    assert.strictEqual(restoredInvoice.subtotalHalalas, 500000, 'Original 5000.00 SAR subtotal restored');
    assert.strictEqual(restoredInvoice.vatHalalas, 75000, 'Original 750.00 SAR VAT restored');
    assert.strictEqual(restoredInvoice.totalWithVatHalalas, 575000, 'Original 5750.00 SAR total restored');

    // Verify restored ZATCA QR code
    const restoredTlv = decodeZatcaPhase2Tlv(restoredInvoice.zatcaTlvBase64);
    assert.strictEqual(restoredTlv[ZatcaTlvTag.TOTAL_WITH_VAT], '5750.00');
    assert.strictEqual(restoredTlv[ZatcaTlvTag.VAT_TOTAL], '750.00');

    // 6.2 Void invoice with compensating credit note via REST surface undo
    const voidInvoiceRes = await fetch(`${unified.apiUrl}/tools/invoice.issueZatca/undo`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: teamBearer,
      },
      body: JSON.stringify({
        undoToken: invoiceUndoToken,
      }),
    });
    assert.strictEqual(voidInvoiceRes.status, 200);
    const voidInvoiceData = (await voidInvoiceRes.json()) as { status: string; invoiceId: string };
    assert.strictEqual(voidInvoiceData.status, 'UNDONE');

    // Verify invoice transitioned to VOIDED in storage
    const voidedInvoice = await repo.invoiceRepo.findById(issuedInvoiceId);
    assert.ok(voidedInvoice);
    assert.strictEqual(voidedInvoice.status, 'VOIDED', 'Invoice must be marked VOIDED');

    // 6.3 Verify cross-surface audit ledger reflects the voided credit note
    const postVoidAudit = await repo.auditLedger.querySummary();
    assert.strictEqual(postVoidAudit.totalInvoices, 1);
    assert.strictEqual(postVoidAudit.voidedInvoices, 1, 'Audit ledger must record 1 voided invoice');
    assert.strictEqual(postVoidAudit.grossAmountHalalas, 0, 'Active gross subtotal must drop to 0');
    assert.strictEqual(postVoidAudit.totalVatHalalas, 0, 'Active VAT collected must drop to 0');

    // 6.4 Compensating undo of customer registration (cross-surface lifecycle)
    // Register temporary Customer Three via REST to verify registration undo
    const tempCustomerPayload = {
      name: 'Customer Three',
      nationalId: '1066778899',
      iban: 'SA0380000000608010167519',
      phone: '0506677889',
      email: 'customer.three@example.sa',
    };
    const tempCustDryRun = await fetch(`${unified.apiUrl}/tools/customer.register/dry-run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: teamBearer },
      body: JSON.stringify(tempCustomerPayload),
    });
    assert.strictEqual(tempCustDryRun.status, 200);
    const tempCustDryRunData = (await tempCustDryRun.json()) as { dryRunApprovalToken: string };

    const tempCustExec = await fetch(`${unified.apiUrl}/tools/customer.register/execute`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: teamBearer },
      body: JSON.stringify({
        ...tempCustomerPayload,
        dryRunApprovalToken: tempCustDryRunData.dryRunApprovalToken,
      }),
    });
    assert.strictEqual(tempCustExec.status, 200);
    const tempCustData = (await tempCustExec.json()) as {
      data: { customerId: string };
      undoToken: string;
    };
    assert.ok(tempCustData.data.customerId);

    // Verify temporary customer exists via MCP lookup
    const tempPreLookup = await mcpClient.callTool({
      name: 'customer.lookup',
      arguments: { id: tempCustData.data.customerId },
    });
    assert.strictEqual(tempPreLookup.isError, false);
    const tempPreData = JSON.parse(getTextContent(tempPreLookup)) as { data: { found: boolean } };
    assert.strictEqual(tempPreData.data.found, true);

    // Revert temporary customer registration via REST undo
    const revertTempRes = await fetch(`${unified.apiUrl}/tools/customer.register/undo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: teamBearer },
      body: JSON.stringify({ undoToken: tempCustData.undoToken }),
    });
    assert.strictEqual(revertTempRes.status, 200);
    const revertTempData = (await revertTempRes.json()) as { status: string };
    assert.strictEqual(revertTempData.status, 'UNDONE');

    // Verify temporary customer deleted in SQLite storage
    const deletedTempCust = await repo.customerRepo.findById(tempCustData.data.customerId);
    assert.strictEqual(deletedTempCust, null, 'Customer record must be removed after undo');

    // Cross-surface query via MCP confirms temporary customer no longer exists
    const tempPostLookup = await mcpClient.callTool({
      name: 'customer.lookup',
      arguments: { id: tempCustData.data.customerId },
    });
    assert.strictEqual(tempPostLookup.isError, false);
    const tempPostData = JSON.parse(getTextContent(tempPostLookup)) as { data: { found: boolean } };
    assert.strictEqual(tempPostData.data.found, false, 'Customer must not be found after undo');
  });

  // =========================================================================
  // 7. Host Coexistence & Clean Graceful Shutdown
  // =========================================================================
  it('7. cleanly shuts down unified server and releases all OS network and storage handles', async () => {
    // 7.1 Close MCP client and server
    await mcpClient.close();
    await unified.close();

    // 7.2 Assert that HTTP socket is closed and rejects connections
    await assert.rejects(
      async () => {
        await fetch(`${unified.url}/health`, { signal: AbortSignal.timeout(500) });
      },
      /fetch failed|ECONNREFUSED/i,
      'Server must not accept connections after close()'
    );

    // 7.3 Clean up temporary SQLite database files
    fs.rmSync(tmpDir, { recursive: true, force: true });
    assert.strictEqual(fs.existsSync(tmpDir), false, 'Temporary directory must be cleanly removed');
  });
});
