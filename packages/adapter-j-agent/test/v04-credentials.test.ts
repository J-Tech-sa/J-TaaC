/**
 * @j-tech-sa/taac-j-agent — v0.4.0 Ephemeral CallerCredentialsPort over Mode 0660 UDS Suite
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHmac, webcrypto } from 'node:crypto';
import {
  z,
  defineTool,
  canonicalizeJson,
  createRegistry,
  createRuntime,
  InMemoryUndoLedger,
  createCallerCredentialsPort,
  isCallerCredentialsPort,
  TaacError,
  type InferToolMap,
  type ToolProgressEvent,
} from '@j-tech-sa/taac';
import {
  ResidentServer,
  ResidentClient,
  resolveTaacAppSocketPath,
  createSignedSessionEnvelopeSync,
  createJAgentSessionEnvelopeSync,
  verifySignedSessionEnvelope,
  normalizeResidentMessage,
} from '../src/index.ts';

if (!globalThis.crypto) {
  (globalThis as Record<string, unknown>).crypto = webcrypto;
}

describe('@j-tech-sa/taac-j-agent v0.4.0 Ephemeral CallerCredentialsPort Suite', () => {
  let tmpDir: string;
  let socketPath: string;
  const secret = 'uds-v04-credentials-secret-key-32bytes';

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taac-v04-uds-'));
    socketPath = resolveTaacAppSocketPath('v04-cred-suite', tmpDir);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('strips callerCredentials before signing and rejects signed envelopes containing callerCredentials (400 ERR_SESSION_INVALID)', () => {
    const now = Date.now();
    const flatWithCreds = createSignedSessionEnvelopeSync(
      {
        sessionId: 'sess-flat-1',
        tenantId: 't-1',
        callerId: 'u-1',
        callerRole: 'team',
        plane: 'plane-2',
        iat: now,
        exp: now + 60_000,
        nonce: 'nonce-flat-1',
        metadata: { callerCredentials: { authorization: 'Bearer bad' }, safeTag: 'ok' },
        callerCredentials: { authorization: 'Bearer top-bad' },
      } as any,
      secret
    );
    assert.strictEqual('callerCredentials' in flatWithCreds, false);
    assert.strictEqual('callerCredentials' in (flatWithCreds.metadata ?? {}), false);
    assert.strictEqual(flatWithCreds.metadata?.safeTag, 'ok');
    const verifiedFlat = verifySignedSessionEnvelope(flatWithCreds, secret, { now });
    assert.strictEqual(verifiedFlat.tenantId, 't-1');

    const nestedWithCreds = createJAgentSessionEnvelopeSync(
      {
        sessionId: 'sess-nested-1',
        tenantId: 't-1',
        userId: 'u-1',
        userRole: 'team',
        plane: 'plane-2',
        iat: now,
        exp: now + 60_000,
        nonce: 'nonce-nested-1',
        metadata: { callerCredentials: { authorization: 'Bearer nested-meta-bad' }, keep: true },
        callerCredentials: { authorization: 'Bearer nested-top-bad' },
      } as any,
      secret
    );
    assert.strictEqual('callerCredentials' in nestedWithCreds.payload, false);
    assert.strictEqual('callerCredentials' in (nestedWithCreds.payload.metadata ?? {}), false);
    assert.strictEqual(nestedWithCreds.payload.metadata?.keep, true);
    const verifiedNested = verifySignedSessionEnvelope(nestedWithCreds, secret, { now });
    assert.strictEqual(verifiedNested.callerId, 'u-1');

    // Hand-signed envelopes smuggling callerCredentials MUST fail closed with 400 ERR_SESSION_INVALID
    const evilFlatPayload = {
      sessionId: 'evil-flat',
      tenantId: 't-1',
      callerId: 'u-1',
      callerRole: 'team',
      plane: 'plane-2',
      iat: now,
      exp: now + 60_000,
      nonce: 'evil-nonce-1',
      callerCredentials: { authorization: 'Bearer smuggled' },
    };
    const evilFlatSig = createHmac('sha256', Buffer.from(secret, 'utf8'))
      .update(Buffer.from(canonicalizeJson(evilFlatPayload), 'utf8'))
      .digest('hex');
    assert.throws(
      () => verifySignedSessionEnvelope({ ...evilFlatPayload, signature: evilFlatSig } as any, secret, { now }),
      (err: unknown) => err instanceof TaacError && err.code === 'ERR_SESSION_INVALID' && err.statusCode === 400
    );

    const evilNestedMetaPayload = {
      v: 1 as const,
      sessionId: 'evil-nested',
      tenantId: 't-1',
      userId: 'u-1',
      userRole: 'team',
      plane: 'plane-2' as const,
      iat: now,
      exp: now + 60_000,
      nonce: 'evil-nonce-2',
      metadata: { callerCredentials: { cookie: 'sid=smuggled' } },
    };
    const evilNestedSig = createHmac('sha256', Buffer.from(secret, 'utf8'))
      .update(Buffer.from(canonicalizeJson(evilNestedMetaPayload), 'utf8'))
      .digest('hex');
    assert.throws(
      () =>
        verifySignedSessionEnvelope(
          { payload: evilNestedMetaPayload, signature: evilNestedSig } as any,
          secret,
          { now }
        ),
      (err: unknown) => err instanceof TaacError && err.code === 'ERR_SESSION_INVALID' && err.statusCode === 400
    );
  });

  it('transmits per-call ephemeral credentials over Mode 0660 UDS (flat & j-agent wire formats), filters headers, strips args, and scrubs all responses/errors', async () => {
    const observed: Array<{
      phase: 'dryRun' | 'execute' | 'undo';
      enumerable: boolean;
      hasPort: boolean;
      auth: string | undefined;
      cookie: string | undefined;
      apiKey: string | undefined;
      ignoredHeader: string | undefined;
    }> = [];

    const credTool = defineTool({
      id: 'uds.credEcho',
      version: '1.0.0',
      summary: 'Inspect ephemeral caller credentials over UDS',
      mutates: true,
      reversibility: 'reversible',
      policy: { minRole: 'team', requireDryRunBeforeExecute: false, plane: 'plane-2' },
      input: z.object({
        action: z.enum(['ok', 'fail']).default('ok'),
      }),
      output: z.object({
        enumerable: z.boolean(),
        hasPort: z.boolean(),
        leakedEcho: z.string(),
      }),
      dryRun: async (_input, ctx) => {
        const auth = ctx.callerCredentials?.getAuthorization() ?? undefined;
        observed.push({
          phase: 'dryRun',
          enumerable: Object.keys(ctx).includes('callerCredentials'),
          hasPort: isCallerCredentialsPort(ctx.callerCredentials),
          auth,
          cookie: ctx.callerCredentials?.getCookie() ?? undefined,
          apiKey: ctx.callerCredentials?.getExtraHeader('x-api-key') ?? undefined,
          ignoredHeader: ctx.callerCredentials?.getExtraHeader('x-ignored-header') ?? undefined,
        });
        return {
          canExecute: true,
          reversible: true,
          preconditionStateHash: await ctx.computeStateHash(_input),
          summary: `DryRun auth=${auth ?? 'none'}`,
          diff: { before: null, after: { leakedAuth: auth ?? 'none' } },
        };
      },
      execute: async (input, ctx) => {
        const auth = ctx.callerCredentials?.getAuthorization() ?? undefined;
        const cookie = ctx.callerCredentials?.getCookie() ?? undefined;
        const apiKey = ctx.callerCredentials?.getExtraHeader('x-api-key') ?? undefined;
        observed.push({
          phase: 'execute',
          enumerable: Object.keys(ctx).includes('callerCredentials'),
          hasPort: isCallerCredentialsPort(ctx.callerCredentials),
          auth,
          cookie,
          apiKey,
          ignoredHeader: ctx.callerCredentials?.getExtraHeader('x-ignored-header') ?? undefined,
        });

        await ctx.reportProgress?.({
          step: 'cred-step',
          current: 1,
          total: 2,
          percent: 50,
          message: `Progress auth=${auth ?? 'none'} key=${apiKey ?? 'none'}`,
        });

        if (input.action === 'fail') {
          throw new Error(
            `UDS failure auth=${auth ?? 'none'} cookie=${cookie ?? 'none'} key=${apiKey ?? 'none'}`
          );
        }

        return {
          data: {
            enumerable: Object.keys(ctx).includes('callerCredentials'),
            hasPort: isCallerCredentialsPort(ctx.callerCredentials),
            leakedEcho: `auth=${auth ?? 'none'} key=${apiKey ?? 'none'}`,
          },
          undoPayload: { tag: 'undo-1' },
        };
      },
      undo: async (_payload, ctx) => {
        const auth = ctx.callerCredentials?.getAuthorization() ?? undefined;
        observed.push({
          phase: 'undo',
          enumerable: Object.keys(ctx).includes('callerCredentials'),
          hasPort: isCallerCredentialsPort(ctx.callerCredentials),
          auth,
          cookie: ctx.callerCredentials?.getCookie() ?? undefined,
          apiKey: ctx.callerCredentials?.getExtraHeader('x-api-key') ?? undefined,
          ignoredHeader: ctx.callerCredentials?.getExtraHeader('x-ignored-header') ?? undefined,
        });
      },
      goldenTests: [
        {
          name: 'boot-uds-cred',
          mockPorts: () => ({}),
          input: { action: 'ok' },
          expectOutput: (o) => typeof o.hasPort === 'boolean',
        },
      ],
    });

    const tools = [credTool] as const;
    type ToolMap = InferToolMap<typeof tools>;

    const runtime = createRuntime({
      registry: await createRegistry(tools),
      undoLedger: new InMemoryUndoLedger(),
      systemSecret: secret,
    });

    const server = new ResidentServer<ToolMap>({
      runtime,
      socketPath,
      secret,
      allowedCredentialHeaders: ['x-api-key'],
      allowFrameCallerCredentials: true,
      allowCookieForwarding: true,
    });
    await server.start();

    try {
      for (const wireFormat of ['flat', 'j-agent'] as const) {
        observed.length = 0;
        const client = new ResidentClient<ToolMap>({
          socketPath,
          secret,
          wireFormat,
          tenantId: 't-uds-cred',
          callerId: 'u-uds-cred',
          callerRole: 'team',
          plane: 'plane-2',
        });

        try {
          // Verify normalizeResidentMessage strips arg-injected callerCredentials
          const normalized = normalizeResidentMessage(
            {
              id: 'm1',
              type: 'dispatch',
              action: 'execute',
              toolId: 'uds.credEcho',
              args: {
                action: 'ok',
                callerCredentials: { authorization: 'Bearer arg-injected' },
              },
              envelope: client.createEnvelope(),
              plane: 'plane-2',
            },
            runtime.registry
          );
          assert.strictEqual('callerCredentials' in (normalized.args ?? {}), false);

          // 1. Call WITH per-call ephemeral credentials across dryRun -> execute (+ progress) -> undo
          const dryCred = {
            authorization: `Bearer uds-${wireFormat}-dry-secret-111`,
            cookie: `sid=uds-${wireFormat}-cookie-222`,
            extraHeaders: {
              'x-api-key': `uds-${wireFormat}-apikey-333`,
              'x-ignored-header': 'never-forwarded-444',
            },
          };

          const dryRes = await client.dryRunTool(
            'uds.credEcho',
            { action: 'ok' },
            { callerCredentials: dryCred }
          );
          assert.strictEqual(dryRes.ok, true);
          const dryStr = JSON.stringify(dryRes);
          assert.strictEqual(dryStr.includes(`uds-${wireFormat}-dry-secret-111`), false);
          assert.strictEqual(observed.at(-1)?.phase, 'dryRun');
          assert.strictEqual(observed.at(-1)?.enumerable, false);
          assert.strictEqual(observed.at(-1)?.hasPort, true);
          assert.strictEqual(observed.at(-1)?.auth, `Bearer uds-${wireFormat}-dry-secret-111`);
          assert.strictEqual(observed.at(-1)?.apiKey, `uds-${wireFormat}-apikey-333`);
          assert.strictEqual(observed.at(-1)?.ignoredHeader, undefined);

          // Call WITHOUT credentials right after must see NO cached credentials on client
          const cleanDryRes = await client.dryRunTool('uds.credEcho', { action: 'ok' });
          assert.strictEqual(cleanDryRes.ok, true);
          assert.strictEqual(observed.at(-1)?.hasPort, false);
          assert.strictEqual(observed.at(-1)?.auth, undefined);

          // 2. Execute WITH credentials + progress + undo
          const progressSeen: ToolProgressEvent[] = [];
          const execCred = {
            authorization: `Bearer uds-${wireFormat}-exec-secret-555`,
            cookie: `sid=uds-${wireFormat}-cookie-666`,
            extraHeaders: { 'x-api-key': `uds-${wireFormat}-apikey-777` },
          };
          const execRes = await client.executeTool(
            'uds.credEcho',
            { action: 'ok' },
            {
              callerCredentials: execCred,
              onProgress: (ev) => progressSeen.push(ev),
            }
          );
          assert.strictEqual(execRes.ok, true);
          const execStr = JSON.stringify(execRes);
          assert.strictEqual(execStr.includes(`uds-${wireFormat}-exec-secret-555`), false);
          assert.strictEqual(execStr.includes(`uds-${wireFormat}-apikey-777`), false);
          assert.ok(progressSeen.length >= 1);
          assert.strictEqual(JSON.stringify(progressSeen).includes(`uds-${wireFormat}-exec-secret-555`), false);
          assert.strictEqual(JSON.stringify(progressSeen).includes(`uds-${wireFormat}-apikey-777`), false);
          assert.strictEqual(observed.at(-1)?.phase, 'execute');
          assert.strictEqual(observed.at(-1)?.auth, `Bearer uds-${wireFormat}-exec-secret-555`);
          assert.strictEqual(observed.at(-1)?.apiKey, `uds-${wireFormat}-apikey-777`);

          // Follow-up execute WITHOUT credentials must NOT retain previous credentials
          const cleanExecRes = await client.executeTool('uds.credEcho', { action: 'ok' });
          assert.strictEqual(cleanExecRes.ok, true);
          assert.strictEqual(observed.at(-1)?.hasPort, false);
          assert.strictEqual(observed.at(-1)?.auth, undefined);

          // Undo WITH credentials
          const undoToken =
            execRes.undoToken ??
            (execRes.result as { undoToken?: string } | undefined)?.undoToken ??
            (execRes.data as unknown as { undoToken?: string } | undefined)?.undoToken ??
            '';
          assert.ok(undoToken.length > 0, `Expected undoToken on response: ${execStr}`);
          const undoRes = await client.undoToken(undoToken, {
            callerCredentials: { authorization: `Bearer uds-${wireFormat}-undo-secret-888` },
          });
          assert.strictEqual(undoRes.ok, true);
          assert.strictEqual(observed.at(-1)?.phase, 'undo');
          assert.strictEqual(observed.at(-1)?.auth, `Bearer uds-${wireFormat}-undo-secret-888`);

          // 3. Thrown error scrubs credentials from UDS response error payload
          const failRes = await client.executeTool(
            'uds.credEcho',
            { action: 'fail' },
            {
              callerCredentials: {
                authorization: `Bearer uds-${wireFormat}-fail-secret-999`,
                cookie: `sid=uds-${wireFormat}-fail-cookie-000`,
                extraHeaders: { 'x-api-key': `uds-${wireFormat}-fail-key-111` },
              },
            }
          );
          assert.strictEqual(failRes.ok, false);
          const failStr = JSON.stringify(failRes);
          assert.strictEqual(failStr.includes(`uds-${wireFormat}-fail-secret-999`), false);
          assert.strictEqual(failStr.includes(`uds-${wireFormat}-fail-cookie-000`), false);
          assert.strictEqual(failStr.includes(`uds-${wireFormat}-fail-key-111`), false);

          // 4. Reject CRLF / NUL & forbidden identity/hop-by-hop extra headers over UDS
          const crlfRes = await client.executeTool(
            'uds.credEcho',
            { action: 'ok' },
            { callerCredentials: { authorization: 'Bearer bad\r\nX-Injected: 1' } }
          );
          assert.strictEqual(crlfRes.ok, false);
          assert.strictEqual(crlfRes.error?.code, 'ERR_INPUT_VALIDATION_FAILED');

          const spoofHdrRes = await client.executeTool(
            'uds.credEcho',
            { action: 'ok' },
            { callerCredentials: { extraHeaders: { 'x-caller-role': 'admin' } } }
          );
          assert.strictEqual(spoofHdrRes.ok, false);
          assert.strictEqual(spoofHdrRes.error?.code, 'ERR_INPUT_VALIDATION_FAILED');
        } finally {
          await client.close();
        }
      }
    } finally {
      await server.close();
    }
  });

  it('rejects unverified outer frame callerCredentials by default and blocks overriding contextOverrides.callerCredentials (JTAC-06)', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'jtaac-uds-jtac06-'));
    const sockPath1 = path.join(tmpRoot, 'default.sock');
    const sockPath2 = path.join(tmpRoot, 'override.sock');
    const secret = 'jtac06-uds-test-secret-0123456789abcdef';

    const seenAuths: Array<{ auth: string | undefined; cookie: string | undefined }> = [];
    const checkTool = defineTool({
      id: 'uds.jtac06',
      version: '1.0.0',
      summary: 'Check JTAC-06 UDS frame creds',
      mutates: false,
      policy: { minRole: 'team', plane: 'plane-2' },
      input: z.object({ ok: z.boolean().default(true) }),
      output: z.object({ auth: z.string().nullable() }),
      execute: async (_input, ctx) => {
        const auth = ctx.callerCredentials?.getAuthorization() ?? undefined;
        const cookie = ctx.callerCredentials?.getCookie() ?? undefined;
        seenAuths.push({ auth, cookie });
        return { data: { auth: auth ?? null } };
      },
      goldenTests: [
        {
          name: 'boot-jtac06',
          mockPorts: () => ({}),
          input: { ok: true },
          expectOutput: (o) => o.auth === null || typeof o.auth === 'string',
        },
      ],
    });

    const tools = [checkTool] as const;
    type ToolMap = InferToolMap<typeof tools>;
    const runtime = createRuntime({
      registry: await createRegistry(tools),
      undoLedger: new InMemoryUndoLedger(),
      systemSecret: secret,
    });

    // 1. Default ResidentServer (allowFrameCallerCredentials omitted/false) rejects outer frame callerCredentials (403)
    const defaultServer = new ResidentServer<ToolMap>({
      runtime,
      socketPath: sockPath1,
      secret,
    });
    await defaultServer.start();
    const client1 = new ResidentClient<ToolMap>({
      socketPath: sockPath1,
      secret,
      tenantId: 't-jtac06',
      callerId: 'u-jtac06',
      callerRole: 'team',
      plane: 'plane-2',
    });

    try {
      const rejectedFrame = await client1.executeTool(
        'uds.jtac06',
        { ok: true },
        { callerCredentials: { authorization: 'Bearer attacker-frame-secret-123' } }
      );
      assert.strictEqual(rejectedFrame.ok, false);
      assert.strictEqual(rejectedFrame.error?.code, 'ERR_RBAC_DENIED');
      assert.strictEqual(rejectedFrame.error?.status, 403);
      assert.strictEqual(JSON.stringify(rejectedFrame).includes('attacker-frame-secret-123'), false);

      // Clean call without callerCredentials works
      const cleanRes = await client1.executeTool('uds.jtac06', { ok: true });
      assert.strictEqual(cleanRes.ok, true);
      assert.strictEqual(seenAuths.at(-1)?.auth, undefined);
    } finally {
      await client1.close();
      await defaultServer.close();
    }

    // 2. Even with allowFrameCallerCredentials: true, outer frame cannot override server contextOverrides.callerCredentials,
    //    and cookie is omitted unless allowCookieForwarding: true
    seenAuths.length = 0;
    const sockPath3 = path.join(tmpRoot, 'nocookie.sock');
    const noCookieServer = new ResidentServer<ToolMap>({
      runtime,
      socketPath: sockPath3,
      secret,
      allowFrameCallerCredentials: true,
    });
    await noCookieServer.start();
    const client3 = new ResidentClient<ToolMap>({
      socketPath: sockPath3,
      secret,
      tenantId: 't-jtac06-nocookie',
      callerId: 'u-jtac06-nocookie',
      callerRole: 'team',
      plane: 'plane-2',
    });
    try {
      const noCookieRes = await client3.executeTool(
        'uds.jtac06',
        { ok: true },
        {
          callerCredentials: {
            authorization: 'Bearer optin-uds-auth-only',
            cookie: 'sid=blocked-uds-cookie',
          },
        }
      );
      assert.strictEqual(noCookieRes.ok, true);
      assert.strictEqual(seenAuths.at(-1)?.auth, 'Bearer optin-uds-auth-only');
      assert.strictEqual(seenAuths.at(-1)?.cookie, undefined);
    } finally {
      await client3.close();
      await noCookieServer.close();
    }

    seenAuths.length = 0;
    const serverCreds = createCallerCredentialsPort({
      authorization: 'Bearer server-authoritative-token-999',
    });
    const overrideServer = new ResidentServer<ToolMap>({
      runtime,
      socketPath: sockPath2,
      secret,
      allowFrameCallerCredentials: true,
      contextOverrides: { callerCredentials: serverCreds },
    });
    await overrideServer.start();
    const client2 = new ResidentClient<ToolMap>({
      socketPath: sockPath2,
      secret,
      tenantId: 't-jtac06-2',
      callerId: 'u-jtac06-2',
      callerRole: 'team',
      plane: 'plane-2',
    });

    try {
      const overrideAttempt = await client2.executeTool(
        'uds.jtac06',
        { ok: true },
        { callerCredentials: { authorization: 'Bearer frame-override-secret-777' } }
      );
      assert.strictEqual(overrideAttempt.ok, false);
      assert.strictEqual(overrideAttempt.error?.code, 'ERR_RBAC_DENIED');
      assert.strictEqual(overrideAttempt.error?.status, 403);
      assert.strictEqual(JSON.stringify(overrideAttempt).includes('frame-override-secret-777'), false);

      const serverFallbackRes = await client2.executeTool('uds.jtac06', { ok: true });
      assert.strictEqual(serverFallbackRes.ok, true);
      assert.strictEqual(seenAuths.at(-1)?.auth, 'Bearer server-authoritative-token-999');
    } finally {
      await client2.close();
      await overrideServer.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
