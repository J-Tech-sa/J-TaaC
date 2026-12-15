# ZATCA Phase-2 Invoice Slice (`@j-tech-sa/example-zatca-invoice-slice`)

Complete reference application demonstrating **`J-TaaC`** across **REST + OpenAPI 3.1**, **Model Context Protocol (MCP)**, **70/20/10 Human Auto-UI**, and **Mode `0660` UDS** (`J-Agent` ready) from a single set of `5` domain tool contracts backed by SQLite WAL storage and deterministic mock ports.

---

## 1. Domain Tools (`5` Tools)

| Tool ID | Mutates | Min Role | Preview & Undo Behavior | Summary |
| :--- | :---: | :---: | :--- | :--- |
| **`customer.register`** | Yes | `team` | `requireDryRunBeforeExecute: true`; undo deletes or marks record reversed | Registers a Saudi individual or commercial customer with PDPL-protected PII fields (`name`, `nationalId`, `iban`, `phone`, `email`). |
| **`customer.lookup`** | No | `auditor` | Read-only (`dryRun` / `undo` not required) | Looks up a customer by `id` or 10-digit `nationalId` (`1`/`2` prefix), masking PII for `'human'` UI and tokenizing for `'ai'`/`'mcp'`/`'uds'`. |
| **`invoice.issueZatca`** | Yes | `team` | `requireDryRunBeforeExecute: true`; compensating undo marks invoice `'VOIDED'` | Validates optional `lineItems` totals against `subtotalHalalas`, computes 15% VAT in integer Halalas, and encodes a ZATCA Phase-2 TLV QR payload returned as a content-addressed `blob:sha256:<64hex>` handle (`zatcaTlvBlob`). |
| **`invoice.applyDiscount`** | Yes | `team` | `requireDryRunBeforeExecute: true`; undo restores prior financial totals and TLV QR | Applies a commercial discount (`discountHalalas < subtotalHalalas`) to a non-voided invoice and recalculates 15% VAT and TLV QR. |
| **`ledger.exportAuditSummary`** | No | `auditor` | Read-only (`dryRun` / `undo` not required) | Exports aggregate gross revenue, collected 15% VAT (excluding voided invoices), active/discounted/voided counts, and customer totals. |

---

## 2. ZATCA Phase-2 Tags `1..9` TLV QR & Integer Halalas Math

- **Tag-Length-Value QR Encoding ([`src/zatca/tlv.ts`](./src/zatca/tlv.ts)):** `ZatcaTlvTag` defines ZATCA QR tag constants **`1..9`**:
  - Tags `1..5` (required): Seller Name (`1`), 15-digit Saudi VAT Registration Number (`2`, validated against `/^[3][0-9]{13}[3]$/`), ISO 8601 Invoice Timestamp (`3`), Invoice Total with VAT in SAR (`4`), and Total VAT Amount in SAR (`5`).
  - Tags `6..9` (Phase-2 cryptographic tags): SHA-256 Invoice Hash (`6`), ECDSA P-256 (`prime256v1`) Digital Signature (`7`), ECDSA SPKI DER Public Key (`8`), and Cryptographic Stamp Identifier (`9`).
  - `createZatcaPhase2CryptoTags()` and `encodeSignedZatcaInvoiceTlv()` sign canonical invoice payloads to emit full Phase-2 Tags `1..9` Base64 TLV QR buffers (`[Tag(1B)][Length(1B)][Value]`, `<= 255` bytes per tag), while `decodeZatcaPhase2TlvBytes()` / `parseZatcaTlvInvoice()` preserve raw binary `Uint8Array` octets on cryptographic tags alongside UTF-8 string decoding (`decodeZatcaPhase2Tlv()`).
- **Exact Integer Halalas Arithmetic ([`src/zatca/vat.ts`](./src/zatca/vat.ts)):** Every monetary value is stored and computed in integer Halalas (`1 SAR = 100 Halalas`) using `BigInt` half-up rounding (`(BigInt(integerSubtotal) * 15n + 50n) / 100n` in `computeVatHalalas()`), preventing IEEE-754 floating-point drift across line items, discounts, and 15% VAT calculations.

---

## 3. Saudi PDPL Article 29 PII Masking & Tokenization

Customer fields (`name`, `nationalId`, `iban`, `phone`, `email`) and invoice `customerNationalId` are wrapped with `pii()` metadata (alongside dry-run summary helpers in [`src/zatca/mask.ts`](./src/zatca/mask.ts)):

- **`'human'` surfaces (UI / authenticated operator sessions):** Receive deterministic masked display strings (`1******890`, `SA03****************7519`, masked name/email/phone) for safe screen presentation.
- **`'ai'`, `'mcp'`, and `'uds'` surfaces:** Receive opaque, session-bound, tenant-partitioned `pii_ref:<16hex>` handles (`0.0 B` raw PII leaked into prompts, MCP `CallToolResult` frames, thrown error messages, or SQLite WAL undo logs) that detokenize strictly in process RAM during multi-step tool execution.

---

## 4. Running the Unified Server

From the repository root on a fresh clone, install dependencies and build workspace packages (`pnpm install --frozen-lockfile --ignore-scripts && pnpm build`), then start the unified multi-surface server (`REST/OpenAPI`, `MCP`, and `/ui` dashboard) on an ephemeral loopback port:

```bash
pnpm install --frozen-lockfile --ignore-scripts && pnpm build && pnpm --filter @j-tech-sa/example-zatca-invoice-slice start
```

Optional environment variables:

- `HOST` (default: `127.0.0.1`)
- `PORT` (default: `0` — kernel-assigned ephemeral port; banned workstation ports are rejected)
- `ZATCA_DB_PATH` (default: `:memory:` — set a file path such as `./zatca-slice.sqlite` for persistent SQLite WAL storage)

The process logs a single JSON line containing `url`, `uiUrl` (`/ui`, also mounted at `/` and `/dashboard`), `apiUrl` (`/taac`), `openApiUrl` (`/taac/openapi.json`), and `catalogUrl` (`/taac/catalog`), and shuts down cleanly on `SIGINT` / `SIGTERM`.

### `/ui` Same-Origin Dev Cookie vs. Fail-Closed Production `contextFactory`

- **Default same-origin `/ui` dev cookie (`taac_ui_session`):** When `startZatcaUnifiedServer()` (`src/server/unified.ts`) runs without an explicit `httpContextFactory` (and `enableUiSessionAuth !== false`), `GET /`, `GET /ui`, and `GET /dashboard` issue an `HttpOnly; SameSite=Lax; Path=/` session cookie (`taac_ui_session`) signed with `HMAC-SHA256` (`systemSecret`) and bound to a per-server boot nonce (`uiSessionNonce`) and `uiSessionRole` (`'admin'` if `defaultCallerRole === 'admin'`, otherwise `'team'`).
- **Same-origin enforcement without header spoofing:** The `/ui` dashboard issues same-origin `fetch('/taac/...')` JSON requests without sending `x-caller-*` claim headers (`allowUnverifiedClaimsForDev` remains `false`). The dev cookie resolver rejects `Sec-Fetch-Site: cross-site` and cross-origin `Origin` headers, and unauthenticated API calls without a valid `taac_ui_session` cookie fall back to `defaultCallerRole: 'user'` (or fail closed with `403 ERR_RBAC_DENIED` on spoofed headers/body claims).
- **Fail-closed production `contextFactory`:** Supplying `httpContextFactory` automatically disables the built-in `/ui` dev cookie (`uiSessionAuthEnabled = false`). In production, never enable `allowUnverifiedClaimsForDev: true` or ship the example dev cookie; always pass authoritative `httpContextFactory` and `mcpContextFactory` callbacks that verify signed Bearer JWTs / HMAC tokens or server-side `HttpOnly` session cookies and throw `TaacError.rbacDenied(...)` (`403 ERR_RBAC_DENIED`) whenever credentials are missing or invalid (see `test/http-surface.test.ts` and `test/mcp-surface.test.ts`).

---

## 5. Running Tests & Typechecks

Run the complete ZATCA reference slice suite (domain tools, SQLite WAL ports, ZATCA TLV math, HTTP, MCP, Happy-DOM UI, UDS, and adversarial concurrency checks):

```bash
pnpm --filter @j-tech-sa/example-zatca-invoice-slice typecheck
pnpm --filter @j-tech-sa/example-zatca-invoice-slice build
pnpm --filter @j-tech-sa/example-zatca-invoice-slice test
```
