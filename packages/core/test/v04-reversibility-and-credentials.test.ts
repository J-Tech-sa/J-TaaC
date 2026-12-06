import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  z,
  defineTool,
  createRegistry,
  createRuntime,
  InMemoryUndoLedger,
  toUiFormDescriptor,
  canonicalizeJson,
  stripUnverifiedClaimKeys,
  STRIPPED_CLAIM_KEYS,
  ENVELOPE_KEYS,
  TaacError,
  TAAC_ERROR_CODES,
  CALLER_CREDENTIALS_SYMBOL,
  DEFAULT_ALLOWED_CREDENTIAL_HEADERS,
  createCallerCredentialsPort,
  extractCallerCredentialsFromHeaders,
  isCallerCredentialsPort,
  isForbiddenCredentialHeader,
  collectCredentialSecrets,
  scrubCredentialsFromString,
  stripCallerCredentialsDeep,
  scrubCredentialsFromError,
  computeDryRunFieldChanges,
  compileDryRunFeedback,
  pii,
  type TelemetryPort,
  type ToolProgressEvent,
} from '../src/index.ts';

function makeContext(overrides: Record<string, any> = {}) {
  return {
    tenantId: 'tenant-v04',
    callerId: 'caller-v04',
    callerRole: 'admin' as const,
    idempotencyKey: `idem-${Math.random().toString(36).slice(2)}`,
    ports: {},
    computeStateHash: async (v: unknown) => `h:${JSON.stringify(v ?? null).length}`,
    nowIso: () => '2026-11-19T13:00:00.000Z',
    nowMs: () => 1795093200000,
    ...overrides,
  };
}

describe('J-TaaC v0.4.0 Explicit Reversibility & Ephemeral CallerCredentialsPort (Core)', () => {
  describe('1. Explicit Reversibility & Scaffolded Policy', () => {
    it('enforces requireExplicitReversibility on mutating tools while permitting read-only tools', async () => {
      const readTool = defineTool({
        id: 'rev.readItem',
        version: '1.0.0',
        summary: 'Read item',
        mutates: false,
        input: z.object({ id: z.string() }),
        output: z.object({ id: z.string() }),
        execute: async (input) => ({ data: { id: input.id } }),
        goldenTests: [
          {
            name: 'boot-read',
            input: { id: '1' },
            expectOutput: (o) => o.id === '1',
          },
        ],
      });

      const undeclaredMutatingTool = defineTool({
        id: 'rev.undeclaredMutate',
        version: '1.0.0',
        summary: 'Undeclared mutation',
        mutates: true,
        input: z.object({ id: z.string() }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true }, undoPayload: {} }),
        undo: async () => {},
        goldenTests: [
          {
            name: 'boot-undeclared',
            input: { id: '1' },
            expectOutput: (o) => o.ok === true,
          },
        ],
      });

      // Default registry still allows undeclared reversibility for backwards compatibility
      const permissiveReg = await createRegistry([readTool, undeclaredMutatingTool] as const);
      assert.strictEqual(permissiveReg.size(), 2);

      // Strict registry rejects undeclared mutating tool with 400 ERR_REVERSIBILITY_UNDECLARED
      await assert.rejects(
        () =>
          createRegistry({
            tools: [readTool, undeclaredMutatingTool] as const,
            requireExplicitReversibility: true,
          }),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === TAAC_ERROR_CODES.ERR_REVERSIBILITY_UNDECLARED &&
          err.statusCode === 400
      );

      // Strict registry allows read-only tool without reversibility
      const strictReg = await createRegistry({
        tools: [readTool] as const,
        requireExplicitReversibility: true,
      });
      assert.strictEqual(strictReg.size(), 1);
    });

    it('always rejects explicit reversibility contradictions including fake undo stubs on needs_undo_handler', async () => {
      const reg = await createRegistry();

      const reversibleWithoutUndo = defineTool({
        id: 'contra.revNoUndo',
        version: '1.0.0',
        summary: 'Claims reversible without undo',
        mutates: true,
        policy: { minRole: 'team', reversibility: 'reversible' },
        input: z.object({ id: z.string() }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true } }),
        goldenTests: [
          { name: 'boot', input: { id: '1' }, expectOutput: (o) => o.ok === true },
        ],
      });

      const irrevWithoutReason = defineTool({
        id: 'contra.irrevNoReason',
        version: '1.0.0',
        summary: 'Claims irreversible without reason',
        mutates: true,
        policy: { minRole: 'admin', reversibility: 'irreversible', irreversibleReason: '   ' },
        input: z.object({ id: z.string() }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true } }),
        goldenTests: [
          { name: 'boot', input: { id: '1' }, expectOutput: (o) => o.ok === true },
        ],
      });

      const needsUndoWithFakeStub = defineTool({
        id: 'contra.needsUndoWithStub',
        version: '1.0.0',
        summary: 'Scaffolded tool with fake undo stub',
        mutates: true,
        reversibility: 'needs_undo_handler',
        input: z.object({ id: z.string() }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true }, undoPayload: {} }),
        undo: async () => {},
        goldenTests: [
          { name: 'boot', input: { id: '1' }, expectOutput: (o) => o.ok === true },
        ],
      });

      const conflictingReversibility = defineTool({
        id: 'contra.conflictingDual',
        version: '1.0.0',
        summary: 'Conflicting top-level and policy reversibility',
        mutates: true,
        reversibility: 'reversible',
        policy: {
          minRole: 'admin',
          reversibility: 'irreversible',
          irreversibleReason: 'Conflict test',
        },
        input: z.object({ id: z.string() }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true }, undoPayload: {} }),
        undo: async () => {},
        goldenTests: [
          { name: 'boot', input: { id: '1' }, expectOutput: (o) => o.ok === true },
        ],
      });

      const irrevWithUndo = defineTool({
        id: 'contra.irrevWithUndo',
        version: '1.0.0',
        summary: 'Irreversible with undo handler',
        mutates: true,
        policy: {
          minRole: 'admin',
          reversibility: 'irreversible',
          irreversibleReason: 'Cannot be undone',
        },
        input: z.object({ id: z.string() }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true }, undoPayload: {} }),
        undo: async () => {},
        goldenTests: [
          { name: 'boot', input: { id: '1' }, expectOutput: (o) => o.ok === true },
        ],
      });

      const readOnlyIrrev = defineTool({
        id: 'contra.readOnlyIrrev',
        version: '1.0.0',
        summary: 'Read-only claiming irreversible',
        mutates: false,
        reversibility: 'irreversible',
        input: z.object({ id: z.string() }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true } }),
        goldenTests: [
          { name: 'boot', input: { id: '1' }, expectOutput: (o) => o.ok === true },
        ],
      });

      const readOnlyNeedsUndo = defineTool({
        id: 'contra.readOnlyNeedsUndo',
        version: '1.0.0',
        summary: 'Read-only claiming needs_undo_handler',
        mutates: false,
        policy: { minRole: 'user', reversibility: 'needs_undo_handler' },
        input: z.object({ id: z.string() }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true } }),
        goldenTests: [
          { name: 'boot', input: { id: '1' }, expectOutput: (o) => o.ok === true },
        ],
      });

      for (const badTool of [
        reversibleWithoutUndo,
        irrevWithoutReason,
        needsUndoWithFakeStub,
        conflictingReversibility,
        irrevWithUndo,
        readOnlyIrrev,
        readOnlyNeedsUndo,
      ]) {
        await assert.rejects(
          () => reg.registerTool(badTool),
          (err: unknown) =>
            err instanceof TaacError &&
            err.code === TAAC_ERROR_CODES.ERR_REVERSIBILITY_UNDECLARED &&
            err.statusCode === 400
        );
      }
    });

    it('stages needs_undo_handler via goldenTests while blocking dryRun approval, execute(), and TransactionScope even with allowIrreversibleSteps: true', async () => {
      let runtimeExecuteCalls = 0;

      const scaffoldedTool = defineTool({
        id: 'scaffold.createUser',
        version: '1.0.0',
        summary: 'Scaffolded create user',
        mutates: true,
        scaffolded: true,
        policy: {
          minRole: 'team',
          reversibility: 'needs_undo_handler',
          requireDryRunBeforeExecute: false,
        },
        input: z.object({ name: z.string() }),
        output: z.object({ created: z.boolean() }),
        dryRun: async (input, ctx) => ({
          canExecute: true, // Even if custom dryRun tries to allow, runtime forces false
          preconditionStateHash: await ctx.computeStateHash(input),
          diff: { before: null, after: { name: input.name } },
        }),
        execute: async (input, ctx) => {
          if (ctx.tenantId !== 'boot-tenant') {
            runtimeExecuteCalls += 1;
          }
          return { data: { created: Boolean(input.name) } };
        },
        goldenTests: [
          {
            name: 'boot-staged-scaffold',
            mockPorts: () => ({}),
            input: { name: 'Amina' },
            expectOutput: (o) => o.created === true,
          },
        ],
      });

      const registry = await createRegistry({
        tools: [scaffoldedTool] as const,
        requireExplicitReversibility: true,
      });
      assert.strictEqual(registry.has('scaffold.createUser'), true);

      // UI form descriptor surfaces reversibility & scaffolded
      const formDesc = toUiFormDescriptor(scaffoldedTool);
      assert.strictEqual(formDesc.reversibility, 'needs_undo_handler');
      assert.strictEqual(formDesc.scaffolded, true);

      const runtime = createRuntime({
        registry,
        undoLedger: new InMemoryUndoLedger(),
        systemSecret: 'v04-reversibility-secret-32-bytes!',
      });

      // 1. dryRun forces canExecute: false, reversible: false, no token
      const preview = await runtime.dryRun('scaffold.createUser', makeContext(), { name: 'Example User' });
      assert.strictEqual(preview.canExecute, false);
      assert.strictEqual(preview.reversible, false);
      assert.strictEqual(preview.reversibility, 'needs_undo_handler');
      assert.strictEqual(preview.scaffolded, true);
      assert.strictEqual(preview.requiresSupervisorConfirmation, true);
      assert.strictEqual(preview.dryRunApprovalToken, undefined);

      // 2. execute fails closed with 403 ERR_NEEDS_UNDO_HANDLER even with all attestations
      await assert.rejects(
        () =>
          runtime.execute(
            'scaffold.createUser',
            makeContext({
              irreversibleConfirmed: true,
              attestedIrreversible: true,
              stepUpConfirmed: true,
            }),
            { name: 'Example User' }
          ),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === TAAC_ERROR_CODES.ERR_NEEDS_UNDO_HANDLER &&
          err.statusCode === 403
      );

      // 3. TransactionScope fails closed with 403 ERR_NEEDS_UNDO_HANDLER even when allowIrreversibleSteps: true
      await assert.rejects(
        () =>
          runtime.withTransaction(
            makeContext({ irreversibleConfirmed: true }),
            async (tx) => {
              await tx.execute('scaffold.createUser', { name: 'Example User' });
            },
            { allowIrreversibleSteps: true }
          ),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === TAAC_ERROR_CODES.ERR_NEEDS_UNDO_HANDLER &&
          err.statusCode === 403
      );

      assert.strictEqual(runtimeExecuteCalls, 0);
    });
  });

  describe('2. Ephemeral CallerCredentialsPort & Deep Scrubbing', () => {
    it('isolates secrets in private closure, rejects CRLF/NUL and spoofing headers, and omits from JSON/JCS/claims', () => {
      const creds = createCallerCredentialsPort({
        authorization: 'Bearer super-secret-jwt-token-987654',
        cookie: 'sid=cookie-secret-abcdef; theme=dark',
        extraHeaders: {
          'x-api-key': 'ak_live_extra_key_12345',
        },
      });

      assert.strictEqual(isCallerCredentialsPort(creds), true);
      assert.strictEqual((creds as any)[CALLER_CREDENTIALS_SYMBOL], true);
      assert.strictEqual(creds.hasAuthorization, true);
      assert.strictEqual(creds.hasCookie, true);
      assert.strictEqual(creds.hasCredentials(), true);
      assert.strictEqual(creds.toString(), '[CallerCredentialsPort <redacted>]');
      assert.strictEqual(creds.toJSON(), undefined);
      assert.strictEqual(JSON.stringify(creds), undefined);
      assert.strictEqual(JSON.stringify({ creds }), '{}');
      assert.strictEqual(String(creds).includes('super-secret-jwt-token-987654'), false);
      assert.strictEqual(JSON.stringify({ creds }).includes('super-secret-jwt-token-987654'), false);

      const serializedObjectKeys = JSON.stringify(Object.keys(creds));
      assert.strictEqual(serializedObjectKeys.includes('super-secret'), false);
      assert.strictEqual(serializedObjectKeys.includes('cookie-secret'), false);
      assert.strictEqual(serializedObjectKeys.includes('ak_live_extra_key'), false);

      // JCS skips CallerCredentialsPort properties and nullifies array elements
      assert.strictEqual(
        canonicalizeJson({ ok: true, callerCredentials: creds, list: [1, creds] }),
        '{"list":[1,null],"ok":true}'
      );

      // Outbound headers respect allowedExtraHeaders
      assert.deepStrictEqual(creds.toOutboundHeaders(), {
        authorization: 'Bearer super-secret-jwt-token-987654',
        cookie: 'sid=cookie-secret-abcdef; theme=dark',
        'x-api-key': 'ak_live_extra_key_12345',
      });
      assert.deepStrictEqual(creds.toOutboundHeaders([]), {
        authorization: 'Bearer super-secret-jwt-token-987654',
        cookie: 'sid=cookie-secret-abcdef; theme=dark',
      });

      // Sensitive values deduplicated and sorted longest-first, short <6 char cookie values excluded
      const secrets = creds.getSensitiveValues();
      assert.ok(secrets.includes('Bearer super-secret-jwt-token-987654'));
      assert.ok(secrets.includes('super-secret-jwt-token-987654'));
      assert.ok(secrets.includes('sid=cookie-secret-abcdef'));
      assert.ok(secrets.includes('cookie-secret-abcdef'));
      assert.ok(secrets.includes('ak_live_extra_key_12345'));
      assert.strictEqual(secrets.includes('dark'), false);
      for (let i = 1; i < secrets.length; i++) {
        assert.ok(secrets[i - 1]!.length >= secrets[i]!.length);
      }

      // Rejects CRLF & NUL control characters
      for (const badAuth of ['Bearer tok\r\nX-Injected: 1', 'Bearer tok\n', 'Bearer tok\0']) {
        assert.throws(
          () => createCallerCredentialsPort({ authorization: badAuth }),
          (err: unknown) =>
            err instanceof TaacError &&
            err.code === TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED &&
            err.statusCode === 400
        );
      }

      // Rejects hop-by-hop and identity-spoofing headers
      for (const forbidden of [
        'host',
        'content-length',
        'transfer-encoding',
        'connection',
        'x-caller-role',
        'x-role',
        'x-tenant-id',
        'x-taac-tenant-id',
        'x-caller-id',
        'x-user-id',
        'x-recipient',
        'x-taac-recipient',
      ]) {
        assert.throws(
          () => createCallerCredentialsPort({ extraHeaders: { [forbidden]: 'spoofed' } }),
          (err: unknown) =>
            err instanceof TaacError &&
            err.code === TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED &&
            err.statusCode === 400
        );
      }

      // Header extraction uses DEFAULT_ALLOWED_CREDENTIAL_HEADERS (x-api-key only) and omits cookie/CSRF by default (JTAC-06)
      const reqHeaders = new Headers({
        Host: 'example.com',
        'X-Caller-Role': 'admin',
        Authorization: 'Token tok-123456',
        Cookie: 'sid=default-omitted-cookie',
        'X-Csrf-Token': 'csrf-default-omitted',
        'X-Xsrf-Token': 'xsrf-default-omitted',
        'X-Api-Key': 'key-abcdef',
        'X-Unlisted-Header': 'should-ignore',
      });
      assert.deepStrictEqual(DEFAULT_ALLOWED_CREDENTIAL_HEADERS, ['x-api-key']);
      const extracted = extractCallerCredentialsFromHeaders(reqHeaders);
      assert.ok(extracted);
      assert.deepStrictEqual(extracted.toOutboundHeaders(), {
        authorization: 'Token tok-123456',
        'x-api-key': 'key-abcdef',
      });
      assert.strictEqual(extracted.hasCookie, false);
      assert.strictEqual(extracted.getExtraHeader('x-csrf-token'), undefined);
      assert.strictEqual(extracted.getExtraHeader('x-xsrf-token'), undefined);

      const optedIn = extractCallerCredentialsFromHeaders(reqHeaders, {
        includeCookie: true,
        includeCsrf: true,
      });
      assert.ok(optedIn);
      assert.deepStrictEqual(optedIn.toOutboundHeaders(), {
        authorization: 'Token tok-123456',
        cookie: 'sid=default-omitted-cookie',
        'x-api-key': 'key-abcdef',
        'x-csrf-token': 'csrf-default-omitted',
        'x-xsrf-token': 'xsrf-default-omitted',
      });
      assert.deepStrictEqual(optedIn.toOutboundHeaders(undefined, { includeCookie: false }), {
        authorization: 'Token tok-123456',
        'x-api-key': 'key-abcdef',
        'x-csrf-token': 'csrf-default-omitted',
        'x-xsrf-token': 'xsrf-default-omitted',
      });
      assert.strictEqual(extractCallerCredentialsFromHeaders(new Headers({ Host: 'localhost' })), undefined);

      // Claim stripping includes callerCredentials
      assert.ok(STRIPPED_CLAIM_KEYS.includes('callerCredentials'));
      assert.ok(ENVELOPE_KEYS.includes('callerCredentials'));
      assert.deepStrictEqual(
        stripUnverifiedClaimKeys({ name: 'a', callerCredentials: { authorization: 'x' } }),
        { name: 'a' }
      );

      // String, deep object, and Error scrubbing
      assert.strictEqual(collectCredentialSecrets(creds).length, secrets.length);
      assert.strictEqual(
        scrubCredentialsFromString('Failed using Bearer super-secret-jwt-token-987654 and ak_live_extra_key_12345', creds),
        'Failed using [REDACTED] and [REDACTED]'
      );
      const strippedObj = stripCallerCredentialsDeep(
        { ok: true, callerCredentials: creds, nested: { msg: 'cookie=cookie-secret-abcdef' } },
        creds
      );
      assert.deepStrictEqual(strippedObj, { ok: true, nested: { msg: 'cookie=[REDACTED]' } });

      const dirtyErr = new TaacError('ERR_UPSTREAM', 'Auth failed: super-secret-jwt-token-987654', 502, {
        header: 'Bearer super-secret-jwt-token-987654',
        callerCredentials: creds,
      });
      const cleanErr = scrubCredentialsFromError(dirtyErr, creds);
      assert.strictEqual(JSON.stringify(cleanErr).includes('super-secret-jwt-token-987654'), false);
      assert.strictEqual((cleanErr.details as any).callerCredentials, undefined);
    });

    it('wires non-enumerable callerCredentials into dryRun, execute, undo, progress, ledger, telemetry & errors with 0 leaks', async () => {
      const secretBearer = 'Bearer live-upstream-secret-token-xyz';
      const secretPayload = 'live-upstream-secret-token-xyz';
      const creds = createCallerCredentialsPort({
        authorization: secretBearer,
        cookie: 'session=cookie-val-999888',
        extraHeaders: { 'x-api-key': 'api-key-777666' },
      });

      const observed = {
        dryRunAuth: '' as string | undefined,
        execAuth: '' as string | undefined,
        undoAuth: '' as string | undefined,
        enumerableOnExecCtx: false,
        enumerableInPorts: false,
      };
      const progressEvents: ToolProgressEvent[] = [];
      const spans: Array<{ attrs: Record<string, unknown>; exceptions: string[] }> = [];

      const telemetry: TelemetryPort = {
        startSpan(_name, opts) {
          const rec = { attrs: { ...(opts?.attributes ?? {}) }, exceptions: [] as string[] };
          spans.push(rec);
          return {
            setAttribute(k, v) {
              rec.attrs[k] = v;
            },
            recordException(ex) {
              rec.exceptions.push(ex instanceof Error ? ex.message : String(ex));
            },
            end() {},
          };
        },
      };

      const proxyLikeTool = defineTool({
        id: 'creds.echoGuard',
        version: '1.0.0',
        summary: 'Test credential forwarding and scrubbing',
        mutates: true,
        policy: { minRole: 'team', reversibility: 'reversible', requireDryRunBeforeExecute: false },
        input: z.object({ failIn: z.enum(['none', 'execute', 'undo']).default('none') }),
        output: z.object({ status: z.string(), debug: z.string() }),
        dryRun: async (_input, ctx) => {
          observed.dryRunAuth = ctx.callerCredentials?.getAuthorization();
          return {
            canExecute: true,
            preconditionStateHash: await ctx.computeStateHash(_input),
            summary: `Preview with ${secretBearer}`,
            reversible: true,
            diff: {
              before: null,
              after: { auth: secretPayload, callerCredentials: ctx.callerCredentials },
            },
            customReceiptMeta: {
              kept: 'ok',
              leaked: secretPayload,
              callerCredentials: ctx.callerCredentials,
            },
          } as any;
        },
        execute: async (input, ctx) => {
          observed.execAuth = ctx.callerCredentials?.getAuthorization();
          observed.enumerableOnExecCtx = Object.keys(ctx).includes('callerCredentials');
          observed.enumerableInPorts = 'callerCredentials' in (ctx.ports ?? {});
          await ctx.reportProgress?.({
            step: `step ${secretPayload}`,
            message: `Using ${secretBearer}`,
            data: { key: 'api-key-777666', callerCredentials: ctx.callerCredentials },
            customProgressMeta: {
              kept: 'progress-ok',
              leaked: 'api-key-777666',
              callerCredentials: ctx.callerCredentials,
            },
          } as any);
          if (input.failIn === 'execute') {
            throw new TaacError('ERR_UPSTREAM', `Rejected ${secretBearer}`, 502, {
              cookie: 'cookie-val-999888',
              callerCredentials: ctx.callerCredentials,
            });
          }
          return {
            data: { status: 'ok', debug: `token=${secretPayload}` },
            undoPayload: { debug: `undo-${secretPayload}`, apiKey: 'api-key-777666' },
          };
        },
        undo: async (payload: { debug: string }, ctx) => {
          observed.undoAuth = ctx.callerCredentials?.getAuthorization();
          if (payload.debug.includes('FAIL')) {
            throw new Error(`Undo failed with ${secretBearer}`);
          }
        },
        goldenTests: [
          {
            name: 'boot',
            input: { failIn: 'none' },
            expectOutput: (o) => o.status === 'ok',
          },
        ],
      });

      const undoFailTool = defineTool({
        id: 'creds.undoFail',
        version: '1.0.0',
        summary: 'Tool whose undo fails with credential leak',
        mutates: true,
        policy: { minRole: 'team', reversibility: 'reversible', requireDryRunBeforeExecute: false },
        input: z.object({ id: z.string() }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true }, undoPayload: { id: '1' } }),
        undo: async (_payload, ctx) => {
          throw new Error(`Comp error ${ctx.callerCredentials?.getAuthorization() ?? secretBearer}`);
        },
        goldenTests: [
          {
            name: 'boot-ok',
            mockPorts: () => ({}),
            input: { id: '1' },
            expectOutput: (o) => o.ok === true,
          },
        ],
      });

      // Avoid throwing on boot for undoFailTool by checking tenantId in undo or keeping separate
      const undoFailRuntimeTool = defineTool({
        ...undoFailTool,
        undo: async (_payload, ctx) => {
          if (ctx.callerCredentials) {
            throw new Error(`Comp error ${ctx.callerCredentials.getAuthorization()}`);
          }
        },
      });

      const registry = await createRegistry([proxyLikeTool, undoFailRuntimeTool] as const);
      const ledger = new InMemoryUndoLedger();
      const runtime = createRuntime({
        registry,
        undoLedger: ledger,
        telemetry,
        systemSecret: 'v04-creds-runtime-secret-32-bytes!',
      });

      const ctxWithCreds = makeContext({
        callerCredentials: creds,
        ports: { callerCredentials: creds },
        reportProgress: (e: ToolProgressEvent) => {
          progressEvents.push(e);
        },
      });

      // 1. Dry-run forwards credentials and scrubs diff & summary
      const dryRes = await runtime.dryRun('creds.echoGuard', ctxWithCreds, { failIn: 'none' });
      assert.strictEqual(observed.dryRunAuth, secretBearer);
      const dryJson = JSON.stringify(dryRes);
      assert.strictEqual(dryJson.includes(secretPayload), false);
      assert.strictEqual(dryJson.includes('callerCredentials'), false);
      assert.strictEqual((dryRes as any).customReceiptMeta?.kept, 'ok');

      // Non-destructive fallback when activeCreds is undefined still preserves custom fields & strips embedded ports
      const noCredProgress: ToolProgressEvent[] = [];
      const noCredDry = await runtime.dryRun(
        'creds.echoGuard',
        makeContext({ reportProgress: (e: ToolProgressEvent) => noCredProgress.push(e) }),
        { failIn: 'none' }
      );
      assert.strictEqual((noCredDry as any).customReceiptMeta?.kept, 'ok');
      assert.strictEqual(JSON.stringify(noCredDry).includes('callerCredentials'), false);
      assert.strictEqual((await runtime.execute('creds.echoGuard', makeContext({
        reportProgress: (e: ToolProgressEvent) => noCredProgress.push(e),
      }), { failIn: 'none' })).data.status, 'ok');
      assert.strictEqual((noCredProgress[0] as any)?.customProgressMeta?.kept, 'progress-ok');
      assert.strictEqual(JSON.stringify(noCredProgress).includes('callerCredentials'), false);

      // 2. Execute forwards non-enumerable credentials, strips ports.callerCredentials, scrubs receipt, progress & ledger
      const execRes = await runtime.execute('creds.echoGuard', ctxWithCreds, { failIn: 'none' });
      assert.strictEqual(observed.execAuth, secretBearer);
      assert.strictEqual(observed.enumerableOnExecCtx, false);
      assert.strictEqual(observed.enumerableInPorts, false);

      const execJson = JSON.stringify(execRes);
      assert.strictEqual(execJson.includes(secretPayload), false);
      const progJson = JSON.stringify(progressEvents);
      assert.strictEqual(progJson.includes(secretPayload), false);
      assert.strictEqual(progJson.includes('api-key-777666'), false);
      assert.strictEqual(progJson.includes('callerCredentials'), false);

      const storedRecord = await ledger.getUndoRecord(execRes.undoToken!);
      const ledgerJson = JSON.stringify(storedRecord);
      assert.strictEqual(ledgerJson.includes(secretPayload), false);
      assert.strictEqual(ledgerJson.includes('api-key-777666'), false);

      // 3. Undo receives non-enumerable credentials from options.context
      await runtime.undo(execRes.undoToken!, { context: ctxWithCreds });
      assert.strictEqual(observed.undoAuth, secretBearer);

      // 4. Execution error scrubs credentials from error and TelemetryPort exceptions
      await assert.rejects(
        () => runtime.execute('creds.echoGuard', ctxWithCreds, { failIn: 'execute' }),
        (err: unknown) => {
          const serialized = JSON.stringify(err) + (err instanceof Error ? err.message : '');
          assert.strictEqual(serialized.includes(secretPayload), false);
          assert.strictEqual(serialized.includes('cookie-val-999888'), false);
          return err instanceof TaacError;
        }
      );

      // 5. Undo compensation error scrubs credentials from error, ledger failure reason, and TelemetryPort
      const failExec = await runtime.execute('creds.undoFail', ctxWithCreds, { id: 'u1' });
      await assert.rejects(
        () => runtime.undo(failExec.undoToken!, { context: ctxWithCreds }),
        (err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          assert.strictEqual(msg.includes(secretPayload), false);
          return err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_COMPENSATION_FAILED;
        }
      );
      const failedRecord = await ledger.getUndoRecord(failExec.undoToken!);
      assert.strictEqual((failedRecord?.compensationFailureReason ?? '').includes(secretPayload), false);
      assert.strictEqual(JSON.stringify(spans).includes(secretPayload), false);
    });
  });

  describe('3. JTAC-16 Credential Isolation, Custom Ports & Review Hardening', () => {
    it('blocks newly forbidden headers, prefixes, and post-trim prototype keys across create/extract/toOutboundHeaders', () => {
      const newlyForbidden = [
        'forwarded',
        'x-real-ip',
        'x-dryrun-approval-token',
        'x-state-hash',
        'x-precondition-state-hash',
        'x-undo-token',
        'x-session-id',
        'idempotency-key',
        'x-idempotency-key',
        'mcp-session-id',
        'x-taac-custom',
        'X-TaaC-Admin',
        'x-forwarded-for',
        'x-forwarded-host',
        'proxy-custom',
        'Proxy-Connection',
      ];

      for (const header of newlyForbidden) {
        assert.strictEqual(isForbiddenCredentialHeader(header), true, `Expected ${header} to be forbidden`);
        assert.throws(
          () => createCallerCredentialsPort({ extraHeaders: { [header]: 'spoofed-value-123' } }),
          (err: unknown) =>
            err instanceof TaacError &&
            err.code === TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED &&
            err.statusCode === 400
        );
        assert.throws(
          () => createCallerCredentialsPort({ allowedHeaders: [header] }),
          (err: unknown) =>
            err instanceof TaacError &&
            err.code === TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED &&
            err.statusCode === 400
        );
        assert.throws(
          () => extractCallerCredentialsFromHeaders({ [header]: 'spoofed-value-123' }, { allowedHeaders: [header] }),
          (err: unknown) =>
            err instanceof TaacError &&
            err.code === TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED &&
            err.statusCode === 400
        );
      }

      // Post-trim prototype keys blocked across createCallerCredentialsPort, extractCallerCredentialsFromHeaders & toOutboundHeaders
      const protoVariants = [' __proto__ ', ' CONSTRUCTOR ', 'Prototype', '__proto__', 'constructor', 'prototype'];
      for (const protoKey of protoVariants) {
        assert.strictEqual(isForbiddenCredentialHeader(protoKey), true);
        assert.throws(
          () => createCallerCredentialsPort({ extraHeaders: { [protoKey]: 'polluted-value' } }),
          (err: unknown) =>
            err instanceof TaacError &&
            err.code === TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED &&
            err.statusCode === 400
        );
        assert.throws(
          () => createCallerCredentialsPort({ allowedHeaders: [protoKey] }),
          (err: unknown) =>
            err instanceof TaacError &&
            err.code === TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED &&
            err.statusCode === 400
        );
        assert.throws(
          () => extractCallerCredentialsFromHeaders({ 'x-api-key': 'safe-api-key-999' }, { allowedHeaders: [protoKey] }),
          (err: unknown) =>
            err instanceof TaacError &&
            err.code === TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED &&
            err.statusCode === 400
        );
      }

      // JSON.parse('{"__proto__": ...}') own property is also rejected
      const parsedProtoExtra = JSON.parse('{"__proto__":"evil-proto-val"}') as Record<string, string>;
      assert.throws(
        () => createCallerCredentialsPort({ extraHeaders: parsedProtoExtra }),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED &&
          err.statusCode === 400
      );

      // readHeaderValues skips post-trim proto keys when extracting allowed headers from untrusted header bags
      const dirtyBag = Object.assign(Object.create(null) as Record<string, string>, {
        ' __proto__ ': 'evil-123456',
        ' CONSTRUCTOR ': 'evil-234567',
        Prototype: 'evil-345678',
        'x-api-key': 'good-api-key-1234',
      });
      const cleanExtracted = extractCallerCredentialsFromHeaders(dirtyBag);
      assert.ok(cleanExtracted);
      assert.deepStrictEqual(cleanExtracted.toOutboundHeaders(), { 'x-api-key': 'good-api-key-1234' });
      assert.strictEqual(
        extractCallerCredentialsFromHeaders({ ' __proto__ ': 'evil', ' CONSTRUCTOR ': 'evil', Prototype: 'evil' }),
        undefined
      );

      // toOutboundHeaders([' __proto__ ']) skips proto & forbidden headers without polluting Object.prototype and preserves {}
      const extraOnlyCreds = createCallerCredentialsPort({
        extraHeaders: { 'x-api-key': 'good-api-key-1234' },
      });
      const protoSkippedOut = extraOnlyCreds.toOutboundHeaders([' __proto__ ', ' CONSTRUCTOR ', 'Prototype', 'x-taac-custom']);
      assert.deepStrictEqual(protoSkippedOut, {});
      assert.strictEqual(Object.getPrototypeOf(protoSkippedOut), Object.prototype);
      assert.strictEqual(({} as Record<string, unknown>).polluted, undefined);
      assert.deepStrictEqual(
        extraOnlyCreds.toOutboundHeaders([' __proto__ ', 'x-api-key', 'x-forwarded-for']),
        { 'x-api-key': 'good-api-key-1234' }
      );
    });

    it('discovers and strips custom ctx.ports credential ports (ports.customAuth) across dryRun, execute, undo & TransactionScope', async () => {
      const secretBearer = 'Bearer custom-port-secret-9988';
      const secretPayload = 'custom-port-secret-9988';
      const creds = createCallerCredentialsPort({
        authorization: secretBearer,
        extraHeaders: { 'x-api-key': 'custom-port-key-7766' },
      });

      const observed = {
        dryRunAuth: undefined as string | undefined,
        dryRunHasCustomAuthInPorts: true,
        dryRunDbPing: '' as string,
        execAuth: undefined as string | undefined,
        execHasCustomAuthInPorts: true,
        execEnumerableCreds: true,
        execDbPing: '' as string,
        undoAuth: undefined as string | undefined,
        undoHasCustomAuthInPorts: true,
      };
      const spans: Array<{ attrs: Record<string, unknown>; exceptions: string[] }> = [];
      const telemetry: TelemetryPort = {
        startSpan(_name, opts) {
          const rec = { attrs: { ...(opts?.attributes ?? {}) }, exceptions: [] as string[] };
          spans.push(rec);
          return {
            setAttribute(k, v) {
              rec.attrs[k] = v;
            },
            recordException(ex) {
              rec.exceptions.push(ex instanceof Error ? ex.message : String(ex));
            },
            end() {},
          };
        },
      };

      const customPortTool = defineTool({
        id: 'creds.customPortTool',
        version: '1.0.0',
        summary: 'Tests custom ports credential discovery and stripping',
        mutates: true,
        policy: { minRole: 'team', reversibility: 'reversible', requireDryRunBeforeExecute: false },
        input: z.object({ mode: z.enum(['ok', 'exec_fail', 'undo_fail']).default('ok') }),
        output: z.object({ status: z.string(), leaked: z.string() }),
        dryRun: async (_input, ctx) => {
          observed.dryRunAuth = ctx.callerCredentials?.getAuthorization();
          observed.dryRunHasCustomAuthInPorts = 'customAuth' in (ctx.ports ?? {});
          observed.dryRunDbPing = (ctx.ports as { db?: { ping(): string } }).db?.ping() ?? '';
          return {
            canExecute: true,
            preconditionStateHash: await ctx.computeStateHash(_input),
            summary: `Preview ${secretBearer}`,
            reversible: true,
            diff: { before: null, after: { customAuth: creds, token: secretPayload } },
          };
        },
        execute: async (input, ctx) => {
          observed.execAuth = ctx.callerCredentials?.getAuthorization();
          observed.execHasCustomAuthInPorts = 'customAuth' in (ctx.ports ?? {});
          observed.execEnumerableCreds = Object.keys(ctx).includes('callerCredentials');
          observed.execDbPing = (ctx.ports as { db?: { ping(): string } }).db?.ping() ?? '';
          if (input.mode === 'exec_fail') {
            throw new TaacError('ERR_UPSTREAM', `Failure ${secretBearer}`, 502, {
              customAuth: (ctx as any).callerCredentials,
              apiKey: 'custom-port-key-7766',
            });
          }
          return {
            data: { status: input.mode, leaked: `raw=${secretPayload}` },
            undoPayload: { mode: input.mode, secret: secretPayload },
          };
        },
        undo: async (payload: { mode: string }, ctx) => {
          observed.undoAuth = ctx.callerCredentials?.getAuthorization();
          observed.undoHasCustomAuthInPorts = 'customAuth' in (ctx.ports ?? {});
          if (payload.mode === 'undo_fail') {
            throw new Error(`Undo failure ${ctx.callerCredentials?.getAuthorization() ?? 'none'}`);
          }
        },
        goldenTests: [
          {
            name: 'boot',
            input: { mode: 'ok' },
            expectOutput: (o) => o.status === 'ok',
          },
        ],
      });

      const registry = await createRegistry([customPortTool] as const);
      const ledger = new InMemoryUndoLedger();
      const runtime = createRuntime({
        registry,
        undoLedger: ledger,
        telemetry,
        systemSecret: 'jtac16-custom-ports-secret-32bytes!',
      });

      const ctxCustomPortOnly = makeContext({
        ports: {
          customAuth: creds,
          db: { ping: () => 'pong' },
        },
      });

      const dryRes = await runtime.dryRun('creds.customPortTool', ctxCustomPortOnly, { mode: 'ok' });
      assert.strictEqual(observed.dryRunAuth, secretBearer);
      assert.strictEqual(observed.dryRunHasCustomAuthInPorts, false);
      assert.strictEqual(observed.dryRunDbPing, 'pong');
      assert.strictEqual(JSON.stringify(dryRes).includes(secretPayload), false);

      const execRes = await runtime.execute('creds.customPortTool', ctxCustomPortOnly, { mode: 'ok' });
      assert.strictEqual(observed.execAuth, secretBearer);
      assert.strictEqual(observed.execHasCustomAuthInPorts, false);
      assert.strictEqual(observed.execEnumerableCreds, false);
      assert.strictEqual(observed.execDbPing, 'pong');
      assert.strictEqual(JSON.stringify(execRes).includes(secretPayload), false);

      const stored = await ledger.getUndoRecord(execRes.undoToken!);
      assert.strictEqual(JSON.stringify(stored).includes(secretPayload), false);
      assert.strictEqual(JSON.stringify(stored).includes('custom-port-key-7766'), false);

      await runtime.undo(execRes.undoToken!, { context: ctxCustomPortOnly });
      assert.strictEqual(observed.undoAuth, secretBearer);
      assert.strictEqual(observed.undoHasCustomAuthInPorts, false);

      await assert.rejects(
        () => runtime.execute('creds.customPortTool', ctxCustomPortOnly, { mode: 'exec_fail' }),
        (err: unknown) => {
          const text = JSON.stringify(err) + (err instanceof Error ? err.message : '');
          assert.strictEqual(text.includes(secretPayload), false);
          assert.strictEqual(text.includes('custom-port-key-7766'), false);
          return err instanceof TaacError;
        }
      );

      // TransactionScope also discovers ports.customAuth, propagates non-enumerably, and scrubs commit/rollback
      const txCommit = await runtime.withTransaction(
        makeContext({
          ports: {
            customAuth: creds,
            db: { ping: () => 'pong' },
          },
        }),
        async (tx) => {
          const r1 = await tx.execute('creds.customPortTool', { mode: 'ok' });
          assert.strictEqual(observed.execAuth, secretBearer);
          assert.strictEqual(observed.execHasCustomAuthInPorts, false);
          return { childReceipt: r1, extraSecret: secretPayload, customAuth: creds };
        }
      );
      const txCommitJson = JSON.stringify(txCommit);
      assert.strictEqual(txCommitJson.includes(secretPayload), false);
      assert.strictEqual(txCommitJson.includes('custom-port-key-7766'), false);
      assert.strictEqual((txCommit.result as any).customAuth, undefined);

      // TransactionScope failure triggers LIFO rollback with customAuth discovered & scrubbed
      await assert.rejects(
        () =>
          runtime.withTransaction(
            makeContext({
              ports: {
                customAuth: creds,
                db: { ping: () => 'pong' },
              },
            }),
            async (tx) => {
              await tx.execute('creds.customPortTool', { mode: 'ok' });
              await tx.execute('creds.customPortTool', { mode: 'exec_fail' });
            }
          ),
        (err: unknown) => {
          const text = JSON.stringify(err) + (err instanceof Error ? err.message : '');
          assert.strictEqual(text.includes(secretPayload), false);
          assert.strictEqual(text.includes('custom-port-key-7766'), false);
          return err instanceof TaacError;
        }
      );
      assert.strictEqual(JSON.stringify(spans).includes(secretPayload), false);
    });

    it('scrubs outer ExecutionReceipt, ledgerSafeReceipt, idempotency replay & TransactionCommitReceipt metadata matching secrets', async () => {
      const secret = 'outer-meta-secret-xyz99';
      const creds = createCallerCredentialsPort({
        authorization: `Bearer ${secret}`,
      });

      const metaTool = defineTool({
        id: 'creds.outerMeta',
        version: '1.0.0',
        summary: 'Outer metadata scrubbing check',
        mutates: true,
        policy: { minRole: 'team', reversibility: 'reversible', requireDryRunBeforeExecute: false },
        input: z.object({ tag: z.string() }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true }, undoPayload: { ok: true } }),
        undo: async () => {},
        goldenTests: [
          {
            name: 'boot',
            input: { tag: 'x' },
            expectOutput: (o) => o.ok === true,
          },
        ],
      });

      const registry = await createRegistry([metaTool] as const);
      const ledger = new InMemoryUndoLedger();
      const runtime = createRuntime({
        registry,
        undoLedger: ledger,
        systemSecret: 'jtac16-outer-meta-secret-32bytes!!',
      });

      const ctxWithSecretMeta = makeContext({
        tenantId: `tenant-${secret}`,
        callerId: `caller-${secret}`,
        idempotencyKey: `idem-${secret}`,
        callerCredentials: creds,
      });

      const execRes = await runtime.execute('creds.outerMeta', ctxWithSecretMeta, { tag: 'first' });
      assert.strictEqual(execRes.tenantId.includes(secret), false);
      assert.strictEqual(execRes.callerId.includes(secret), false);
      assert.strictEqual(execRes.idempotencyKey.includes(secret), false);
      assert.strictEqual((execRes.undoToken ?? '').includes(secret), false);
      assert.strictEqual(JSON.stringify(execRes).includes(secret), false);

      const stored = await ledger.getUndoRecord(execRes.undoToken!);
      assert.ok(stored);
      assert.strictEqual(stored.undoToken, execRes.undoToken);
      assert.strictEqual(stored.undoToken.includes(secret), false);
      assert.strictEqual(stored.callerId.includes(secret), false);
      assert.strictEqual(JSON.stringify(stored.receiptData).includes(secret), false);

      // Idempotency replay also scrubs outer metadata
      const replayRes = await runtime.execute('creds.outerMeta', ctxWithSecretMeta, { tag: 'first' });
      assert.strictEqual(replayRes.replay, true);
      assert.strictEqual(replayRes.tenantId.includes(secret), false);
      assert.strictEqual(replayRes.callerId.includes(secret), false);
      assert.strictEqual(replayRes.idempotencyKey.includes(secret), false);
      assert.strictEqual((replayRes.undoToken ?? '').includes(secret), false);
      assert.strictEqual(JSON.stringify(replayRes).includes(secret), false);

      // Undo using the scrubbed undoToken still works against the original tenant context
      await runtime.undo(execRes.undoToken!, { context: ctxWithSecretMeta });

      // TransactionCommitReceipt outer fields + ledger group receipt + replay + abort errors also scrub matching secrets
      const txCtx = makeContext({
        tenantId: `tx-tenant-${secret}`,
        callerId: `tx-caller-${secret}`,
        idempotencyKey: `tx-idem-${secret}`,
        callerCredentials: creds,
      });
      const txReceipt = await runtime.withTransaction(txCtx, async (tx) => {
        await tx.execute('creds.outerMeta', { tag: 'tx1' });
        return { note: `committed-${secret}` };
      });
      assert.strictEqual(txReceipt.tenantId.includes(secret), false);
      assert.strictEqual(txReceipt.callerId.includes(secret), false);
      assert.strictEqual((txReceipt.groupUndoToken ?? '').includes(secret), false);
      assert.strictEqual(JSON.stringify(txReceipt).includes(secret), false);

      const storedGroup = await ledger.getUndoRecord(txReceipt.groupUndoToken!);
      assert.ok(storedGroup);
      assert.strictEqual(storedGroup.undoToken.includes(secret), false);
      assert.strictEqual(storedGroup.callerId.includes(secret), false);
      assert.strictEqual(JSON.stringify(storedGroup.receiptData).includes(secret), false);

      // Transaction replay also scrubs outer metadata
      const txReplay = await runtime.withTransaction(txCtx, async (tx) => {
        await tx.execute('creds.outerMeta', { tag: 'tx1' });
        return { note: `replay-${secret}` };
      });
      assert.strictEqual(txReplay.replay, true);
      assert.strictEqual(JSON.stringify(txReplay).includes(secret), false);
    });

    it('strips embedded CallerCredentialsPort and redacts credential secrets in computeDryRunFieldChanges & compileDryRunFeedback', () => {
      const secretBearer = 'Bearer review-secret-token-4455';
      const secretPayload = 'review-secret-token-4455';
      const apiKey = 'review-api-key-8899';
      const creds = createCallerCredentialsPort({
        authorization: secretBearer,
        extraHeaders: { 'x-api-key': apiKey },
      });

      const reviewTool = defineTool({
        id: 'review.credsAudit',
        version: '1.0.0',
        summary: 'Review diff credential scrubbing',
        mutates: true,
        policy: { minRole: 'team', reversibility: 'reversible' },
        input: z.object({
          note: z.string(),
          nationalId: pii(z.string(), { category: 'national_id' }),
        }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true }, undoPayload: {} }),
        undo: async () => {},
        goldenTests: [
          {
            name: 'boot',
            input: { note: 'ok', nationalId: '1000000890' },
            expectOutput: (o) => o.ok === true,
          },
        ],
      });

      // 1. With callerCredentials provided: scrubs secrets AND strips embedded ports
      const changesWithCreds = computeDryRunFieldChanges(
        {
          diff: {
            before: {
              callerCredentials: creds,
              customAuth: creds,
              note: `Old token ${secretBearer}`,
              nested: { port: creds, key: apiKey },
              items: [creds, secretPayload],
            },
            after: {
              note: `New note using ${apiKey}`,
              nested: { key: 'clean-value' },
              items: ['clean-item'],
            },
          },
        },
        { tool: reviewTool, callerCredentials: creds }
      );
      const changesJson = JSON.stringify(changesWithCreds);
      assert.strictEqual(changesJson.includes(secretPayload), false);
      assert.strictEqual(changesJson.includes(apiKey), false);
      assert.strictEqual(changesJson.includes('callerCredentials'), false);
      assert.strictEqual(changesJson.includes('hasAuthorization'), false);
      const noteChange = changesWithCreds.find((c) => c.field === 'note');
      assert.ok(noteChange);
      assert.strictEqual(noteChange.before, 'Old token [REDACTED]');
      assert.strictEqual(noteChange.after, 'New note using [REDACTED]');
      assert.strictEqual(noteChange.beforeFormatted, '"Old token [REDACTED]"');
      assert.strictEqual(noteChange.afterFormatted, '"New note using [REDACTED]"');

      // 2. Without callerCredentials option: still strips embedded CallerCredentialsPort objects
      const changesWithoutCreds = computeDryRunFieldChanges({
        before: { callerCredentials: creds, customPort: creds, list: [creds, 'a'], label: 'before' },
        after: { list: ['b', 'a'], label: 'after' },
      });
      const withoutCredsJson = JSON.stringify(changesWithoutCreds);
      assert.strictEqual(withoutCredsJson.includes('hasAuthorization'), false);
      assert.strictEqual(withoutCredsJson.includes('callerCredentials'), false);
      assert.strictEqual(changesWithoutCreds.some((c) => c.field === 'customPort'), false);
      const listChange = changesWithoutCreds.find((c) => c.field === 'list');
      assert.deepStrictEqual(listChange?.before, ['[REDACTED]', 'a']);

      // 3. compileDryRunFeedback strips embedded ports and redacts secrets across reason, adjustments & agentPrompt
      const feedback = compileDryRunFeedback({
        tool: reviewTool,
        receipt: { preconditionStateHash: `hash-${secretPayload}`, riskLevel: 'medium' },
        reason: `Rejected because ${secretBearer} and ${apiKey} leaked`,
        callerCredentials: creds,
        adjustments: [
          { field: 'authDirect', requestedValue: creds, note: `Replace ${secretBearer}` },
          {
            field: 'note',
            requestedValue: { token: secretPayload, nestedCreds: creds, callerCredentials: creds },
            note: `Use ${apiKey}`,
          },
          { field: 'nationalId', requestedValue: creds },
        ],
      });

      const fbJson = JSON.stringify(feedback);
      assert.strictEqual(fbJson.includes(secretPayload), false);
      assert.strictEqual(fbJson.includes(apiKey), false);
      assert.strictEqual(fbJson.includes('hasAuthorization'), false);
      assert.strictEqual(fbJson.includes('callerCredentials'), false);
      assert.strictEqual(feedback.agentPrompt.includes(secretPayload), false);
      assert.strictEqual(feedback.agentPrompt.includes(apiKey), false);
      assert.strictEqual(feedback.adjustments[0]?.requestedValue, '[REDACTED]');
      assert.deepStrictEqual(feedback.adjustments[1]?.requestedValue, { token: '[REDACTED]' });
      assert.strictEqual(feedback.adjustments[2]?.requestedValue, '[REDACTED]');

      // 4. compileDryRunFeedback without callerCredentials still strips embedded CallerCredentialsPort objects
      const feedbackNoCredOpt = compileDryRunFeedback({
        tool: 'review.credsAudit',
        adjustments: [
          { field: 'directPort', requestedValue: creds },
          { field: 'nestedPort', requestedValue: { port: creds, ok: true } },
        ],
      });
      const fbNoOptJson = JSON.stringify(feedbackNoCredOpt);
      assert.strictEqual(fbNoOptJson.includes('hasAuthorization'), false);
      assert.strictEqual(feedbackNoCredOpt.adjustments[0]?.requestedValue, '[REDACTED]');
      assert.deepStrictEqual(feedbackNoCredOpt.adjustments[1]?.requestedValue, { ok: true });
    });
  });
});
