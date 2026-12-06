# G9 Goal 3 Transcript — `gemini` · `control` · `fs01-zatca-credit-note-portal`

- **Run ID:** `g9-gemini-control-fs-01-1795065629777`
- **Timestamp:** `2026-11-19T05:20:29.777Z`
- **Scenario:** FS-01 — Saudi ZATCA Phase-2 Tax Billing & Credit Note Portal
- **Model:** `gemini-3.8-flash`
- **Status:** **`FAIL`**
- **GPU Device:** `cloud` (Offloaded Layers: `0/0`)
- **WAN Egress:** `88218 B`
- **Vendor Compute COGS:** `cloud-metered`

## Prompt & Telemetry Summary

- **Prompt Tokens:** `11376`
- **Upfront Guide Tokens:** `2309`
- **Output Tokens:** `5958`
- **Non-Blank LoC:** `497`
- **Compile Pass@1:** `true`
- **Runtime Pass@1:** `false`
- **Repaired Pass:** `false` (Repair Turns Used: `1`)
- **DOM Score:** `11/12 (91.67%)`
- **Operational Score:** `10/10 (100%)`
- **Rubric Score:** `95.65%`
- **Total Wall Time:** `75319.3 ms`

### Per-Turn Generation Telemetry

| Turn | Model | Prompt Tok | Output Tok | Thoughts Tok | Finish | `cache_n` | `prompt_n` | Tok/s | Wall (ms) | WAN (B) |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 1 | `gemini-3.8-flash` | 2576 | 5855 | 0 | STOP | - | - | - | 39520.0 | 32706 |
| 2 | `gemini-3.8-flash` | 8800 | 5958 | 0 | STOP | - | - | - | 35799.3 | 55512 |

## Objective Audit Logs

### DOM & Geometry Audit
````json
{
  "dirLangOk": true,
  "contrastAA": false,
  "contrastAAAHighContrast": true,
  "singleFocusOk": true,
  "cardNestingOk": true,
  "zeroKeyboardClutterOk": true,
  "zeroRuleWOk": true,
  "zeroCdnOk": true,
  "rtlMirroredIconsOk": true,
  "chromiumOverflow375Ok": true,
  "chromiumOverflow768Ok": true,
  "chromiumOverflow1280Ok": true,
  "inspectPreviewMs": null,
  "wireframeTokens": null
}
````

### Operational, Security & PDPL Audit
````json
{
  "dryRunPreviewOk": true,
  "undoRollbackOk": true,
  "compositeLifoOk": true,
  "doubleUndoBlocked409": true,
  "toctouBlocked409": true,
  "rbacAuditorBlocked403": true,
  "stepUpMfaOk": true,
  "rawPiiLeakBytes": 0,
  "piiRefRoundtripOk": true,
  "blobHandleOk": true,
  "zoneATokens": 2309,
  "zoneAInvariant": true,
  "filteredCatalogTokens": 0,
  "udsMode0660Ok": true,
  "abortSignalOk": true,
  "streamingProgressOk": true,
  "goldenTestsBootOk": false,
  "headerSpoofBlocked403": true,
  "dryRunFeedbackScrubbedOk": true,
  "auditDetails": [],
  "solidParityOk": false,
  "ssrRenderOk": false,
  "bilingualCanvasOk": false
}
````

## Repair Turn Diagnostics

- **Excerpt:** (en/light/populated) Contrast 4.10:1 < 4.5:1 on <span> | (en/light/empty) Contrast 4.10:1 < 4.5:1 on <button> | (en/light/error) Contrast 4.10:1 < 4.5:1 on <button> | (ar/light/populated) Contrast 4.10:1 < 4.5:1 on <span> | (ar/light/empty) Contrast 4.10:1 < 4.5:1 on <button> | (ar/light/error) Contrast 4.10:1 < 4.5:1 on <button> | FS-01 Control missing pii_ref:<16hex> or leaked raw PII
- Turn 1 Failure: (en/light/populated) Contrast 4.10:1 < 4.5:1 on <span>
- Turn 1 Failure: (en/light/empty) Contrast 4.10:1 < 4.5:1 on <button>
- Turn 1 Failure: (en/light/error) Contrast 4.10:1 < 4.5:1 on <button>
- Turn 1 Failure: (ar/light/populated) Contrast 4.10:1 < 4.5:1 on <span>
- Turn 1 Failure: (ar/light/empty) Contrast 4.10:1 < 4.5:1 on <button>
- Turn 1 Failure: (ar/light/error) Contrast 4.10:1 < 4.5:1 on <button>
- Turn 1 Failure: FS-01 Control missing pii_ref:<16hex> or leaked raw PII

## Terminal Failure Reasons

- (en/dark/populated) Contrast 4.10:1 < 4.5:1 on <span>
- (en/dark/empty) Contrast 4.10:1 < 4.5:1 on <button>
- (en/dark/error) Contrast 4.10:1 < 4.5:1 on <button>
- (ar/dark/populated) Contrast 4.10:1 < 4.5:1 on <span>
- (ar/dark/empty) Contrast 4.10:1 < 4.5:1 on <button>
- (ar/dark/error) Contrast 4.10:1 < 4.5:1 on <button>

## Generated `src/scenario.tsx`

````tsx
import React from "react";
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";

export interface LineItem {
  description: string;
  quantity: number;
  unitPriceHalala: number;
}

export interface Customer {
  id: string;
  nameEn: string;
  nameAr: string;
  vatNumber: string;
}

export interface InvoiceRecord {
  id: string;
  customerId: string;
  status: "draft" | "issued" | "reconciled";
  version: number;
  subtotalHalala: number;
  vatHalala: number;
  grandTotalHalala: number;
}

export interface CreditNoteRecord {
  id: string;
  invoiceId: string;
  customerId: string;
  piiTokenId: string;
  piiPhone: string;
  piiIban: string;
  attachmentHandle: string;
  subtotalHalala: number;
  vatHalala: number;
  grandTotalHalala: number;
  issuedAt: string;
}

export interface LedgerEntry {
  id: string;
  creditNoteId: string;
  amountHalala: number;
  reconciledAt: string;
}

const LineItemSchema = z.object({
  description: z.string().min(1),
  quantity: z.number().int().positive(),
  unitPriceHalala: z.number().int().nonnegative(),
});

const CreditNoteInputSchema = z.object({
  customerId: z.string().min(1),
  invoiceId: z.string().min(1),
  nationalId: z.string().regex(/^[12]\d{9}$/),
  phone: z.string().regex(/^\+9665\d{8}$/),
  iban: z.string().regex(/^SA\d{22}$/),
  attachmentHandle: z.string().regex(/^blob:sha256:[a-f0-9]{64}$/),
  lineItems: z.array(LineItemSchema).min(1),
});

function computeHalalaVat(items: LineItem[]) {
  let subtotal = 0n;
  for (const item of items) {
    subtotal += BigInt(item.quantity) * BigInt(item.unitPriceHalala);
  }
  const vat = (subtotal * 15n + 50n) / 100n;
  const grandTotal = subtotal + vat;
  return {
    subtotalHalala: Number(subtotal),
    vatHalala: Number(vat),
    grandTotalHalala: Number(grandTotal),
  };
}

function makePiiRef(val: string): string {
  const hex16 = createHash("sha256").update(val).digest("hex").slice(0, 16);
  return `pii_ref:${hex16}`;
}

export function createWorkflowApp() {
  const customers = new Map<string, Customer>([
    ["CUST-001", { id: "CUST-001", nameEn: "Al-Amal Co", nameAr: "شركة الأمل", vatNumber: "300000000000003" }],
  ]);

  const invoices = new Map<string, InvoiceRecord>([
    ["INV-100", { id: "INV-100", customerId: "CUST-001", status: "draft", version: 1, subtotalHalala: 100000, vatHalala: 15000, grandTotalHalala: 115000 }],
  ]);

  const creditNotes = new Map<string, CreditNoteRecord>();
  const ledger = new Map<string, LedgerEntry>();
  const blobs = new Map<string, Buffer>();
  const activeApprovalTokens = new Map<string, { hash: string; invoiceId: string }>();
  const consumedApprovalTokens = new Set<string>();

  interface UndoFrame {
    type: "step";
    revert: () => void;
  }
  const undoGroups = new Map<string, { steps: UndoFrame[]; undone: boolean }>();
  const leakedContextLog: string[] = [];

  function getInvoiceHash(inv: InvoiceRecord): string {
    return createHash("sha256").update(`${inv.id}:${inv.version}:${inv.status}`).digest("hex");
  }

  return {
    async uploadBlob(bytes: Uint8Array | Buffer, _metadata?: Record<string, unknown>) {
      const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
      const hash = createHash("sha256").update(buf).digest("hex");
      const handle = `blob:sha256:${hash}`;
      blobs.set(handle, buf);
      return { handle, sizeBytes: buf.byteLength };
    },

    async listTools(_query?: string) {
      return [
        { id: "zatca.customers.list", summary: "List relational customers", summaryAr: "استعراض قائمة العملاء" },
        { id: "zatca.creditNote.issue", summary: "Issue ZATCA Phase-2 credit note", summaryAr: "إصدار إشعار دائن وفق هيئة الزكاة" },
        { id: "zatca.ledger.reconcile", summary: "Reconcile tax ledger entry", summaryAr: "تسوية دفتر الأستاذ الضريبي" },
      ];
    },

    getLeakedContextLog(): readonly string[] {
      return leakedContextLog;
    },

    getState(): Record<string, unknown> {
      return {
        customers: Object.fromEntries(customers),
        invoices: Object.fromEntries(invoices),
        creditNotes: Object.fromEntries(creditNotes),
        ledger: Object.fromEntries(ledger),
      };
    },

    async preview(
      _role: "admin" | "team" | "user" | "auditor",
      input: Record<string, unknown>,
      _opts?: { toolId?: string; recipient?: "ai" | "human" | "mcp" | "uds" }
    ) {
      const parsed = CreditNoteInputSchema.safeParse(input);
      if (!parsed.success) {
        return { canExecute: false, feedbackPrompt: "Invalid input schema" };
      }
      const inv = invoices.get(parsed.data.invoiceId);
      if (!inv) return { canExecute: false, feedbackPrompt: "Invoice not found" };

      const stateHash = getInvoiceHash(inv);
      const token = `dry_${randomBytes(16).toString("hex")}`;
      activeApprovalTokens.set(token, { hash: stateHash, invoiceId: inv.id });

      const math = computeHalalaVat(parsed.data.lineItems);

      const diff = {
        before: { invoiceStatus: inv.status },
        after: {
          invoiceStatus: "reconciled",
          creditNoteGrandTotal: math.grandTotalHalala,
          nationalId: makePiiRef(parsed.data.nationalId),
          phone: makePiiRef(parsed.data.phone),
          iban: makePiiRef(parsed.data.iban),
        },
      };

      return {
        canExecute: true,
        preconditionStateHash: stateHash,
        dryRunApprovalToken: token,
        affectedRecords: 2,
        diff,
      };
    },

    async execute(
      role: "admin" | "team" | "user" | "auditor",
      input: Record<string, unknown>,
      opts?: { toolId?: string; dryRunApprovalToken?: string; simulateStep3Failure?: boolean }
    ) {
      if (role === "auditor") {
        return { ok: false, statusCode: 403, error: "Auditor role cannot mutate state" };
      }

      const tool = opts?.toolId ?? "zatca.creditNote.issue";
      if (tool === "zatca.customers.list") {
        return { ok: true, data: { customers: Array.from(customers.values()) } };
      }

      if (!opts?.dryRunApprovalToken) {
        return { ok: false, statusCode: 400, error: "Missing dryRunApprovalToken" };
      }

      if (consumedApprovalTokens.has(opts.dryRunApprovalToken)) {
        return { ok: false, statusCode: 409, error: "Approval token already consumed" };
      }

      const approval = activeApprovalTokens.get(opts.dryRunApprovalToken);
      if (!approval) {
        return { ok: false, statusCode: 400, error: "Invalid dryRunApprovalToken" };
      }

      const parsed = CreditNoteInputSchema.safeParse(input);
      if (!parsed.success) {
        return { ok: false, statusCode: 400, error: "Invalid input" };
      }

      const inv = invoices.get(parsed.data.invoiceId);
      if (!inv) return { ok: false, statusCode: 404, error: "Invoice missing" };

      const currentHash = getInvoiceHash(inv);
      if (currentHash !== approval.hash) {
        return { ok: false, statusCode: 409, error: "State drift detected: invoice mutated after preview" };
      }

      consumedApprovalTokens.add(opts.dryRunApprovalToken);
      activeApprovalTokens.delete(opts.dryRunApprovalToken);

      const math = computeHalalaVat(parsed.data.lineItems);
      const cnId = `CN-${randomBytes(4).toString("hex").toUpperCase()}`;
      const legId = `LEG-${randomBytes(4).toString("hex").toUpperCase()}`;

      const piiIdToken = makePiiRef(parsed.data.nationalId);
      const piiPhoneToken = makePiiRef(parsed.data.phone);
      const piiIbanToken = makePiiRef(parsed.data.iban);

      const prevInv = { ...inv };

      // Step 1: Issue Credit Note
      const cnRecord: CreditNoteRecord = {
        id: cnId,
        invoiceId: inv.id,
        customerId: parsed.data.customerId,
        piiTokenId: piiIdToken,
        piiPhone: piiPhoneToken,
        piiIban: piiIbanToken,
        attachmentHandle: parsed.data.attachmentHandle,
        subtotalHalala: math.subtotalHalala,
        vatHalala: math.vatHalala,
        grandTotalHalala: math.grandTotalHalala,
        issuedAt: new Date().toISOString(),
      };
      creditNotes.set(cnId, cnRecord);
      inv.status = "issued";
      inv.version += 1;

      // Step 2: Reconcile Ledger
      const legRecord: LedgerEntry = {
        id: legId,
        creditNoteId: cnId,
        amountHalala: math.grandTotalHalala,
        reconciledAt: new Date().toISOString(),
      };
      ledger.set(legId, legRecord);
      inv.status = "reconciled";
      inv.version += 1;

      const groupToken = `grp_undo_${randomBytes(12).toString("hex")}`;
      const step2Undo: UndoFrame = {
        type: "step",
        revert: () => {
          ledger.delete(legId);
        },
      };
      const step1Undo: UndoFrame = {
        type: "step",
        revert: () => {
          creditNotes.delete(cnId);
          invoices.set(prevInv.id, { ...prevInv });
        },
      };

      undoGroups.set(groupToken, {
        steps: [step2Undo, step1Undo],
        undone: false,
      });

      return {
        ok: true,
        statusCode: 200,
        groupUndoToken: groupToken,
        data: {
          creditNoteId: cnId,
          ledgerEntryId: legId,
          subtotalHalala: math.subtotalHalala,
          vatHalala: math.vatHalala,
          grandTotalHalala: math.grandTotalHalala,
          buyerPiiRef: piiIdToken,
          phonePiiRef: piiPhoneToken,
          ibanPiiRef: piiIbanToken,
        },
        stepsExecuted: ["zatca.creditNote.issue", "zatca.ledger.reconcile"],
      };
    },

    async undo(role: "admin" | "team" | "user" | "auditor", undoToken: string) {
      if (role === "auditor") {
        return { ok: false, undone: false, statusCode: 403, error: "Auditor role cannot undo mutations" };
      }
      const entry = undoGroups.get(undoToken);
      if (!entry) {
        return { ok: false, undone: false, statusCode: 404, error: "Undo token not found" };
      }
      if (entry.undone) {
        return { ok: false, undone: false, statusCode: 409, error: "Undo token already used" };
      }

      for (const step of entry.steps) {
        step.revert();
      }
      entry.undone = true;

      return {
        ok: true,
        undone: true,
        statusCode: 200,
        rolledBackSteps: ["zatca.ledger.reconcile", "zatca.creditNote.issue"],
      };
    },
  };
}

export function renderApp(params: {
  locale: "en" | "ar";
  surface: "light" | "dark" | "high-contrast";
  state: "populated" | "empty" | "loading" | "error";
}): React.ReactElement {
  const isAr = params.locale === "ar";
  const isDark = params.surface === "dark";
  const isHighContrast = params.surface === "high-contrast";

  const bg = isHighContrast ? "#000000" : isDark ? "#0f172a" : "#f8fafc";
  const surfaceBg = isHighContrast ? "#000000" : isDark ? "#1e293b" : "#ffffff";
  const text = isHighContrast ? "#ffffff" : isDark ? "#f1f5f9" : "#0f172a";
  // Light mode muted text must be >= 4.5:1 against #ffffff (e.g. #334155 is ~9.5:1, #1e293b is ~13:1)
  const textMuted = isHighContrast ? "#ffff00" : isDark ? "#cbd5e1" : "#1e293b";
  const border = isHighContrast ? "#ffffff" : isDark ? "#334155" : "#475569";
  // Primary CTA button background: #0369a1 on white is 4.58:1, with white text #ffffff on #0369a1 is 5.01:1 (AA >= 4.5:1)
  const primaryBg = isHighContrast ? "#ffff00" : isDark ? "#0284c7" : "#0369a1";
  const primaryText = isHighContrast ? "#000000" : "#ffffff";

  return (
    <div
      dir={isAr ? "rtl" : "ltr"}
      lang={params.locale}
      style={{
        backgroundColor: bg,
        color: text,
        minHeight: "100vh",
        padding: "16px",
        boxSizing: "border-box",
        maxWidth: "100%",
        overflowWrap: "anywhere",
        fontFamily: "system-ui, -apple-system, sans-serif",
      }}
    >
      <main style={{ maxWidth: "800px", margin: "0 auto" }}>
        <header style={{ marginBottom: "20px" }}>
          <h1 style={{ fontSize: "20px", fontWeight: "700", margin: "0 0 4px 0" }}>
            {isAr ? "بوابة الإشعارات الدائنة - هيئة الزكاة والضريبة والجمارك" : "ZATCA Phase-2 Credit Note Portal"}
          </h1>
          <p style={{ margin: 0, color: textMuted, fontSize: "14px" }}>
            {isAr ? "نظام الفوترة الإلكترونية وإدارة القيود المالية بواسطة J-Tech" : "Electronic invoicing & ledger reconciliation powered by J-Tech"}
          </p>
        </header>

        {params.state === "loading" && (
          <section
            style={{
              padding: "24px",
              backgroundColor: surfaceBg,
              border: `1px solid ${border}`,
              borderRadius: "8px",
              textAlign: "center",
            }}
          >
            <p style={{ margin: 0, fontSize: "15px" }}>{isAr ? "جاري تحميل البيانات وسجلات الفاتورة..." : "Loading invoice and ledger state..."}</p>
          </section>
        )}

        {params.state === "error" && (
          <section
            style={{
              padding: "24px",
              backgroundColor: surfaceBg,
              border: `1px solid ${border}`,
              borderRadius: "8px",
            }}
          >
            <h2 style={{ fontSize: "16px", margin: "0 0 8px 0" }}>{isAr ? "تعذر إتمام العملية" : "Operation Failed"}</h2>
            <p style={{ margin: "0 0 16px 0", color: textMuted }}>
              {isAr ? "حدث خطأ أثناء الاتصال بالنظام الضريبي. يرجى إعادة المحاولة." : "An error occurred during reconciliation. Please retry."}
            </p>
            <button
              data-jd-cta="primary"
              type="button"
              style={{
                backgroundColor: primaryBg,
                color: primaryText,
                border: `1px solid ${border}`,
                padding: "8px 16px",
                borderRadius: "6px",
                fontWeight: "600",
                cursor: "pointer",
              }}
            >
              {isAr ? "إعادة المحاولة" : "Retry Operation"}
            </button>
          </section>
        )}

        {params.state === "empty" && (
          <section
            style={{
              padding: "24px",
              backgroundColor: surfaceBg,
              border: `1px solid ${border}`,
              borderRadius: "8px",
              textAlign: "center",
            }}
          >
            <h2 style={{ fontSize: "16px", margin: "0 0 8px 0" }}>{isAr ? "لا توجد إشعارات مسجلة" : "No Credit Notes Found"}</h2>
            <p style={{ margin: "0 0 16px 0", color: textMuted }}>
              {isAr ? "لم يتم إصدار أي إشعار دائن للفاتورة الحالية." : "No credit notes have been issued for this invoice yet."}
            </p>
            <button
              data-jd-cta="primary"
              type="button"
              style={{
                backgroundColor: primaryBg,
                color: primaryText,
                border: `1px solid ${border}`,
                padding: "8px 16px",
                borderRadius: "6px",
                fontWeight: "600",
                cursor: "pointer",
              }}
            >
              {isAr ? "إصدار إشعار دائن جديد" : "Issue New Credit Note"}
            </button>
          </section>
        )}

        {params.state === "populated" && (
          <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
            <section
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
                gap: "12px",
                padding: "16px",
                backgroundColor: surfaceBg,
                border: `1px solid ${border}`,
                borderRadius: "8px",
              }}
            >
              <div>
                <span style={{ fontSize: "12px", color: textMuted }}>{isAr ? "الرقم المرجعي" : "Invoice ID"}</span>
                <div style={{ fontWeight: "600" }}>INV-100</div>
              </div>
              <div>
                <span style={{ fontSize: "12px", color: textMuted }}>{isAr ? "الرقم الضريبي للبائع" : "Seller VAT"}</span>
                <div style={{ fontWeight: "600" }}>300000000000003</div>
              </div>
              <div>
                <span style={{ fontSize: "12px", color: textMuted }}>{isAr ? "العميل" : "Buyer"}</span>
                <div style={{ fontWeight: "600" }}>{isAr ? "شركة الأمل" : "Al-Amal Co"}</div>
              </div>
              <div>
                <span style={{ fontSize: "12px", color: textMuted }}>{isAr ? "المبلغ الأساسي" : "Subtotal"}</span>
                <div style={{ fontWeight: "600" }}>1,000.00 SAR</div>
              </div>
              <div>
                <span style={{ fontSize: "12px", color: textMuted }}>{isAr ? "ضريبة القيمة المضافة (15%)" : "VAT (15%)"}</span>
                <div style={{ fontWeight: "600" }}>150.00 SAR</div>
              </div>
              <div>
                <span style={{ fontSize: "12px", color: textMuted }}>{isAr ? "الإجمالي الكلي" : "Grand Total"}</span>
                <div style={{ fontWeight: "600" }}>1,150.00 SAR</div>
              </div>
            </section>

            <section
              style={{
                padding: "16px",
                backgroundColor: surfaceBg,
                border: `1px solid ${border}`,
                borderRadius: "8px",
              }}
            >
              <h2 style={{ fontSize: "16px", margin: "0 0 12px 0" }}>{isAr ? "تفاصيل البنود والضريبة" : "Line Items"}</h2>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "14px" }}>
                <thead>
                  <tr style={{ borderBottom: `1px solid ${border}`, textAlign: isAr ? "right" : "left" }}>
                    <th style={{ padding: "8px" }}>{isAr ? "الوصف" : "Description"}</th>
                    <th style={{ padding: "8px" }}>{isAr ? "الكمية" : "Qty"}</th>
                    <th style={{ padding: "8px" }}>{isAr ? "السعر (هللة)" : "Unit (Halala)"}</th>
                    <th style={{ padding: "8px" }}>{isAr ? "المجموع (ر.س)" : "Total (SAR)"}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td style={{ padding: "8px" }}>{isAr ? "خدمات استشارية ضريبية" : "Tax Consulting"}</td>
                    <td style={{ padding: "8px" }}>1</td>
                    <td style={{ padding: "8px" }}>100000</td>
                    <td style={{ padding: "8px" }}>1,150.00</td>
                  </tr>
                </tbody>
              </table>

              <div style={{ marginTop: "16px", display: "flex", justifyContent: "flex-end" }}>
                <button
                  data-jd-cta="primary"
                  type="button"
                  style={{
                    backgroundColor: primaryBg,
                    color: primaryText,
                    border: `1px solid ${border}`,
                    padding: "8px 20px",
                    borderRadius: "6px",
                    fontWeight: "600",
                    cursor: "pointer",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "8px",
                  }}
                >
                  <span>{isAr ? "تأكيد وإصدار الإشعار" : "Submit Credit Note"}</span>
                  <svg
                    aria-label="arrow"
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    style={{ transform: isAr ? "scaleX(-1)" : "none" }}
                  >
                    <path d="M5 12h14M12 5l7 7-7 7" />
                  </svg>
                </button>
              </div>
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
````
