// SPDX-License-Identifier: Apache-2.0
// @j-tech-sa/taac-ui — Headless ToolFormController (< 200 LOC, Zero node:* imports)
import { FormApi } from '@tanstack/form-core';
import { Store } from '@tanstack/store';
import { compileDryRunFeedback, type DryRunReceipt, type DryRunRevisionFeedback, type ExecutionReceipt, type ToolDefinition, type BlobUploadPort } from '@j-tech-sa/taac';
import type { RejectPreviewOptions, ToolFormState, ToolFormControllerOptions, ToolFormSubscriber, ToolRuntimeClient } from '../types.ts';
import { sanitizeUiErrorMessage, seedDefaultFormValues } from './helpers.ts';

/**
 * Framework-agnostic headless state machine managing validation, dry-run preview,
 * execution, revision feedback, and 1-click undo over a `@tanstack/form-core` `FormApi`.
 */
export class ToolFormController<TValues extends Record<string, unknown> = Record<string, unknown>, TOutput = unknown> {
  /** Underlying `@tanstack/form-core` instance backing field state and validation. */
  readonly form: FormApi<any, any, any, any, any, any, any, any, any, any, any, any>;
  private readonly store: Store<ToolFormState<TValues, TOutput>>;
  private readonly options: ToolFormControllerOptions<TValues, TOutput>;
  private readonly initialValues: TValues;
  private readonly validator: any;
  private inFlightDryRun: Promise<DryRunReceipt | null> | null = null;
  private inFlightExecute: Promise<ExecutionReceipt<TOutput> | null> | null = null;
  private inFlightUndo: Promise<unknown> | null = null;
  private lastPreviewJson: string | null = null;
  private opEpoch = 0;

  /** Creates a new `ToolFormController` bound to the given tool contract and runtime client. */
  constructor(options: ToolFormControllerOptions<TValues, TOutput>) {
    this.options = options;
    this.initialValues = seedDefaultFormValues<TValues>(options.tool, options.initialValues);
    this.validator = options.tool?.input
      ? ('~standard' in options.tool.input ? options.tool.input : {
          '~standard': {
            version: 1, vendor: 'taac',
            validate: async (value: unknown) => {
              const s = options.tool.input as any;
              const r = typeof s.safeParseAsync === 'function' ? await s.safeParseAsync(value) : (typeof s.safeParse === 'function' ? s.safeParse(value) : null);
              return r ? (r.success ? { value: r.data } : { issues: r.error.issues }) : { value };
            },
          },
        }) : undefined;

    this.form = new FormApi({ defaultValues: this.initialValues, ...(this.validator ? { validators: { onChange: this.validator, onSubmit: this.validator } } : {}) });
    this.store = new Store<ToolFormState<TValues, TOutput>>({
      status: 'idle', values: this.form.state.values, errors: {}, isValid: true,
      isDirty: false, dryRunDiff: null, executionReceipt: null, errorMessage: null,
    });

    this.form.store.subscribe(() => {
      const f = this.form.state;
      this.store.setState((prev) => {
        const editedAfterPreview = prev.status === 'preview' && this.lastPreviewJson !== null && JSON.stringify(f.values) !== this.lastPreviewJson;
        return {
          ...prev, values: f.values, isDirty: f.isDirty,
          status: editedAfterPreview ? 'idle' : prev.status,
          dryRunDiff: editedAfterPreview ? null : prev.dryRunDiff,
        };
      });
    });
  }

  /** Current immutable snapshot of form values, errors, status, diff, and receipt. */
  get state(): ToolFormState<TValues, TOutput> { return this.store.state; }
  /** Configured runtime client used for `dryRun()`, `execute()`, and `undo()`. */
  get runtime(): ToolRuntimeClient<TValues, TOutput> { return this.options.runtime as ToolRuntimeClient<TValues, TOutput>; }
  /** Optional content-addressed blob upload port bound to this controller. */
  get blobUpload(): BlobUploadPort | undefined { return this.options.blobUpload; }

  /** Subscribes to reactive state updates and returns an unsubscribe callback. */
  subscribe(listener: ToolFormSubscriber<TValues, TOutput>): () => void {
    const sub = this.store.subscribe(listener as any);
    return () => {
      if (typeof (sub as any)?.unsubscribe === 'function') (sub as any).unsubscribe();
      else if (typeof sub === 'function') (sub as any)();
    };
  }

  /** Updates a single form field value by key. */
  setFieldValue<K extends keyof TValues>(name: K, value: TValues[K]): void { this.form.setFieldValue(name as any, value as any); }
  /** Reads the current value of a single form field by key. */
  getFieldValue<K extends keyof TValues>(name: K): TValues[K] { return this.form.getFieldValue(name as any) as TValues[K]; }

  private async runValidate(keepPreview: boolean, epoch = this.opEpoch): Promise<boolean> {
    if (!keepPreview) this.store.setState((s) => ({ ...s, status: 'validating' }));
    const errors: Record<string, string[]> = {};
    let valid = true;
    if (this.validator) {
      const res = await this.form.parseValuesWithSchemaAsync(this.validator);
      if (res?.fields) {
        valid = false;
        for (const [k, issues] of Object.entries(res.fields)) {
          errors[k] = (issues as any[]).map((i) => (typeof i === 'string' ? i : i?.message ?? String(i)));
        }
      }
    }
    if (this.opEpoch === epoch) {
      this.store.setState((s) => ({ ...s, status: valid ? (keepPreview ? s.status : 'idle') : 'error', errors, isValid: valid }));
    }
    return valid;
  }

  /** Validates current form values against the tool schema and updates `state.errors`. */
  async validate(): Promise<boolean> { return this.runValidate(false, this.opEpoch); }

  private handleEpochError(epoch: number, err: any): void {
    if (this.opEpoch === epoch) {
      this.store.setState((s) => ({ ...s, status: 'error', errorMessage: sanitizeUiErrorMessage(err) }));
      this.options.onError?.(err);
    }
  }

  /** Validates input and executes a non-mutating `dryRun()` preview against the runtime. */
  async dryRun(): Promise<DryRunReceipt | null> {
    if (this.inFlightDryRun) return this.inFlightDryRun;
    const epoch = ++this.opEpoch;
    let settled = false;
    let selfPromise!: Promise<DryRunReceipt | null>;
    selfPromise = (async () => {
      try {
        if (!(await this.runValidate(false, epoch)) || this.opEpoch !== epoch) return null;
        this.store.setState((s) => ({ ...s, status: 'dry_running', errorMessage: null }));
        this.lastPreviewJson = JSON.stringify(this.form.state.values);
        const diff = (await this.options.runtime.dryRun(this.options.tool.id, this.form.state.values, { recipient: 'human' })) as DryRunReceipt;
        if (this.opEpoch !== epoch) return null;
        this.store.setState((s) => ({ ...s, status: 'preview', dryRunDiff: diff }));
        this.options.onDryRun?.(diff);
        return diff;
      } catch (err: any) { this.handleEpochError(epoch, err); throw err; }
      finally { settled = true; if (this.inFlightDryRun === selfPromise) this.inFlightDryRun = null; }
    })();
    if (!settled) this.inFlightDryRun = selfPromise;
    return selfPromise;
  }

  /** Clears the active preview and returns to input editing while preserving form values. */
  returnToEdit(): void {
    ++this.opEpoch; this.inFlightDryRun = null; this.inFlightExecute = null; this.lastPreviewJson = null;
    this.store.setState((s) => ({ ...s, status: 'idle', values: this.form.state.values, isDirty: this.form.state.isDirty, dryRunDiff: null, errorMessage: null }));
    this.options.onReturnToEdit?.(this.form.state.values);
  }

  /** Emits PDPL-scrubbed revision feedback for the current preview and returns to input editing. */
  rejectPreview(opts?: RejectPreviewOptions): DryRunRevisionFeedback {
    const feedback = compileDryRunFeedback({ tool: this.options.tool, receipt: this.store.state.dryRunDiff, decision: opts?.decision, reason: opts?.reason, adjustments: opts?.adjustments, recipient: opts?.recipient, vault: opts?.vault });
    this.returnToEdit();
    this.options.onRejectPreview?.(feedback);
    return feedback;
  }

  /** Validates input and executes the tool through the configured runtime client. */
  async execute(): Promise<ExecutionReceipt<TOutput> | null> {
    if (this.inFlightExecute) return this.inFlightExecute;
    if (this.store.state.status === 'executed' && this.store.state.executionReceipt) return this.store.state.executionReceipt;
    if (this.store.state.dryRunDiff?.canExecute === false) {
      this.store.setState((s) => ({ ...s, status: 'error', errorMessage: s.dryRunDiff?.summary || 'Preview cannot be applied' }));
      return null;
    }
    const epoch = ++this.opEpoch;
    let settled = false;
    let selfPromise!: Promise<ExecutionReceipt<TOutput> | null>;
    selfPromise = (async () => {
      try {
        if (!(await this.runValidate(this.store.state.status === 'preview', epoch)) || this.opEpoch !== epoch) return null;
        this.store.setState((s) => ({ ...s, status: 'executing', errorMessage: null }));
        const token = this.store.state.dryRunDiff?.dryRunApprovalToken;
        const execOpts: any = token ? { recipient: 'human', dryRunApprovalToken: token } : { recipient: 'human' };
        const receipt = (await this.options.runtime.execute(this.options.tool.id, this.form.state.values, execOpts)) as ExecutionReceipt<TOutput>;
        if (this.opEpoch !== epoch) return null;
        this.store.setState((s) => ({ ...s, status: 'executed', executionReceipt: receipt }));
        this.options.onExecute?.(receipt);
        return receipt;
      } catch (err: any) { this.handleEpochError(epoch, err); throw err; }
      finally { settled = true; if (this.inFlightExecute === selfPromise) this.inFlightExecute = null; }
    })();
    if (!settled) this.inFlightExecute = selfPromise;
    return selfPromise;
  }

  /** Reverts the last executed action using the receipt's `undoToken`. */
  async undo(): Promise<unknown> {
    if (this.inFlightUndo) return this.inFlightUndo;
    if (this.store.state.status === 'undone' || this.store.state.status === 'undoing') return null;
    const token = this.store.state.executionReceipt?.undoToken;
    if (!token) {
      const err = new Error('Cannot undo: missing undoToken in execution receipt');
      this.store.setState((s) => ({ ...s, status: 'error', errorMessage: err.message }));
      this.options.onError?.(err);
      throw err;
    }
    const epoch = ++this.opEpoch;
    let settled = false;
    let selfPromise!: Promise<unknown>;
    selfPromise = (async () => {
      try {
        this.store.setState((s) => ({ ...s, status: 'undoing', errorMessage: null }));
        const res = await this.options.runtime.undo(token, { toolId: this.options.tool.id, recipient: 'human' });
        if (this.opEpoch !== epoch) return null;
        this.store.setState((s) => ({ ...s, status: 'undone' }));
        this.options.onUndo?.(res);
        return res;
      } catch (err: any) { this.handleEpochError(epoch, err); throw err; }
      finally { settled = true; if (this.inFlightUndo === selfPromise) this.inFlightUndo = null; }
    })();
    if (!settled) this.inFlightUndo = selfPromise;
    return selfPromise;
  }

  /** Cancels pending workflow state and resets form values back to seeded initial defaults. */
  reset(): void {
    ++this.opEpoch; this.inFlightDryRun = null; this.inFlightExecute = null; this.inFlightUndo = null; this.lastPreviewJson = null;
    this.form.reset();
    this.store.setState(() => ({ status: 'idle', values: this.initialValues, errors: {}, isValid: true, isDirty: false, dryRunDiff: null, executionReceipt: null, errorMessage: null }));
  }
}

/** Creates a headless `ToolFormController` with automatic input/output type inference from `options.tool`. */
export function createToolFormController<TValues extends Record<string, unknown>, TOutput = unknown>(options: Omit<ToolFormControllerOptions<NoInfer<TValues>, NoInfer<TOutput>>, 'tool'> & { tool: ToolDefinition<TValues, TOutput, any, any> }): ToolFormController<TValues, TOutput>;
export function createToolFormController<TValues extends Record<string, unknown> = Record<string, unknown>, TOutput = unknown>(options: ToolFormControllerOptions<TValues, TOutput>): ToolFormController<TValues, TOutput>;
export function createToolFormController<TValues extends Record<string, unknown> = Record<string, unknown>, TOutput = unknown>(options: ToolFormControllerOptions<TValues, TOutput>): ToolFormController<TValues, TOutput> {
  return new ToolFormController<TValues, TOutput>(options);
}
