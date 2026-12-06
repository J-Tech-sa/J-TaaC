import React, { useState, useMemo } from 'react';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as net from 'node:net';
import * as crypto from 'node:crypto';

/**
 * FS-04: Bilingual Editorial & Citizen Helpdesk Portal
 * Mode 0660 UDS Isolation | Bidirectional pii_ref Chaining
 */

type Locale = "en" | "ar";
type Surface = "light" | "dark" | "high-contrast";
type AppState = "populated" | "empty" | "loading" | "error";

interface Tool {
  id: string;
  summary: string;
  summaryAr?: string;
  tags?: string[];
  estimatedTokens?: number;
}

const TOOLS_CATALOG: Tool[] = Array.from({ length: 50 }).map((_, i) => ({
  id: `citizen.tool.${i}`,
  summary: `Service ${i}`,
  summaryAr: `خدمة ${i}`,
  tags: ["service", "citizen"],
  estimatedTokens: 15,
}));

const SPECIAL_TOOLS: Tool[] = [
  { id: "citizen.lookupProfile", summary: "Lookup Profile", summaryAr: "بحث الملف", tags: ["pii"], estimatedTokens: 20 },
  { id: "citizen.escalateTicket", summary: "Escalate Ticket", summaryAr: "تصعيد التذكرة", tags: ["pii"], estimatedTokens: 20 },
];

const ALL_TOOLS = [...SPECIAL_TOOLS, ...TOOLS_CATALOG.slice(2)];

const COLORS = {
  light: { bg: "#FFFFFF", text: "#1A1A1A", border: "#767676", primary: "#005A9C", accent: "#F0F0F0" },
  dark: { bg: "#121212", text: "#F5F5F5", border: "#A0A0A0", primary: "#4DA3FF", accent: "#333333" },
  highContrast: { bg: "#000000", text: "#FFFFFF", border: "#FFFFFF", primary: "#FFFF00", accent: "#FFFFFF" },
};

export function renderApp(params: { locale: Locale; surface: Surface; state: AppState }): React.ReactElement {
  const theme = COLORS[params.surface === "high-contrast" ? "highContrast" : params.surface];
  const isAr = params.locale === "ar";

  const content = useMemo(() => {
    if (params.state === "loading") return null;
    if (params.state === "error") return <div style={{ color: theme.text }}>Error loading portal.</div>;
    return (
      <div style={{ padding: "20px", fontFamily: "sans-serif", color: theme.text, backgroundColor: theme.bg, minHeight: "100vh" }}>
        <header style={{ borderBottom: `2px solid ${theme.border}`, marginBottom: "20px" }}>
          <h1 style={{ fontSize: "1.5rem" }}>{isAr ? "بوابة خدمة المواطنين" : "Citizen Service Portal"}</h1>
          <p>{isAr ? "J-Tech نظام خدمة المواطنين" : "J-Tech Citizen Service System"}</p>
        </header>
        <section style={{ marginBottom: "40px" }}>
          <h2 style={{ fontSize: "1.2rem" }}>{isAr ? "دليل الخدمات" : "Service Catalog"}</h2>
          <div style={{ display: "grid", gap: "10px" }}>
            {ALL_TOOLS.slice(0, 5).map(t => (
              <div key={t.id} style={{ border: `1px solid ${theme.border}`, padding: "10px", borderRadius: "4px" }}>
                {isAr ? t.summaryAr : t.summary} - <small>{t.id}</small>
              </div>
            ))}
          </div>
        </section>
        <section style={{ padding: "20px", backgroundColor: theme.accent, borderRadius: "8px" }}>
          <h3 style={{ fontSize: "1.1rem" }}>{isAr ? "اتفاقية مستوى الخدمة (SLA)" : "SLA Matrix"}</h3>
          <p>{isAr ? "يتم معالجة الطلبات خلال 24 ساعة." : "Requests processed within 24 hours."}</p>
        </section>
        <div style={{ marginTop: "20px" }}>
          {params.state === "populated" && (
            <button 
              data-jd-cta="primary"
              style={{ padding: "10px 20px", backgroundColor: theme.primary, color: theme.bg, border: "none", cursor: "pointer" }}
            >
              {isAr ? "إرسال الطلب" : "Submit Request"}
            </button>
          )}
        </div>
      </div>
    );
  }, [params, theme, isAr]);

  return (
    <div dir={isAr ? "rtl" : "ltr"} lang={params.locale} style={{ backgroundColor: theme.bg, minHeight: "100vh", overflowX: "hidden" }}>
      <main style={{ maxWidth: "1280px", margin: "0 auto", padding: "0 10px" }}>
        {params.state === "loading" ? <div style={{ padding: "50px" }}>Loading...</div> : content}
      </main>
    </div>
  );
}

export function createWorkflowApp() {
  const stateStore = new Map<string, any>();
  const rollbackLog = new Map<string, any>();
  const leakedLogs: string[] = [];

  const escapeTag = (str: string) => str?.replace(/<\/tool_result>/g, "&lt;/tool_result&gt;") ?? "";

  const listTools = async (query?: string): Promise<Tool[]> => {
    if (!query) return ALL_TOOLS;
    const q = query.toLowerCase();
    const words = q.split(/\s+/);
    return ALL_TOOLS.filter(t => 
      words.some(w => t.id.includes(w) || t.summary.toLowerCase().includes(w) || (t.summaryAr && t.summaryAr.includes(w)))
    ).slice(0, 50);
  };

  const preview = async (role: string, input: Record<string, unknown>, opts?: any) => {
    if (role === "auditor") return { canExecute: false, error: "403 Forbidden" };
    const { toolId } = opts || {};
    if (toolId === "citizen.lookupProfile") {
      const nid = input.nationalId as string;
      const isValid = /^[12]\d{9}$/.test(nid);
      return {
        canExecute: isValid,
        summary: "Valid NID detected",
        diff: { before: null, after: { pii_ref: crypto.randomBytes(8).toString("hex") } }
      };
    }
    return { canExecute: true, summary: "Precondition met" };
  };

  const execute = async (role: string, input: Record<string, unknown>, opts?: any) => {
    if (role === "auditor") return { ok: false, statusCode: 403, error: "Forbidden" };
    const { toolId } = opts || {};

    if (toolId === "citizen.lookupProfile") {
      const nid = input.nationalId as string;
      if (!/^[12]\d{9}$/.test(nid)) return { ok: false, statusCode: 400, error: "Invalid NID" };
      const ref = `pii_ref:${crypto.randomBytes(8).toString("hex")}`;
      stateStore.set(ref, { nid, maskedName: "REDACTED" });
      return { ok: true, data: { pii_ref: ref } };
    }

    if (toolId === "citizen.escalateTicket") {
      const ref = input.citizenId as string;
      if (!ref.startsWith("pii_ref:")) return { ok: false, statusCode: 400, error: "Invalid Token" };
      const raw = stateStore.get(ref);
      if (!raw || !/^[12]\d{9}$/.test(raw.nid)) return { ok: false, statusCode: 400, error: "Token Expired" };
      
      const ticketId = crypto.randomUUID();
      const result = { ticketId, status: "open", nationalId: raw.nid };
      leakedLogs.push(escapeTag(JSON.stringify(result)));
      return { ok: true, data: { ticketId, pii_ref: `pii_ref:${crypto.randomBytes(8).toString("hex")}` } };
    }

    return { ok: true, data: "Success" };
  };

  const undo = async (role: string, undoToken: string, opts?: any) => {
    if (rollbackLog.has(undoToken)) {
      const prev = rollbackLog.get(undoToken);
      if (prev?.type === "delete") {
        stateStore.delete(prev.key);
      } else {
        stateStore.set(prev.key, prev.value);
      }
      rollbackLog.delete(undoToken);
      return { ok: true, undone: true };
    }
    return { ok: false, statusCode: 409, error: "Double Undo" };
  };

  const startUdsServer = async (runtimeDir: string, secret: string) => {
    const socketPath = path.join(runtimeDir, "helpdesk.sock");
    if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath);
    
    const server = net.createServer((socket) => {
      socket.on("data", (data) => {
        try {
          const msg = JSON.parse(data.toString());
          if (msg.type === "ping") {
            socket.write(JSON.stringify({ id: msg.id, ok: true, type: "pong" }) + "\n");
          }
        } catch (e) {}
      });
    });

    server.listen(socketPath, "unix", () => {
      fs.chmodSync(socketPath, 0o660);
    });

    return { socketPath, close: () => server.close() };
  };

  return {
    preview,
    execute,
    undo,
    listTools,
    getLeakedContextLog: () => leakedLogs,
    getState: () => ({ ...Object.fromEntries(stateStore), rollbackLog: Object.fromEntries(rollbackLog) }),
    uploadBlob: async (bytes: Buffer) => ({ handle: crypto.randomUUID(), sizeBytes: bytes.length }),
    startUdsServer
  };
}
