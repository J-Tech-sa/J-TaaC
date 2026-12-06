/**
 * J-Tech Tools-as-a-Core (J-TaaC) — ZATCA Invoice Slice
 * JTAC-65: Dev /ui Signed Session Cookie Auth & Fail-Closed REST Tests
 */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  startZatcaUnifiedServer,
  type ZatcaUnifiedServerInstance,
} from '../src/server/unified.ts';

function extractSessionCookie(res: Response): { rawHeader: string; cookiePair: string } {
  const setCookies =
    typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : [res.headers.get('set-cookie') ?? ''].filter(Boolean);
  const matching = setCookies.find((c) => c.startsWith('taac_ui_session='));
  assert.ok(matching, `Expected Set-Cookie starting with taac_ui_session=, got ${JSON.stringify(setCookies)}`);
  const cookiePair = matching.split(';', 1)[0]!;
  return { rawHeader: matching, cookiePair };
}

describe('JTAC-65: Dev /ui Signed Session Cookie Auth', () => {
  const servers: ZatcaUnifiedServerInstance[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop()!;
      await srv.close();
    }
  });

  it('1. default startZatcaUnifiedServer() issues HttpOnly SameSite=Lax Path=/ taac_ui_session cookie on GET /ui, /, /dashboard', async () => {
    const unified = await startZatcaUnifiedServer({
      port: 0,
      host: '127.0.0.1',
      dbPath: ':memory:',
    });
    servers.push(unified);

    for (const path of ['/ui', '/', '/dashboard']) {
      const res = await fetch(`${unified.url}${path}`);
      assert.strictEqual(res.status, 200);
      const { rawHeader, cookiePair } = extractSessionCookie(res);
      assert.ok(rawHeader.includes('HttpOnly'), `Expected HttpOnly flag on ${path}`);
      assert.ok(rawHeader.includes('SameSite=Lax'), `Expected SameSite=Lax flag on ${path}`);
      assert.ok(rawHeader.includes('Path=/'), `Expected Path=/ flag on ${path}`);
      assert.match(cookiePair, /^taac_ui_session=[A-Za-z0-9_-]+\.[a-f0-9]{64}$/);
    }

    // Non-UI routes must NOT set a UI session cookie
    const healthRes = await fetch(`${unified.url}/health`);
    assert.strictEqual(healthRes.status, 200);
    assert.strictEqual(healthRes.headers.get('set-cookie'), null);

    const catRes = await fetch(unified.catalogUrl);
    assert.strictEqual(catRes.status, 200);
    assert.strictEqual(catRes.headers.get('set-cookie'), null);
    const catBody = (await catRes.json()) as { total: number };
    assert.strictEqual(catBody.total, 2, 'Unauthenticated REST catalog defaults to read-only user role (2 tools)');
  });

  it('2. allows same-origin UI session cookie to run dry-run -> execute -> undo across all 3 mutating tools without defaultCallerRole override', async () => {
    const unified = await startZatcaUnifiedServer({
      port: 0,
      host: '127.0.0.1',
      dbPath: ':memory:',
    });
    servers.push(unified);

    const uiRes = await fetch(unified.uiUrl);
    assert.strictEqual(uiRes.status, 200);
    const { cookiePair } = extractSessionCookie(uiRes);

    const sameOriginHeaders = {
      'content-type': 'application/json',
      cookie: cookiePair,
      origin: unified.url,
      'sec-fetch-site': 'same-origin',
    };

    // Catalog sees all 5 tools under signed team UI session
    const catRes = await fetch(unified.catalogUrl, { headers: { cookie: cookiePair } });
    assert.strictEqual(catRes.status, 200);
    const catBody = (await catRes.json()) as { total: number };
    assert.strictEqual(catBody.total, 5);

    // 2.1 customer.register: dry-run -> execute -> (keep for invoice tests, test undo on temp customer too)
    const tempCustPayload = {
      id: 'cust-ui-undo-temp',
      name: 'Temp Undo Customer',
      nationalId: '1011111111',
      iban: 'SA0380000000608010167519',
      phone: '0501111111',
      email: 'temp@ui.sa',
    };
    const tempDryRes = await fetch(`${unified.apiUrl}/tools/customer.register/dry-run`, {
      method: 'POST',
      headers: sameOriginHeaders,
      body: JSON.stringify(tempCustPayload),
    });
    assert.strictEqual(tempDryRes.status, 200);
    const tempDryJson = (await tempDryRes.json()) as { dryRunApprovalToken: string };

    const tempExecRes = await fetch(`${unified.apiUrl}/tools/customer.register/execute`, {
      method: 'POST',
      headers: sameOriginHeaders,
      body: JSON.stringify({ ...tempCustPayload, dryRunApprovalToken: tempDryJson.dryRunApprovalToken }),
    });
    assert.strictEqual(tempExecRes.status, 200);
    const tempExecJson = (await tempExecRes.json()) as { data: { customerId: string }; undoToken: string };

    const tempUndoRes = await fetch(`${unified.apiUrl}/tools/customer.register/undo`, {
      method: 'POST',
      headers: sameOriginHeaders,
      body: JSON.stringify({ undoToken: tempExecJson.undoToken }),
    });
    assert.strictEqual(tempUndoRes.status, 200);
    assert.strictEqual(((await tempUndoRes.json()) as { status: string }).status, 'UNDONE');

    // Register primary customer for invoice issuance and discount tests
    const custPayload = {
      id: 'cust-ui-main',
      name: 'Example Customer',
      nationalId: '1022222222',
      iban: 'SA0380000000608010167519',
      phone: '0502222222',
      email: 'customer.ui@example.sa',
    };
    const custDryRes = await fetch(`${unified.apiUrl}/tools/customer.register/dry-run`, {
      method: 'POST',
      headers: sameOriginHeaders,
      body: JSON.stringify(custPayload),
    });
    assert.strictEqual(custDryRes.status, 200);
    const custDryJson = (await custDryRes.json()) as { dryRunApprovalToken: string };

    const custExecRes = await fetch(`${unified.apiUrl}/tools/customer.register/execute`, {
      method: 'POST',
      headers: sameOriginHeaders,
      body: JSON.stringify({ ...custPayload, dryRunApprovalToken: custDryJson.dryRunApprovalToken }),
    });
    assert.strictEqual(custExecRes.status, 200);
    const custExecJson = (await custExecRes.json()) as { undoToken: string };

    // 2.2 invoice.issueZatca: dry-run -> execute
    const invPayload = {
      invoiceId: 'inv-ui-main',
      sellerName: 'J-Tech Sovereign LLC',
      vatNumber: '300000000000003',
      customerId: custPayload.id,
      subtotalHalalas: 20000,
    };
    const invDryRes = await fetch(`${unified.apiUrl}/tools/invoice.issueZatca/dry-run`, {
      method: 'POST',
      headers: sameOriginHeaders,
      body: JSON.stringify(invPayload),
    });
    assert.strictEqual(invDryRes.status, 200);
    const invDryJson = (await invDryRes.json()) as { dryRunApprovalToken: string };

    const invExecRes = await fetch(`${unified.apiUrl}/tools/invoice.issueZatca/execute`, {
      method: 'POST',
      headers: sameOriginHeaders,
      body: JSON.stringify({ ...invPayload, dryRunApprovalToken: invDryJson.dryRunApprovalToken }),
    });
    assert.strictEqual(invExecRes.status, 200);
    const invExecJson = (await invExecRes.json()) as { data: { zatcaTlvBlob: string }; undoToken: string };
    assert.match(invExecJson.data.zatcaTlvBlob, /^blob:sha256:[a-f0-9]{64}$/);

    // 2.3 invoice.applyDiscount: dry-run -> execute -> undo
    const discPayload = {
      invoiceId: invPayload.invoiceId,
      discountHalalas: 2000,
      reason: 'UI Session Partner Discount',
    };
    const discDryRes = await fetch(`${unified.apiUrl}/tools/invoice.applyDiscount/dry-run`, {
      method: 'POST',
      headers: sameOriginHeaders,
      body: JSON.stringify(discPayload),
    });
    assert.strictEqual(discDryRes.status, 200);
    const discDryJson = (await discDryRes.json()) as { dryRunApprovalToken: string };

    const discExecRes = await fetch(`${unified.apiUrl}/tools/invoice.applyDiscount/execute`, {
      method: 'POST',
      headers: sameOriginHeaders,
      body: JSON.stringify({ ...discPayload, dryRunApprovalToken: discDryJson.dryRunApprovalToken }),
    });
    assert.strictEqual(discExecRes.status, 200);
    const discExecJson = (await discExecRes.json()) as { undoToken: string };

    const discUndoRes = await fetch(`${unified.apiUrl}/tools/invoice.applyDiscount/undo`, {
      method: 'POST',
      headers: sameOriginHeaders,
      body: JSON.stringify({ undoToken: discExecJson.undoToken }),
    });
    assert.strictEqual(discUndoRes.status, 200);
    assert.strictEqual(((await discUndoRes.json()) as { status: string }).status, 'UNDONE');

    // Undo issued invoice cleanly
    const invUndoRes = await fetch(`${unified.apiUrl}/tools/invoice.issueZatca/undo`, {
      method: 'POST',
      headers: sameOriginHeaders,
      body: JSON.stringify({ undoToken: invExecJson.undoToken }),
    });
    assert.strictEqual(invUndoRes.status, 200);
    assert.strictEqual(((await invUndoRes.json()) as { status: string }).status, 'UNDONE');

    assert.ok(custExecJson.undoToken);
  });

  it('3. fails closed with 403 ERR_RBAC_DENIED without cookie or with tampered cookie, and blocks cross-site / foreign Origin requests', async () => {
    const sharedSecret = crypto.randomBytes(32).toString('hex');
    const unified = await startZatcaUnifiedServer({
      port: 0,
      host: '127.0.0.1',
      dbPath: ':memory:',
      systemSecret: sharedSecret,
    });
    servers.push(unified);

    const otherServer = await startZatcaUnifiedServer({
      port: 0,
      host: '127.0.0.1',
      dbPath: ':memory:',
      systemSecret: sharedSecret,
    });
    servers.push(otherServer);

    const uiRes = await fetch(unified.uiUrl);
    const { cookiePair: validCookie } = extractSessionCookie(uiRes);

    const otherUiRes = await fetch(otherServer.uiUrl);
    const { cookiePair: otherServerCookie } = extractSessionCookie(otherUiRes);

    const customerBody = JSON.stringify({
      name: 'Unauthorized Caller',
      nationalId: '1033333333',
      iban: 'SA0380000000608010167519',
      phone: '0503333333',
      email: 'unauth@example.sa',
    });

    // 3.1 Missing cookie -> 403 ERR_RBAC_DENIED
    const noCookieRes = await fetch(`${unified.apiUrl}/tools/customer.register/dry-run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: customerBody,
    });
    assert.strictEqual(noCookieRes.status, 403);
    assert.strictEqual(((await noCookieRes.json()) as { error: { code: string } }).error.code, 'ERR_RBAC_DENIED');

    // 3.2 Tampered cookie signature / payload / cross-server replay -> 403 ERR_RBAC_DENIED
    const [cookieName, rawToken] = validCookie.split('=');
    const [payloadB64, sigHex] = rawToken!.split('.');
    const flippedSig = `${sigHex!.slice(0, -1)}${sigHex!.endsWith('0') ? '1' : '0'}`;
    const tamperedSigCookie = `${cookieName}=${payloadB64}.${flippedSig}`;
    const forgedAdminPayload = Buffer.from(
      JSON.stringify({ tenantId: 'tenant-sa-01', callerId: 'attacker', callerRole: 'admin', nonce: 'fake' }),
      'utf8'
    ).toString('base64url');
    const tamperedPayloadCookie = `${cookieName}=${forgedAdminPayload}.${sigHex}`;

    for (const badCookie of [tamperedSigCookie, tamperedPayloadCookie, `${cookieName}=malformed`, otherServerCookie]) {
      const badCookieRes = await fetch(`${unified.apiUrl}/tools/customer.register/dry-run`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: badCookie },
        body: customerBody,
      });
      assert.strictEqual(badCookieRes.status, 403);
      assert.strictEqual(
        ((await badCookieRes.json()) as { error: { code: string } }).error.code,
        'ERR_RBAC_DENIED'
      );
    }

    // 3.3 Valid cookie + Sec-Fetch-Site: cross-site -> blocked 403 on POST and never elevates role on GET
    const crossSitePost = await fetch(`${unified.apiUrl}/tools/customer.register/dry-run`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: validCookie,
        'sec-fetch-site': 'cross-site',
      },
      body: customerBody,
    });
    assert.strictEqual(crossSitePost.status, 403);
    const crossSiteCode = ((await crossSitePost.json()) as { error: { code: string } }).error.code;
    assert.ok(crossSiteCode === 'ERR_RBAC_DENIED' || crossSiteCode === 'ERR_FORBIDDEN');

    const crossSiteCat = await fetch(unified.catalogUrl, {
      headers: { cookie: validCookie, 'sec-fetch-site': 'cross-site' },
    });
    assert.strictEqual(crossSiteCat.status, 200);
    assert.strictEqual(((await crossSiteCat.json()) as { total: number }).total, 2);

    // 3.4 Valid cookie + foreign Origin: https://evil.example -> blocked 403 on POST and never elevates role on GET
    const evilOriginPost = await fetch(`${unified.apiUrl}/tools/customer.register/dry-run`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: validCookie,
        origin: 'https://evil.example',
      },
      body: customerBody,
    });
    assert.strictEqual(evilOriginPost.status, 403);
    const evilOriginCode = ((await evilOriginPost.json()) as { error: { code: string } }).error.code;
    assert.ok(evilOriginCode === 'ERR_RBAC_DENIED' || evilOriginCode === 'ERR_FORBIDDEN');

    const evilOriginCat = await fetch(unified.catalogUrl, {
      headers: { cookie: validCookie, origin: 'https://evil.example' },
    });
    assert.strictEqual(evilOriginCat.status, 200);
    assert.strictEqual(((await evilOriginCat.json()) as { total: number }).total, 2);

    // 3.5 Direct app.fetch check bypassing HTTP CSRF middleware confirms contextFactory itself rejects cross-site / foreign Origin -> ERR_RBAC_DENIED
    const directRes = await unified.app.fetch(
      new Request(`${unified.apiUrl}/tools/customer.register/dry-run`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: validCookie,
          'sec-fetch-site': 'cross-site',
        },
        body: customerBody,
      })
    );
    assert.strictEqual(directRes.status, 403);
  });
});
