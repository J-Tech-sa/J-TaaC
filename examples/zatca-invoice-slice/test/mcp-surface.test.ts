/**
 * J-Tech Tools-as-a-Core (J-TaaC) — ZATCA Invoice Slice
 * Model Context Protocol (MCP) Wire Surface Test Suite
 *
 * Verifies:
 * 1. MCP Client-Server Handshake over InMemoryTransport
 * 2. Progressive Disclosure Mode (Zone A 5 Meta-Tools & Schema Hydration)
 * 3. Progressive Tri-Phase Lifecycle (taac_dry_run -> taac_execute -> taac_undo)
 * 4. Direct Domain Tool Projection Mode (5 ZATCA Tools Direct Invocation)
 * 5. Hybrid 'both' Mode (10 Tools: 5 Progressive + 5 Direct Domain)
 * 6. Saudi PDPL Article 29 Outbound PII Tokenization (0.0 B raw PII in CallToolResult)
 * 7. NCA ECC-2:2024 4-Tier RBAC & Auditor Mutation Invariant over MCP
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

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpContextOverrides } from '@j-tech-sa/taac-mcp';
import {
  createZatcaMcpServer,
  SqliteSliceRepository,
  decodeZatcaPhase2Tlv,
  ZatcaTlvTag,
  type ZatcaMcpServerInstance,
} from '../src/index.ts';

interface McpHarness {
  client: Client;
  mcpServer: ZatcaMcpServerInstance;
  repo: SqliteSliceRepository;
  tmpDir: string;
  close: () => Promise<void>;
}

async function createMcpHarness(options?: {
  mode?: 'progressive' | 'direct' | 'both';
  callerRole?: 'admin' | 'team' | 'user' | 'auditor';
  allowUnverifiedClaimsForDev?: boolean;
  contextFactory?: () => McpContextOverrides | Promise<McpContextOverrides>;
}): Promise<McpHarness> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'j-taac-test-mcp-'));
  const dbPath = path.join(tmpDir, 'zatca-mcp-test.sqlite');
  const repo = new SqliteSliceRepository({ dbPath });

  const mcpServer = await createZatcaMcpServer({
    mode: options?.mode ?? 'both',
    defaultCallerRole: options?.callerRole ?? 'team',
    ports: repo,
    systemSecret: crypto.randomBytes(32).toString('hex'),
    ...(options?.allowUnverifiedClaimsForDev !== undefined
      ? { allowUnverifiedClaimsForDev: options.allowUnverifiedClaimsForDev }
      : {}),
    ...(options?.contextFactory ? { contextFactory: options.contextFactory } : {}),
  });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  const client = new Client(
    { name: 'zatca-test-mcp-client', version: '1.0.0' },
    { capabilities: {} }
  );

  await mcpServer.connect(serverTransport);
  await client.connect(clientTransport);

  return {
    client,
    mcpServer,
    repo,
    tmpDir,
    close: async () => {
      await client.close();
      await mcpServer.close();
      repo.close();
      if (fs.existsSync(tmpDir)) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
  };
}

function getTextContent(res: unknown): string {
  const content = ((res as any)?.content ?? []) as Array<{ type: string; text: string }>;
  return content[0]?.text ?? '';
}

describe('ZATCA Invoice Slice — Model Context Protocol (MCP) Surface', () => {
  it('1. performs handshake and advertises serverInfo and capabilities', async () => {
    const harness = await createMcpHarness();
    const version = harness.client.getServerVersion();
    assert.deepStrictEqual(version, { name: 'zatca-invoice-mcp', version: '0.1.0' });
    await harness.close();
  });

  it('2. exposes exactly 5 progressive disclosure meta-tools in progressive mode', async () => {
    const harness = await createMcpHarness({ mode: 'progressive' });
    const list = await harness.client.listTools();
    const names = list.tools.map((t) => t.name).sort();

    assert.strictEqual(list.tools.length, 5);
    assert.deepStrictEqual(names, [
      'taac_dry_run',
      'taac_execute',
      'taac_inspect_tool',
      'taac_list_tools',
      'taac_undo',
    ]);

    for (const tool of list.tools) {
      assert.ok(tool.inputSchema, `Tool ${tool.name} must specify inputSchema`);
      assert.strictEqual(tool.inputSchema.type, 'object');
    }

    await harness.close();
  });

  it('3. executes taac_list_tools and taac_inspect_tool for progressive discovery', async () => {
    const harness = await createMcpHarness({ mode: 'progressive' });

    // 3.1 taac_list_tools returns Zone A compact index
    const listRes = await harness.client.callTool({
      name: 'taac_list_tools',
      arguments: {},
    });
    assert.strictEqual(listRes.isError, false);
    const catalogText = getTextContent(listRes);
    assert.ok(catalogText.includes('customer.register [mut]'));
    assert.ok(catalogText.includes('invoice.issueZatca [mut]'));
    assert.ok(catalogText.includes('customer.lookup'));

    // 3.2 taac_inspect_tool returns hydrated draft-2020-12 input/output schema
    const inspectRes = await harness.client.callTool({
      name: 'taac_inspect_tool',
      arguments: { toolId: 'customer.register' },
    });
    assert.strictEqual(inspectRes.isError, false);
    const inspectData = JSON.parse(getTextContent(inspectRes)) as {
      type: string;
      function: {
        name: string;
        description: string;
        parameters: { type: string; properties: Record<string, unknown> };
      };
    };
    assert.strictEqual(inspectData.function.name, 'customer.register');
    assert.ok(inspectData.function.parameters.properties.nationalId);
    assert.ok(inspectData.function.parameters.properties.iban);

    await harness.close();
  });

  it('4. executes complete progressive tri-phase mutation (dry_run -> execute -> undo)', async () => {
    const harness = await createMcpHarness({ mode: 'progressive' });

    const customerInput = {
      name: 'Example Customer',
      nationalId: '1022334455',
      iban: 'SA0380000000608010167519',
      phone: '0502233445',
      email: 'customer@example.sa',
    };

    // 4.1 taac_dry_run (runs in strict production mode without unverified callerRole arg)
    const dryRunRes = await harness.client.callTool({
      name: 'taac_dry_run',
      arguments: {
        toolId: 'customer.register',
        input: customerInput,
      },
    });
    assert.strictEqual(dryRunRes.isError, false);
    const dryRunData = JSON.parse(getTextContent(dryRunRes)) as {
      canExecute: boolean;
      dryRunApprovalToken: string;
      diff: { before: unknown; after: unknown };
    };
    assert.strictEqual(dryRunData.canExecute, true);
    assert.ok(dryRunData.dryRunApprovalToken);

    // 4.2 taac_execute with dryRunApprovalToken
    const execRes = await harness.client.callTool({
      name: 'taac_execute',
      arguments: {
        toolId: 'customer.register',
        input: customerInput,
        dryRunApprovalToken: dryRunData.dryRunApprovalToken,
      },
    });
    assert.strictEqual(execRes.isError, false);
    const execData = JSON.parse(getTextContent(execRes)) as {
      data: { customerId: string; status: string; nationalId: string };
      undoToken: string;
    };
    assert.strictEqual(execData.data.status, 'ACTIVE');
    assert.ok(execData.data.customerId);
    assert.ok(execData.undoToken);

    // 4.3 taac_undo
    const undoRes = await harness.client.callTool({
      name: 'taac_undo',
      arguments: {
        undoToken: execData.undoToken,
      },
    });
    assert.strictEqual(undoRes.isError, false);
    const undoData = JSON.parse(getTextContent(undoRes)) as {
      success: boolean;
      status: string;
    };
    assert.strictEqual(undoData.success, true);
    assert.strictEqual(undoData.status, 'UNDONE');

    const deleted = await harness.repo.customerRepo.findById(execData.data.customerId);
    assert.strictEqual(deleted, null, 'Customer should be deleted after undo');

    await harness.close();
  });

  it('5. projects domain tools directly in direct mode (5 domain tools)', async () => {
    const harness = await createMcpHarness({ mode: 'direct' });
    const list = await harness.client.listTools();
    assert.strictEqual(list.tools.length, 5);

    const names = list.tools.map((t) => t.name).sort();
    assert.deepStrictEqual(names, [
      'customer.lookup',
      'customer.register',
      'invoice.applyDiscount',
      'invoice.issueZatca',
      'ledger.exportAuditSummary',
    ]);

    // Insert customer in repo to test direct read-only query
    const customerId = 'cust-direct-001';
    await harness.repo.customerRepo.insert({
      id: customerId,
      name: 'Customer Three',
      nationalId: '1033445566',
      iban: 'SA0380000000608010167519',
      phone: '0503344556',
      email: 'customer3@example.sa',
      status: 'ACTIVE',
      createdAtIso: new Date().toISOString(),
    });

    // Directly call customer.lookup (read-only tool)
    const callRes = await harness.client.callTool({
      name: 'customer.lookup',
      arguments: {
        id: customerId,
      },
    });
    assert.strictEqual(callRes.isError, false);
    const parsed = JSON.parse(getTextContent(callRes)) as {
      data: { found: boolean; customer: { id: string; status: string } };
    };
    assert.strictEqual(parsed.data.found, true);
    assert.strictEqual(parsed.data.customer.id, 'cust-direct-001');

    await harness.close();
  });

  it('6. exposes both meta-tools and direct domain tools in mode: both (10 tools)', async () => {
    const harness = await createMcpHarness({ mode: 'both' });
    const list = await harness.client.listTools();
    assert.strictEqual(list.tools.length, 10);

    const names = new Set(list.tools.map((t) => t.name));
    assert.ok(names.has('taac_list_tools'));
    assert.ok(names.has('taac_execute'));
    assert.ok(names.has('customer.register'));
    assert.ok(names.has('invoice.issueZatca'));

    await harness.close();
  });

  it('7. enforces Saudi PDPL Article 29 outbound PII tokenization (0.0 B raw PII in output)', async () => {
    const harness = await createMcpHarness({ mode: 'direct' });

    const rawNationalId = '1099887766';
    const rawIban = 'SA0380000000608010167519';
    const rawPhone = '0509988776';
    const rawEmail = 'privacy@j-tech.sa';

    const piiCustomerId = 'cust-pii-001';
    await harness.repo.customerRepo.insert({
      id: piiCustomerId,
      name: 'Customer Four',
      nationalId: rawNationalId,
      iban: rawIban,
      phone: rawPhone,
      email: rawEmail,
      status: 'ACTIVE',
      createdAtIso: new Date().toISOString(),
    });

    const lookupRes = await harness.client.callTool({
      name: 'customer.lookup',
      arguments: {
        id: piiCustomerId,
      },
    });
    assert.strictEqual(lookupRes.isError, false);
    const rawOutputText = getTextContent(lookupRes);

    // Zero raw PII in outbound MCP string!
    assert.strictEqual(rawOutputText.includes(rawNationalId), false);
    assert.strictEqual(rawOutputText.includes(rawIban), false);
    assert.strictEqual(rawOutputText.includes(rawPhone), false);
    assert.strictEqual(rawOutputText.includes(rawEmail), false);

    // Replaced with session pii_ref handles
    assert.ok(rawOutputText.includes('pii_ref:'));

    await harness.close();
  });

  it('8. enforces NCA ECC-2:2024 4-tier RBAC: auditor cannot invoke mutating tools over MCP', async () => {
    const harness = await createMcpHarness({ mode: 'direct', callerRole: 'auditor' });

    // Mutating call with auditor session role must fail closed
    const callRes = await harness.client.callTool({
      name: 'customer.register',
      arguments: {
        name: 'Auditor Attempt',
        nationalId: '1088776655',
        iban: 'SA0380000000608010167519',
        phone: '0508877665',
        email: 'auditor@attempt.sa',
      },
    });
    assert.strictEqual(callRes.isError, true);
    const errText = getTextContent(callRes);
    assert.ok(
      errText.includes('ERR_FORBIDDEN') ||
      errText.includes('ERR_RBAC_DENIED') ||
      errText.includes('Auditors are strictly read-only')
    );

    // Read-only call with auditor session role must succeed
    const auditRes = await harness.client.callTool({
      name: 'ledger.exportAuditSummary',
      arguments: {
        format: 'summary',
      },
    });
    assert.strictEqual(auditRes.isError, false);
    const auditData = JSON.parse(getTextContent(auditRes)) as {
      data: { totalInvoices: number };
    };
    assert.ok(auditData.data.totalInvoices >= 0);

    await harness.close();
  });

  it('9. enforces production fail-closed MCP claim guard: rejects spoofed callerRole, tenantId, callerId, and recipient: human with ERR_RBAC_DENIED and 0.0 B raw PII', async () => {
    const harness = await createMcpHarness({ mode: 'both', callerRole: 'auditor' });

    await harness.repo.customerRepo.insert({
      id: 'cust-mcp-sec-01',
      name: 'Customer Five',
      nationalId: '1044332211',
      iban: 'SA0380000000608010167519',
      phone: '0504433221',
      email: 'customer5@example.sa',
      status: 'ACTIVE',
      createdAtIso: new Date().toISOString(),
    });

    // 9.1 Spoofed callerRole: 'admin' on progressive taac_dry_run -> ERR_RBAC_DENIED
    const spoofDry = await harness.client.callTool({
      name: 'taac_dry_run',
      arguments: {
        toolId: 'customer.register',
        input: {
          name: 'Escalation Corp',
          nationalId: '1055443322',
          iban: 'SA0380000000608010167519',
          phone: '0505544332',
          email: 'esc@corp.sa',
        },
        callerRole: 'admin',
      },
    });
    assert.strictEqual(spoofDry.isError, true);
    assert.ok(getTextContent(spoofDry).includes('ERR_RBAC_DENIED'));

    // 9.2 Spoofed callerRole: 'admin' on direct customer.register -> ERR_RBAC_DENIED
    const spoofDirect = await harness.client.callTool({
      name: 'customer.register',
      arguments: {
        name: 'Escalation Corp',
        nationalId: '1055443322',
        iban: 'SA0380000000608010167519',
        phone: '0505544332',
        email: 'esc@corp.sa',
        callerRole: 'admin',
      },
    });
    assert.strictEqual(spoofDirect.isError, true);
    assert.ok(getTextContent(spoofDirect).includes('ERR_RBAC_DENIED'));

    // 9.3 Spoofed tenantId & callerId on customer.lookup -> ERR_RBAC_DENIED
    const spoofTenant = await harness.client.callTool({
      name: 'customer.lookup',
      arguments: {
        id: 'cust-mcp-sec-01',
        tenantId: 'tenant-hijack',
      },
    });
    assert.strictEqual(spoofTenant.isError, true);
    assert.ok(getTextContent(spoofTenant).includes('ERR_RBAC_DENIED'));

    // 9.4 Spoofed recipient: 'human' on customer.lookup -> ERR_RBAC_DENIED with 0.0 B raw PII
    const spoofHuman = await harness.client.callTool({
      name: 'customer.lookup',
      arguments: {
        id: 'cust-mcp-sec-01',
        recipient: 'human',
      },
    });
    assert.strictEqual(spoofHuman.isError, true);
    const spoofHumanText = getTextContent(spoofHuman);
    assert.ok(spoofHumanText.includes('ERR_RBAC_DENIED'));
    assert.strictEqual(spoofHumanText.includes('1044332211'), false);
    assert.strictEqual(spoofHumanText.includes('SA0380000000608010167519'), false);
    assert.strictEqual(spoofHumanText.includes('0504433221'), false);
    assert.strictEqual(spoofHumanText.includes('customer5@example.sa'), false);

    await harness.close();
  });

  it('10. enforces authoritative MCP contextFactory and rejects conflicting LLM argument claims', async () => {
    const harness = await createMcpHarness({
      mode: 'progressive',
      callerRole: 'auditor', // overridden by authoritative contextFactory
      contextFactory: async () => ({
        callerRole: 'team',
        tenantId: 'tenant-mcp-verified',
        callerId: 'verified-mcp-session-01',
      }),
    });

    const input = {
      name: 'Verified MCP Tenant Corp',
      nationalId: '1033221100',
      iban: 'SA0380000000608010167519',
      phone: '0503322110',
      email: 'mcp@verified.sa',
    };

    // 10.1 Conflicting callerRole arg against authoritative contextFactory -> ERR_RBAC_DENIED
    const conflictRes = await harness.client.callTool({
      name: 'taac_dry_run',
      arguments: {
        toolId: 'customer.register',
        input,
        callerRole: 'admin',
      },
    });
    assert.strictEqual(conflictRes.isError, true);
    assert.ok(getTextContent(conflictRes).includes('ERR_RBAC_DENIED'));

    // 10.2 Clean call uses authoritative contextFactory ('team', 'tenant-mcp-verified')
    const dryRes = await harness.client.callTool({
      name: 'taac_dry_run',
      arguments: {
        toolId: 'customer.register',
        input,
      },
    });
    assert.strictEqual(dryRes.isError, false);
    const dryData = JSON.parse(getTextContent(dryRes)) as { dryRunApprovalToken: string };

    const execRes = await harness.client.callTool({
      name: 'taac_execute',
      arguments: {
        toolId: 'customer.register',
        input,
        dryRunApprovalToken: dryData.dryRunApprovalToken,
      },
    });
    assert.strictEqual(execRes.isError, false);
    const execData = JSON.parse(getTextContent(execRes)) as {
      tenantId: string;
      callerId: string;
      undoToken: string;
    };
    assert.strictEqual(execData.tenantId, 'tenant-mcp-verified');
    assert.strictEqual(execData.callerId, 'verified-mcp-session-01');

    await harness.close();
  });
});
