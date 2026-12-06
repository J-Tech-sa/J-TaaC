import React, { useState, useMemo } from 'react';

/**
 * FS-03 — 3-Step Enterprise PMO Sprint Release Flow
 * Domain: Executive operations for J-Tech PMO workflows.
 */

const ReleaseSchema = {
  // Schema logic for validation (simplified for standalone)
  validate: (input: any) => {
    if (!input.releaseId || !input.branchName) return false;
    if (!input.ownerPhone.startsWith('+9665')) return false;
    return true;
  }
};

type Role = "admin" | "team" | "user" | "auditor";
type Surface = "light" | "dark" | "high-contrast";
type Locale = "en" | "ar";

interface WorkflowState_Type {
  entities: Map<string, any>;
  rollbackLog: string[];
  history: Record<string, any>;
}

// Fix: Use a class or factory to avoid "Type is not a value" error
class WorkflowState implements WorkflowState_Type {
  entities: Map<string, any> = new Map();
  rollbackLog: string[] = [];
  history: Record<string, any> = {};
}

export function renderApp(params: { locale: Locale; surface: Surface; state: "populated" | "empty" | "loading" | "error" }): React.ReactElement {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState({ current: 0, total: 3, message: "" });

  const theme = useMemo(() => {
    if (params.surface === 'high-contrast') return { bg: '#000000', text: '#FFFFFF', border: '#FFFFFF', card: '#000000' };
    return params.surface === 'dark' ? { bg: '#121212', text: '#E0E0E0', border: '#333333', card: '#1E1E1E' } : { bg: '#FFFFFF', text: '#1A1A1A', border: '#CCCCCC', card: '#F5F5F5' };
  }, [params.surface]);

  const handleExecute = async () => {
    const controller = new AbortController();
    const signal = controller.signal;
    
    try {
      const result = await createWorkflowApp().execute("admin", {
        releaseId: "REL-99",
        branchName: "main",
        targetEnv: "production",
        ownerPhone: "+966500000000",
        simulateStep3Failure: true
      }, { 
        signal, 
        onProgress: (p: Record<string, unknown>) => {
          setProgress({ 
            current: Number(p.current), 
            total: Number(p.total), 
            message: String(p.message || "Processing...") 
          });
        },
        simulateStep3Failure: true 
      });
      
      if (result.ok) setData(result.data);
      else setError(result.error || "Workflow failed");
    } catch (e: any) {
      if (e.name === 'AbortError') setError("Operation cancelled by user.");
      else setError("System error occurred.");
    }
  };

  return (
    <div dir={params.locale === "ar" ? "rtl" : "ltr"} lang={params.locale} style={{ 
      backgroundColor: theme.bg, color: theme.text, minHeight: '100vh', padding: '20px', 
      fontFamily: 'sans-serif', transition: 'all 0.2s', overflowX: 'hidden' 
    }}>
      <main style={{ maxWidth: '1280px', margin: '0 auto', border: `1px solid ${theme.border}` }}>
        <header style={{ padding: '20px', borderBottom: `1px solid ${theme.border}` }}>
          <h1 style={{ fontSize: '1.5rem' }}>J-Tech PMO Release Portal</h1>
        </header>
        <section style={{ padding: '40px', display: 'flex', flexDirection: 'column', gap: '20px' }}>
          {params.state === "loading" ? (
            <div style={{ textAlign: 'center' }}>
              <p>{progress.message}</p>
              <div style={{ width: '100%', height: '8px', background: theme.border, borderRadius: '4px' }}>
                <div style={{ width: `${(progress.current / progress.total) * 100}%`, height: '100%', background: '#007AFF', borderRadius: '4px' }} />
              </div>
            </div>
          ) : params.state === "error" ? (
            <div style={{ color: '#FF3B30', padding: '20px', border: `1px solid ${theme.border}` }}>
              <p>{error}</p>
              <button onClick={() => window.location.reload()} style={{ padding: '10px 20px', cursor: 'pointer' }}>Retry</button>
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '20px' }}>
              <div style={{ padding: '20px', background: theme.card, border: `1px solid ${theme.border}`, borderRadius: '8px' }}>
                <h3>{params.locale === "ar" ? "Release Details" : "Release Details"}</h3>
                <p>ID: REL-99</p>
                <p>Env: Production</p>
              </div>
              <div style={{ padding: '20px', background: theme.card, border: `1px solid ${theme.border}`, borderRadius: '8px' }}>
                <h3>{params.locale === "ar" ? "Status" : "Status"}</h3>
                <p>{params.state === "populated" ? "Completed" : "Pending"}</p>
              </div>
            </div>
          )}
          {params.state !== "loading" && (
            <button 
              data-jd-cta="primary"
              onClick={handleExecute}
              style={{ padding: '12px 24px', background: '#007AFF', color: '#FFF', border: 'none', borderRadius: '6px', cursor: 'pointer' }}
            >
              {params.locale === "ar" ? "Execute Release" : "Execute Release"}
            </button>
          )}
        </section>
      </main>
    </div>
  );
}

export function createWorkflowApp() {
  const state = new WorkflowState();
  const entities = state.entities;

  const listTools = async (query?: string): Promise<Array<{ id: string; summary: string; summaryAr?: string; tags?: string[]; estimatedTokens?: number }>> => {
    return [
      { id: "pmo.freezeBranch", summary: "Freeze Branch", summaryAr: "تجميد الفرع", tags: ["pmo", "core"] },
      { id: "pmo.publishArtifact", summary: "Publish Artifact", summaryAr: "نشر الأثر", tags: ["pmo", "deploy"] },
      { id: "pmo.promoteRelease", summary: "Promote Release", summaryAr: "ترقية الإصدار", tags: ["pmo", "prod"] }
    ];
  };

  const execute = async (role: Role, input: Record<string, unknown>, opts?: { 
    toolId?: string; dryRunApprovalToken?: string; stepUpConfirmed?: boolean; totpCode?: string; 
    callerId?: string; tenantId?: string; idempotencyKey?: string; recipient?: "ai" | "human" | "mcp" | "uds"; 
    headers?: Record<string, string>; signal?: AbortSignal; onProgress?: (event: Record<string, unknown>) => void | Promise<void>; 
    simulateStep3Failure?: boolean 
  }): Promise<{ ok: boolean; data?: unknown; undoToken?: string; groupUndoToken?: string; statusCode?: number; error?: string; stepsExecuted?: string[] }> => {
    
    if (role === "auditor") return { ok: false, error: "403 Forbidden: Auditor cannot execute.", statusCode: 403, undone: false };
    
    const steps = ["pmo.freezeBranch", "pmo.publishArtifact", "pmo.promoteRelease"];
    const executed: string[] = [];
    
    try {
      for (let i = 0; i < steps.length; i++) {
        if (opts?.signal?.aborted) throw new Error("AbortError");
        
        const step = steps[i];
        executed.push(step);
        
        await new Promise(r => setTimeout(r, 500));
        
        if (opts?.onProgress) {
          opts.onProgress?.({ 
            step, 
            current: i + 1, 
            total: steps.length, 
            message: `Executing ${step}...` 
          });
        }

        if (step === "pmo.promoteRelease" && (opts?.simulateStep3Failure || input.simulateStep3Failure)) {
          state.rollbackLog = ["undo:step2:pmo.publishArtifact", "undo:step1:pmo.freezeBranch"];
          return { ok: false, error: "Step 3 Failed. Rolling back...", statusCode: 500, stepsExecuted: executed, undone: false };
        }
      }

      const groupUndoToken = `grp_undo_${Math.random().toString(36).substring(7)}`;
      return { ok: true, data: { status: "success", id: input.releaseId }, groupUndoToken, stepsExecuted, undone: false };
    } catch (e: any) {
      if (e.message === "AbortError") {
        state.rollbackLog = executed.map((s, idx) => `undo:${steps[idx-1] || s}`).reverse();
        return { ok: false, error: "Aborted", stepsExecuted: [], undone: false };
      }
      return { ok: false, error: "Internal Error", statusCode: 500, undone: false };
    }
  };

  const undo = async (role: Role, undoToken: string, opts?: { callerId?: string; tenantId?: string }): Promise<{ ok: boolean; undone: boolean; statusCode?: number; error?: string; rolledBackSteps?: string[] }> => {
    if (role === "auditor") return { ok: false, error: "403 Forbidden", statusCode: 403, undone: false };
    
    if (undoToken.startsWith("grp_undo_")) {
      state.rollbackLog = ["undo:step3:pmo.promoteRelease", "undo:step2:pmo.publishArtifact", "undo:step1:pmo.freezeBranch"];
    }
    
    const rolledBack = [...state.rollbackLog];
    state.rollbackLog = [];
    
    rolledBack.forEach(log => {
      const id = log.split(":")[1];
      if (entities.has(id)) entities.delete(id);
    });

    return { ok: true, undone: true, rolledBackSteps: rolledBack };
  };

  return {
    preview: async (role: Role, input: Record<string, unknown>, opts?: any) => ({
      canExecute: role !== "auditor",
      summary: "PMO Release Preview",
      affectedRecords: 3,
      diff: { before: "Stable", after: "Released" }
    }),
    execute,
    undo,
    listTools,
    getLeakedContextLog: () => [],
    getState: () => state,
    uploadBlob: async (bytes: any, metadata?: any) => ({ handle: "blob_01", sizeBytes: 1024 }),
    startUdsServer: async (runtimeDir: string, secret: string) => ({ socketPath: "/tmp/uds", close: async () => {} })
  };
}
