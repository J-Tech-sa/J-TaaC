/**
 * J-Tech Tools-as-a-Core (J-TaaC) — Saudi ZATCA Phase-2 Invoicing Slice
 * Main Monorepo Entrypoint & Public API Barrel
 *
 * Exposes domain records, ZATCA TLV & VAT mathematical engines,
 * database and mock ports, reversible domain tools, tool registry, and runtime factory.
 */

// 1. Domain Types and Contracts
export type {
  Role,
  CustomerStatus,
  InvoiceStatus,
  CustomerRecord,
  InvoiceRecord,
  AuditLedgerRecord,
  AuditSummary,
  ZatcaTlvInput,
} from './types.ts';

// 2. ZATCA VAT & Currency Math Engine
export {
  SAUDI_VAT_RATE,
  SAUDI_VAT_REGEX,
  isValidSaudiVatNumber,
  assertValidSaudiVatNumber,
  computeVatHalalas,
  computeTotalWithVatHalalas,
  formatHalalasToSar,
  parseSarToHalalas,
} from './zatca/vat.ts';

// 3. ZATCA Phase-2 Tag 1..5 TLV QR Encoder & Decoder
export {
  ZatcaTlvTag,
  encodeTlvTag,
  encodeZatcaPhase2Tlv,
  decodeZatcaPhase2Tlv,
  parseZatcaTlvInvoice,
  type DecodedZatcaInvoice,
} from './zatca/tlv.ts';

// 4. Ports & Storage (SQLite WAL + In-Memory Mocks)
export type {
  CustomerRepoPort,
  InvoiceRepoPort,
  AuditLedgerPort,
  SlicePorts,
} from './ports/interfaces.ts';

export {
  MockCustomerRepo,
  MockInvoiceRepo,
  MockAuditLedger,
  MockSlicePorts,
  createMockPorts,
} from './ports/mock.ts';

export {
  SqliteSliceRepository,
  type SqliteSliceRepositoryOptions,
} from './ports/sqlite.ts';

// 5. Domain Tools (Mutating, Reversible, Read-Only)
export {
  customerRegisterTool,
  CustomerRegisterInputSchema,
  CustomerRegisterOutputSchema,
  type CustomerRegisterInput,
  type CustomerRegisterOutput,
} from './tools/customer-register.ts';

export {
  customerLookupTool,
  CustomerLookupInputSchema,
  CustomerLookupOutputSchema,
  type CustomerLookupInput,
  type CustomerLookupOutput,
} from './tools/customer-lookup.ts';

export {
  invoiceIssueTool,
  InvoiceLineItemSchema,
  InvoiceIssueInputSchema,
  InvoiceIssueOutputSchema,
  type InvoiceLineItem,
  type InvoiceIssueInput,
  type InvoiceIssueOutput,
} from './tools/invoice-issue.ts';

export {
  invoiceDiscountTool,
  InvoiceDiscountInputSchema,
  InvoiceDiscountOutputSchema,
  type InvoiceDiscountInput,
  type InvoiceDiscountOutput,
  type InvoiceDiscountUndoPayload,
} from './tools/invoice-discount.ts';

export {
  ledgerAuditTool,
  LedgerAuditInputSchema,
  LedgerAuditOutputSchema,
  type LedgerAuditInput,
  type LedgerAuditOutput,
} from './tools/ledger-audit.ts';

// 6. Registry & Runtime Factory
export {
  ZATCA_DOMAIN_TOOLS,
  ZATCA_DOMAIN_TOOLS_TUPLE,
  createZatcaRegistry,
  createZatcaRuntime,
  type ZatcaToolMap,
  type ZatcaRuntimeOptions,
} from './registry.ts';

// 7. Multi-Surface Server Adapters (REST/OpenAPI, MCP, 70/20/10 Human Auto-UI, Unified)
export {
  BANNED_HOST_PORTS,
  createZatcaHttpApp,
  startZatcaHttpServer,
  type ZatcaHttpServerOptions,
  type ZatcaHttpServerInstance,
  type ZatcaHttpAppOptions,
} from './server/http.ts';

export {
  createZatcaMcpServer,
  type ZatcaMcpServerOptions,
  type ZatcaMcpServerInstance,
} from './server/mcp.ts';

export {
  generateDashboardHtml,
  createZatcaUiApp,
  mountUiRoutes,
  type ZatcaUiServerOptions,
} from './server/ui.ts';

export {
  startZatcaUnifiedServer,
  type ZatcaUnifiedServerOptions,
  type ZatcaUnifiedServerInstance,
} from './server/unified.ts';

// 8. Scale 2 Resident J-Agent UDS Surface
export {
  createZatcaJAgentServer,
  startZatcaJAgentServer,
  type ZatcaJAgentServerOptions,
  type ZatcaJAgentServerInstance,
} from './server/j-agent.ts';


