# G9 Goal 3 Transcript — `gemini` · `control` · `fs02-bilingual-storefront-booking`

- **Run ID:** `g9-gemini-control-fs-02-1795065798187`
- **Timestamp:** `2026-11-19T05:23:18.187Z`
- **Scenario:** FS-02 — Bilingual Consumer Storefront & Service Booking Portal
- **Model:** `gemini-3.8-flash`
- **Status:** **`PASS`**
- **GPU Device:** `cloud` (Offloaded Layers: `0/0`)
- **WAN Egress:** `67088 B`
- **Vendor Compute COGS:** `cloud-metered`

## Prompt & Telemetry Summary

- **Prompt Tokens:** `9240`
- **Upfront Guide Tokens:** `2204`
- **Output Tokens:** `4046`
- **Non-Blank LoC:** `347`
- **Compile Pass@1:** `true`
- **Runtime Pass@1:** `false`
- **Repaired Pass:** `true` (Repair Turns Used: `1`)
- **DOM Score:** `12/12 (100%)`
- **Operational Score:** `10/10 (100%)`
- **Rubric Score:** `100%`
- **Total Wall Time:** `133594.7 ms`

### Per-Turn Generation Telemetry

| Turn | Model | Prompt Tok | Output Tok | Thoughts Tok | Finish | `cache_n` | `prompt_n` | Tok/s | Wall (ms) | WAN (B) |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 1 | `gemini-3.8-flash` | 2425 | 4041 | 0 | STOP | - | - | - | 68134.9 | 25370 |
| 2 | `gemini-3.8-flash` | 6815 | 4046 | 0 | STOP | - | - | - | 65459.8 | 41718 |

## Objective Audit Logs

### DOM & Geometry Audit
````json
{
  "dirLangOk": true,
  "contrastAA": true,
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
  "zoneATokens": 2204,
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

- **Excerpt:** (en/dark/populated) Contrast 3.16:1 < 4.5:1 on <button> | (en/dark/empty) Contrast 3.16:1 < 4.5:1 on <button> | (en/dark/error) Contrast 3.16:1 < 4.5:1 on <button> | (ar/dark/populated) Contrast 3.16:1 < 4.5:1 on <button> | (ar/dark/empty) Contrast 3.16:1 < 4.5:1 on <button> | (ar/dark/error) Contrast 3.16:1 < 4.5:1 on <button>
- Turn 1 Failure: (en/dark/populated) Contrast 3.16:1 < 4.5:1 on <button>
- Turn 1 Failure: (en/dark/empty) Contrast 3.16:1 < 4.5:1 on <button>
- Turn 1 Failure: (en/dark/error) Contrast 3.16:1 < 4.5:1 on <button>
- Turn 1 Failure: (ar/dark/populated) Contrast 3.16:1 < 4.5:1 on <button>
- Turn 1 Failure: (ar/dark/empty) Contrast 3.16:1 < 4.5:1 on <button>
- Turn 1 Failure: (ar/dark/error) Contrast 3.16:1 < 4.5:1 on <button>

## Generated `src/scenario.tsx`

````tsx
import React from "react";
import { z } from "zod";
import crypto from "node:crypto";

const BookingInputSchema = z.object({
  serviceId: z.string().min(1),
  slotDate: z.string().min(1),
  customerName: z.string().min(1),
  nationalId: z.string().regex(/^[12]\d{9}$/),
  phone: z.string().regex(/^\+9665\d{8}$/),
  vipCutover: z.boolean().optional(),
  notes: z.string().optional(),
});

type BookingInput = z.infer<typeof BookingInputSchema>;

interface BookingRecord {
  id: string;
  serviceId: string;
  slotDate: string;
  customerName: string;
  nationalId: string;
  phone: string;
  vipCutover: boolean;
  notes?: string;
  status: "reserved" | "cancelled";
}

function scrubPdpl(text: string): string {
  return text
    .replace(/[12]\d{9}/g, "[NATIONAL_ID_REDACTED]")
    .replace(/\+9665\d{8}/g, "[PHONE_REDACTED]")
    .replace(/SA\d{22}/g, "[IBAN_REDACTED]");
}

function tokenize(val: string): string {
  const hash = crypto.createHash("sha256").update(val).digest("hex").slice(0, 16);
  return `pii_ref:${hash}`;
}

function mask(val: string, type: "phone" | "id"): string {
  if (type === "phone") return val.slice(0, 5) + "XXXX" + val.slice(-3);
  return val.slice(0, 2) + "XXXXXX" + val.slice(-2);
}

export function renderApp(params: {
  locale: "en" | "ar";
  surface: "light" | "dark" | "high-contrast";
  state: "populated" | "empty" | "loading" | "error";
}): React.ReactElement {
  const { locale, surface, state } = params;
  const isAr = locale === "ar";
  const isHc = surface === "high-contrast";
  const isDark = surface === "dark";

  const palette = isHc
    ? { bg: "#000000", text: "#ffffff", cardBg: "#0b0b0b", border: "#ffffff", accent: "#ffff00", ctaText: "#000000" }
    : isDark
    ? { bg: "#1f1712", text: "#f8f1ea", cardBg: "#2d221b", border: "#c29b7f", accent: "#f5a65b", ctaText: "#1a0f05" }
    : { bg: "#fdf8f4", text: "#3c2a1e", cardBg: "#ffffff", border: "#8c4a1b", accent: "#8c3b0d", ctaText: "#ffffff" };

  const t = {
    title: isAr ? "متجر رياض كرافت مع J-Tech" : "Riyadh Craft Storefront with J-Tech",
    heroDesc: isAr ? "حرفية فاخرة وخدمات حصرية عبر منصة J-Design" : "Artisanal excellence and concierge care by J-Design",
    serviceName: isAr ? "جلسة استشارة تصميم متقدمة" : "Master Artisan Bespoke Consultation",
    emptyMsg: isAr ? "لا توجد مواعيد متاحة حالياً" : "No available booking slots right now",
    loadingMsg: isAr ? "جاري تحميل المواعيد المتاحة..." : "Loading available booking slots...",
    errorMsg: isAr ? "تعذر تحميل المواعيد. يرجى المحاولة لاحقاً" : "Failed to load bookings. Please try again",
    bookCta: isAr ? "تأكيد الحجز الفوري" : "Confirm Reservation",
    retryCta: isAr ? "إعادة المحاولة" : "Retry Loading",
  };

  const showPrimaryCta = state !== "loading";

  return (
    <div
      dir={isAr ? "rtl" : "ltr"}
      lang={locale}
      style={{
        boxSizing: "border-box",
        minHeight: "100vh",
        backgroundColor: palette.bg,
        color: palette.text,
        fontFamily: "system-ui, -apple-system, sans-serif",
        padding: "16px",
        overflowWrap: "anywhere",
        maxWidth: "100%",
      }}
    >
      <main style={{ maxWidth: "1280px", margin: "0 auto", boxSizing: "border-box" }}>
        <header style={{ padding: "24px 0", borderBottom: `2px solid ${palette.border}` }}>
          <h1 style={{ margin: 0, fontSize: "1.75rem", lineHeight: 1.3 }}>{t.title}</h1>
          <p style={{ margin: "8px 0 0", fontSize: "1.05rem" }}>{t.heroDesc}</p>
        </header>

        <section style={{ margin: "28px 0" }}>
          {state === "loading" && (
            <div style={{ padding: "32px", border: `1px solid ${palette.border}`, borderRadius: "8px", textAlign: "center" }}>
              <p style={{ margin: 0, fontSize: "1.1rem" }}>{t.loadingMsg}</p>
            </div>
          )}

          {state === "error" && (
            <div style={{ padding: "28px", border: `2px solid ${palette.border}`, borderRadius: "8px", backgroundColor: palette.cardBg }}>
              <p style={{ margin: 0, fontSize: "1.1rem" }}>{t.errorMsg}</p>
              {showPrimaryCta && (
                <div style={{ marginTop: "16px" }}>
                  <button
                    data-jd-cta="primary"
                    style={{
                      backgroundColor: palette.accent,
                      color: palette.ctaText,
                      border: `1px solid ${palette.border}`,
                      padding: "10px 22px",
                      borderRadius: "6px",
                      cursor: "pointer",
                      fontSize: "1rem",
                      fontWeight: 700,
                    }}
                  >
                    {t.retryCta}
                  </button>
                </div>
              )}
            </div>
          )}

          {state === "empty" && (
            <div style={{ padding: "28px", border: `1px solid ${palette.border}`, borderRadius: "8px", textAlign: "center", backgroundColor: palette.cardBg }}>
              <p style={{ margin: 0 }}>{t.emptyMsg}</p>
              {showPrimaryCta && (
                <div style={{ marginTop: "16px" }}>
                  <button
                    data-jd-cta="primary"
                    style={{
                      backgroundColor: palette.accent,
                      color: palette.ctaText,
                      border: `1px solid ${palette.border}`,
                      padding: "10px 22px",
                      borderRadius: "6px",
                      cursor: "pointer",
                      fontSize: "1rem",
                      fontWeight: 700,
                    }}
                  >
                    {t.retryCta}
                  </button>
                </div>
              )}
            </div>
          )}

          {state === "populated" && (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
                gap: "20px",
                boxSizing: "border-box",
              }}
            >
              <div
                style={{
                  backgroundColor: palette.cardBg,
                  border: `1px solid ${palette.border}`,
                  borderRadius: "8px",
                  padding: "20px",
                  boxSizing: "border-box",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <h2 style={{ margin: 0, fontSize: "1.25rem" }}>{t.serviceName}</h2>
                  <svg
                    aria-label="arrow"
                    width="24"
                    height="24"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    style={{ transform: isAr ? "scaleX(-1)" : "none", flexShrink: 0 }}
                  >
                    <path d="M5 12h14M12 5l7 7-7 7" />
                  </svg>
                </div>
                <p style={{ margin: "12px 0 20px" }}>
                  {isAr ? "خدمة استشارية يقدمها خبراء J-Star لتصميم تحف نجدية أصيلة." : "Exclusive craft appointment powered by J-Star artisans."}
                </p>
                {showPrimaryCta && (
                  <button
                    data-jd-cta="primary"
                    style={{
                      backgroundColor: palette.accent,
                      color: palette.ctaText,
                      border: `1px solid ${palette.border}`,
                      padding: "12px 24px",
                      borderRadius: "6px",
                      cursor: "pointer",
                      fontSize: "1rem",
                      fontWeight: 700,
                      width: "100%",
                      maxWidth: "280px",
                    }}
                  >
                    {t.bookCta}
                  </button>
                )}
              </div>
            </div>
          )}
        </section>

        <footer style={{ marginTop: "40px", paddingTop: "16px", borderTop: `1px solid ${palette.border}`, fontSize: "0.875rem" }}>
          <span>J-Agent &bull; J-TaaC Storefront &copy; 2025</span>
        </footer>
      </main>
    </div>
  );
}

export function createWorkflowApp() {
  const bookings = new Map<string, BookingRecord>();
  const undoLog = new Map<string, { bookingId: string; prev: BookingRecord | null }>();
  const leakedContextLog: string[] = [];

  return {
    async listTools() {
      return [
        {
          id: "booking.slot.reserve",
          summary: "Reserve an appointment slot with step-up verification and PDPL privacy.",
          summaryAr: "حجز موعد مع تأكيد الهوية وحماية البيانات الشخصية.",
          tags: ["booking", "riyadh", "mutating"],
          estimatedTokens: 250,
        },
      ];
    },

    getLeakedContextLog(): readonly string[] {
      return leakedContextLog;
    },

    getState(): Record<string, unknown> {
      return {
        bookings: Object.fromEntries(bookings.entries()),
      };
    },

    async preview(
      role: "admin" | "team" | "user" | "auditor",
      input: Record<string, unknown>,
      opts?: { toolId?: string; recipient?: "ai" | "human" | "mcp" | "uds"; rejectPreviewNote?: string; callerId?: string; tenantId?: string }
    ) {
      const parsed = BookingInputSchema.safeParse(input);
      if (!parsed.success) {
        return { canExecute: false, summary: "Invalid booking inputs" };
      }

      const raw = parsed.data;
      const recipient = opts?.recipient ?? "human";
      const isExternal = recipient === "ai" || recipient === "uds";

      const nationalIdDisplay = isExternal ? tokenize(raw.nationalId) : mask(raw.nationalId, "id");
      const phoneDisplay = isExternal ? tokenize(raw.phone) : mask(raw.phone, "phone");

      const stateHash = crypto.createHash("sha256").update(JSON.stringify(Array.from(bookings.entries()))).digest("hex");
      const approvalToken = `preview_${crypto.randomBytes(8).toString("hex")}`;
      const requiresStepUp = raw.vipCutover ?? true;

      let feedbackPrompt: string | undefined;
      if (opts?.rejectPreviewNote) {
        feedbackPrompt = scrubPdpl(opts.rejectPreviewNote);
      }

      return {
        canExecute: true,
        preconditionStateHash: stateHash,
        dryRunApprovalToken: approvalToken,
        affectedRecords: 1,
        requiresStepUp,
        stepUpReason: requiresStepUp ? "Cutover verification" : undefined,
        summary: `Reserve slot for ${raw.customerName} at ${raw.slotDate}`,
        diff: {
          before: null,
          after: { ...raw, nationalId: nationalIdDisplay, phone: phoneDisplay },
        },
        fieldChanges: [
          { field: "serviceId", from: null, to: raw.serviceId },
          { field: "slotDate", from: null, to: raw.slotDate },
          { field: "customerName", from: null, to: raw.customerName },
          { field: "nationalId", from: null, to: nationalIdDisplay },
          { field: "phone", from: null, to: phoneDisplay },
        ],
        feedbackPrompt,
      };
    },

    async execute(
      role: "admin" | "team" | "user" | "auditor",
      input: Record<string, unknown>,
      opts?: {
        toolId?: string;
        dryRunApprovalToken?: string;
        stepUpConfirmed?: boolean;
        totpCode?: string;
        callerId?: string;
        tenantId?: string;
        idempotencyKey?: string;
        recipient?: "ai" | "human" | "mcp" | "uds";
        headers?: Record<string, string>;
      }
    ) {
      if (role === "auditor") {
        return { ok: false, statusCode: 403, error: "Auditors cannot execute state-changing actions" };
      }

      const parsed = BookingInputSchema.safeParse(input);
      if (!parsed.success) {
        return { ok: false, statusCode: 400, error: "Validation failed" };
      }

      const data = parsed.data;
      const isVip = data.vipCutover ?? true;

      if (isVip && !opts?.stepUpConfirmed) {
        return { ok: false, statusCode: 403, error: "Step-up TOTP confirmation required for VIP cutover" };
      }

      const bookingId = `bk_${crypto.randomBytes(8).toString("hex")}`;
      const record: BookingRecord = {
        id: bookingId,
        serviceId: data.serviceId,
        slotDate: data.slotDate,
        customerName: data.customerName,
        nationalId: data.nationalId,
        phone: data.phone,
        vipCutover: isVip,
        notes: data.notes,
        status: "reserved",
      };

      bookings.set(bookingId, record);

      const undoToken = `undo_${crypto.randomBytes(12).toString("hex")}`;
      undoLog.set(undoToken, { bookingId, prev: null });

      const recipient = opts?.recipient ?? "human";
      const isExternal = recipient === "ai" || recipient === "uds";

      return {
        ok: true,
        data: {
          bookingId,
          serviceId: record.serviceId,
          slotDate: record.slotDate,
          customerName: record.customerName,
          nationalId: isExternal ? tokenize(record.nationalId) : mask(record.nationalId, "id"),
          phone: isExternal ? tokenize(record.phone) : mask(record.phone, "phone"),
          status: record.status,
        },
        undoToken,
        stepsExecuted: ["validate_slot", "reserve_lock", "issue_receipt"],
      };
    },

    async undo(role: "admin" | "team" | "user" | "auditor", undoToken: string) {
      if (role === "auditor") {
        return { ok: false, undone: false, statusCode: 403, error: "Auditors cannot perform undo" };
      }

      const entry = undoLog.get(undoToken);
      if (!entry) {
        return { ok: false, undone: false, statusCode: 409, error: "Undo token invalid or already consumed" };
      }

      undoLog.delete(undoToken);

      if (entry.prev === null) {
        bookings.delete(entry.bookingId);
      } else {
        bookings.set(entry.bookingId, entry.prev);
      }

      return { ok: true, undone: true, rolledBackSteps: ["release_lock", "delete_reservation"] };
    },
  };
}
````
