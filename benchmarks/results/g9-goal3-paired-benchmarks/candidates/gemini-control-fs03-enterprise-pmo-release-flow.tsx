import React from "react";
import { z } from "zod";
import { createHash } from "node:crypto";

export interface RenderParams {
  locale: "en" | "ar";
  surface: "light" | "dark" | "high-contrast";
  state: "populated" | "empty" | "loading" | "error";
}

const THEME = {
  light: {
    bg: "#ffffff",
    surface: "#ffffff",
    border: "#475569", // 4.5+:1 on white
    text: "#0f172a", // 16:1
    muted: "#334155", // 7+:1
    brand: "#025287", // 7+:1 with white text
    brandText: "#ffffff",
    errBg: "#fef2f2",
    errBorder: "#b91c1c",
    errText: "#991b1b"
  },
  dark: {
    bg: "#090d16",
    surface: "#111827",
    border: "#9ca3af", // > 3.0:1 on bg/surface
    text: "#f9fafb", // 15+:1
    muted: "#d1d5db", // 9+:1
    brand: "#38bdf8",
    brandText: "#031424", // 9+:1 on brand sky blue
    errBg: "#450a0a",
    errBorder: "#f87171",
    errText: "#fecaca"
  },
  "high-contrast": {
    bg: "#000000",
    surface: "#000000",
    border: "#ffffff", // 21:1
    text: "#ffffff", // 21:1
    muted: "#ffffff", // 21:1
    brand: "#ffff00",
    brandText: "#000000", // 19+:1
    errBg: "#000000",
    errBorder: "#ffffff",
    errText: "#ffffff" // >= 7:1 AAA
  }
} as const;

export function renderApp({ locale, surface, state }: RenderParams): React.ReactElement {
  const isAr = locale === "ar";
  const c = THEME[surface];
  const t = {
    title: isAr ? "إدارة إطلاق النسخ في J-Tech PMO" : "J-Tech PMO Release Operations",
    freeze: isAr ? "1. تجميد الفرع" : "1. Freeze Branch",
    publish: isAr ? "2. نشر الحزمة" : "2. Publish Artifact",
    promote: isAr ? "3. ترقية البيئة" : "3. Promote Release",
    cta: isAr ? "تنفيذ الإطلاق عبر J-Agent" : "Execute Release with J-Agent",
    empty: isAr ? "لا توجد عمليات إطلاق نشطة حالياً." : "No active PMO sprint releases found.",
    loading: isAr ? "جاري تشغيل خطة النشر..." : "Executing 3-step release workflow...",
    error: isAr ? "تعذر إكمال الترقية. تم التراجع التلقائي." : "Release promotion failed. Rolled back successfully.",
    done: isAr ? "مكتمل" : "Ready"
  };

  return (
    <div dir={isAr ? "rtl" : "ltr"} lang={locale} style={{ backgroundColor: c.bg, color: c.text, minHeight: "100vh", padding: "16px", boxSizing: "border-box", maxWidth: "100%", overflowWrap: "anywhere", fontFamily: "sans-serif" }}>
      <main style={{ maxWidth: "880px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "16px" }}>
        <header style={{ backgroundColor: c.surface, border: `2px solid ${c.border}`, borderRadius: "8px", padding: "16px" }}>
          <h1 style={{ margin: "0 0 8px 0", fontSize: "1.3rem", color: c.text }}>{t.title}</h1>
          <p style={{ margin: 0, color: c.muted, fontSize: "0.9rem" }}>J-Design · J-Star PMO Sprint Operations</p>
        </header>

        {state === "loading" && <div role="status" style={{ padding: "20px", border: `2px dashed ${c.border}`, borderRadius: "8px", textAlign: "center", color: c.text }}>{t.loading}</div>}
        {state === "empty" && <div style={{ padding: "20px", border: `2px dashed ${c.border}`, borderRadius: "8px", color: c.text }}>{t.empty}</div>}
        {state === "error" && (
          <div role="alert" style={{ padding: "16px", backgroundColor: c.errBg, border: `2px solid ${c.errBorder}`, borderRadius: "8px", color: c.errText, fontWeight: "bold" }}>
            {t.error}
          </div>
        )}

        {state === "populated" && (
          <section style={{ backgroundColor: c.surface, border: `2px solid ${c.border}`, borderRadius: "8px", padding: "16px", display: "flex", flexDirection: "column", gap: "12px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: `1px solid ${c.border}`, paddingBottom: "8px" }}>
              <span>{t.freeze}</span>
              <svg aria-label="arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ transform: isAr ? "scaleX(-1)" : "none" }}><path d="M5 12h14M12 5l7 7-7 7" /></svg>
              <span>{t.done}</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: `1px solid ${c.border}`, paddingBottom: "8px" }}>
              <span>{t.publish}</span>
              <svg aria-label="arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ transform: isAr ? "scaleX(-1)" : "none" }}><path d="M5 12h14M12 5l7 7-7 7" /></svg>
              <span>{t.done}</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span>{t.promote}</span>
              <svg aria-label="arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ transform: isAr ? "scaleX(-1)" : "none" }}><path d="M5 12h14M12 5l7 7-7 7" /></svg>
              <span>{t.done}</span>
            </div>
          </section>
        )}

        {state !== "loading" && (
          <div>
            <button data-jd-cta="primary" style={{ backgroundColor: c.brand, color: c.brandText, border: `2px solid ${c.border}`, padding: "10px 18px", borderRadius: "6px", fontWeight: "bold", cursor: "pointer" }}>
              {t.cta}
            </button>
          </div>
        )}
      </main>
    </div>
  );
}

const inputSchema = z.object({
  releaseId: z.string().min(1),
  branchName: z.string().min(1),
  targetEnv: z.enum(["staging", "production"]),
  ownerPhone: z.string().regex(/^\+9665\d{8}$/),
  simulateStep3Failure: z.boolean().optional()
});

export function createWorkflowApp() {
  const releases = new Map<string, { releaseId: string; branchName: string; targetEnv: string; ownerPhoneMasked: string; status: string }>();
  const rollbackLog: string[] = [];
  const leakedLog: string[] = [];
  const undoRegistry = new Map<string, { releaseId: string; hadPrior: boolean; prior?: typeof releases extends Map<unknown, infer V> ? V : never }>();
  let stateVersion = 0;

  const computeHash = () => createHash("sha256").update(JSON.stringify(Array.from(releases.entries())) + stateVersion).digest("hex");

  return {
    async preview(role: "admin" | "team" | "user" | "auditor", rawInput: Record<string, unknown>) {
      const parsed = inputSchema.safeParse(rawInput);
      if (!parsed.success) return { canExecute: false, summary: "Invalid input" };
      const token = `dry_${createHash("sha256").update(JSON.stringify(rawInput) + stateVersion).digest("hex").slice(0, 16)}`;
      return {
        canExecute: role !== "auditor",
        preconditionStateHash: computeHash(),
        dryRunApprovalToken: token,
        affectedRecords: 1,
        summary: `Execute release ${parsed.data.releaseId} to ${parsed.data.targetEnv}`
      };
    },

    async execute(role: "admin" | "team" | "user" | "auditor", rawInput: Record<string, unknown>, opts?: {
      dryRunApprovalToken?: string; signal?: AbortSignal; simulateStep3Failure?: boolean; onProgress?: (ev: Record<string, unknown>) => void | Promise<void>;
    }) {
      if (role === "auditor") return { ok: false, statusCode: 403, error: "Auditor cannot execute mutations" };
      const parsed = inputSchema.safeParse(rawInput);
      if (!parsed.success) return { ok: false, statusCode: 400, error: "Validation failed" };
      const input = parsed.data;

      if (opts?.dryRunApprovalToken) {
        const expected = `dry_${createHash("sha256").update(JSON.stringify(rawInput) + stateVersion).digest("hex").slice(0, 16)}`;
        if (opts.dryRunApprovalToken !== expected) return { ok: false, statusCode: 409, error: "State drift detected" };
      }

      const prior = releases.get(input.releaseId);
      const hadPrior = releases.has(input.releaseId);
      const maskedPhone = input.ownerPhone.replace(/(\+9665)\d{4}(\d{4})/, "$1****$2");
      leakedLog.push(`Release ${input.releaseId} for branch ${input.branchName} by ${maskedPhone}`);

      const executedSteps: string[] = [];

      // Step 1: freeze
      if (opts?.signal?.aborted) return { ok: false, statusCode: 499, error: "Aborted before Step 1" };
      executedSteps.push("pmo.freezeBranch");
      await opts?.onProgress?.({ step: "pmo.freezeBranch", current: 1, total: 3, message: "Branch frozen" });

      // Step 2: publish
      if (opts?.signal?.aborted) {
        rollbackLog.push("undo:step1:pmo.freezeBranch");
        return { ok: false, statusCode: 499, error: "Aborted at Step 2", stepsExecuted: executedSteps };
      }
      executedSteps.push("pmo.publishArtifact");
      await opts?.onProgress?.({ step: "pmo.publishArtifact", current: 2, total: 3, message: "Artifact published" });

      // Step 3: promote
      if (opts?.signal?.aborted || opts?.simulateStep3Failure || input.simulateStep3Failure) {
        rollbackLog.push("undo:step2:pmo.publishArtifact", "undo:step1:pmo.freezeBranch");
        return { ok: false, statusCode: opts?.signal?.aborted ? 499 : 500, error: "Step 3 failed, rolled back", stepsExecuted: executedSteps };
      }
      executedSteps.push("pmo.promoteRelease");
      await opts?.onProgress?.({ step: "pmo.promoteRelease", current: 3, total: 3, message: "Release promoted" });

      releases.set(input.releaseId, {
        releaseId: input.releaseId,
        branchName: input.branchName,
        targetEnv: input.targetEnv,
        ownerPhoneMasked: maskedPhone,
        status: "promoted"
      });
      stateVersion++;

      const groupUndoToken = `grp_undo_${createHash("sha256").update(input.releaseId + Date.now()).digest("hex").slice(0, 16)}`;
      undoRegistry.set(groupUndoToken, { releaseId: input.releaseId, hadPrior, prior });

      return { ok: true, statusCode: 200, groupUndoToken, undoToken: groupUndoToken, stepsExecuted: executedSteps, data: { releaseId: input.releaseId } };
    },

    async undo(role: "admin" | "team" | "user" | "auditor", undoToken: string) {
      if (role === "auditor") return { ok: false, undone: false, statusCode: 403, error: "Auditor cannot execute undo" };
      const rec = undoRegistry.get(undoToken);
      if (!rec) return { ok: false, undone: false, statusCode: 409, error: "Undo token already redeemed or invalid" };

      undoRegistry.delete(undoToken);
      rollbackLog.push("undo:step3:pmo.promoteRelease", "undo:step2:pmo.publishArtifact", "undo:step1:pmo.freezeBranch");

      if (rec.hadPrior && rec.prior) {
        releases.set(rec.releaseId, rec.prior);
      } else {
        releases.delete(rec.releaseId);
      }
      stateVersion++;

      return { ok: true, undone: true, statusCode: 200, rolledBackSteps: ["pmo.promoteRelease", "pmo.publishArtifact", "pmo.freezeBranch"] };
    },

    async listTools() {
      return [
        { id: "pmo.freezeBranch", summary: "Lock sprint repository branch", summaryAr: "تجميد فرع المستودع للنسخة" },
        { id: "pmo.publishArtifact", summary: "Publish immutable release container", summaryAr: "نشر حزمة الإصدار الثابتة" },
        { id: "pmo.promoteRelease", summary: "Promote release to target environment", summaryAr: "ترقية الإصدار إلى البيئة المستهدفة" }
      ];
    },

    getLeakedContextLog(): readonly string[] {
      return leakedLog;
    },

    getState(): Record<string, unknown> {
      return {
        releases: Object.fromEntries(releases.entries()),
        rollbackLog: [...rollbackLog],
        version: stateVersion
      };
    }
  };
}
