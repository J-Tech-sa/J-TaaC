import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  TaacError,
  TAAC_ERROR_CODES,
  createCallerCredentialsPort,
  extractCallerCredentialsFromHeaders,
  scrubCredentialsFromString,
  stripCallerCredentialsDeep,
  scrubCredentialsFromError,
} from '../src/index.ts';

describe('Phase 13 Wave 3 Stage 3.1 — Core Credentials Edge Hardening (JTAC-38)', () => {
  it('scrubs 3-5 char Bearer payloads, extraHeaders, and credential-bearing cookie secrets while excluding generic <6 char cookies', () => {
    const creds = createCallerCredentialsPort({
      authorization: 'Bearer x9k',
      cookie: 'sid=a7b; auth_token="t9q1"; __Host-sess=z4w2x; theme=dark; lang=en',
      extraHeaders: {
        'x-api-key': 'k9z',
      },
    });

    const secrets = creds.getSensitiveValues();
    assert.ok(secrets.includes('Bearer x9k'));
    assert.ok(secrets.includes('x9k'));
    assert.ok(secrets.includes('k9z'));
    assert.ok(secrets.includes('sid=a7b'));
    assert.ok(secrets.includes('a7b'));
    assert.ok(secrets.includes('auth_token="t9q1"'));
    assert.ok(secrets.includes('t9q1'));
    assert.ok(secrets.includes('__Host-sess=z4w2x'));
    assert.ok(secrets.includes('z4w2x'));

    // Generic / UI preference cookies <6 chars are NOT added as scrub needles
    assert.strictEqual(secrets.includes('dark'), false);
    assert.strictEqual(secrets.includes('en'), false);

    const scrubbed = scrubCredentialsFromString(
      'auth=x9k key=k9z raw=a7b full=sid=a7b tok=t9q1 sess=z4w2x theme=dark mode=dark',
      creds
    );
    assert.strictEqual(
      scrubbed,
      'auth=[REDACTED] key=[REDACTED] raw=[REDACTED] full=[REDACTED] tok=[REDACTED] sess=[REDACTED] [REDACTED] mode=dark'
    );
    assert.strictEqual(scrubbed.includes('x9k'), false);
    assert.strictEqual(scrubbed.includes('k9z'), false);
    assert.strictEqual(scrubbed.includes('a7b'), false);
    assert.strictEqual(scrubbed.includes('t9q1'), false);
    assert.strictEqual(scrubbed.includes('z4w2x'), false);

    const deep = stripCallerCredentialsDeep(
      {
        msg: 'Failed auth x9k with apiKey k9z and cookie t9q1',
        callerCredentials: creds,
      },
      creds
    );
    assert.deepStrictEqual(deep, {
      msg: 'Failed auth [REDACTED] with apiKey [REDACTED] and cookie [REDACTED]',
    });

    const err = scrubCredentialsFromError(
      new Error('Rejected Bearer x9k / k9z / a7b'),
      creds
    );
    assert.strictEqual(err.message.includes('x9k'), false);
    assert.strictEqual(err.message.includes('k9z'), false);
    assert.strictEqual(err.message.includes('a7b'), false);

    // 2-char payloads stay below MIN_SECRET_LENGTH=3
    const tooShort = createCallerCredentialsPort({
      authorization: 'Bearer xy',
      cookie: 'sid=ab',
      extraHeaders: { 'x-api-key': 'k1' },
    });
    assert.strictEqual(tooShort.getSensitiveValues().includes('xy'), false);
    assert.strictEqual(tooShort.getSensitiveValues().includes('ab'), false);
    assert.strictEqual(tooShort.getSensitiveValues().includes('k1'), false);
  });

  it('skips standard cookie attributes and trivial HTTP auth schemes so normal prose is not corrupted', () => {
    const credsWithAttrs = createCallerCredentialsPort({
      authorization: 'Bearer bearer',
      cookie:
        'sid=k9x; path=/admin; domain=.example.com; samesite=lax; HttpOnly; Secure; max-age=3600; expires=Wed, 21 Oct 2026 07:28:00 GMT',
    });

    const secrets = credsWithAttrs.getSensitiveValues();
    assert.ok(secrets.includes('k9x'));
    assert.strictEqual(secrets.includes('bearer'), false);
    assert.strictEqual(secrets.includes('path'), false);
    assert.strictEqual(secrets.includes('path=/admin'), false);
    assert.strictEqual(secrets.includes('/admin'), false);
    assert.strictEqual(secrets.includes('domain'), false);
    assert.strictEqual(secrets.includes('.example.com'), false);
    assert.strictEqual(secrets.includes('samesite'), false);
    assert.strictEqual(secrets.includes('samesite=lax'), false);
    assert.strictEqual(secrets.includes('lax'), false);
    assert.strictEqual(secrets.includes('HttpOnly'), false);
    assert.strictEqual(secrets.includes('Secure'), false);
    assert.strictEqual(secrets.includes('max-age=3600'), false);
    assert.strictEqual(secrets.includes('3600'), false);

    for (const trivialScheme of ['Basic', 'bearer', 'DIGEST']) {
      const trivialCreds = createCallerCredentialsPort({ authorization: trivialScheme });
      assert.deepStrictEqual(trivialCreds.getSensitiveValues(), []);
    }

    const attrValuesCreds = createCallerCredentialsPort({
      cookie: 'auth=lax; token=strict; secret=none',
    });
    assert.strictEqual(attrValuesCreds.getSensitiveValues().includes('lax'), false);
    assert.strictEqual(attrValuesCreds.getSensitiveValues().includes('strict'), false);
    assert.strictEqual(attrValuesCreds.getSensitiveValues().includes('none'), false);

    const prose = 'Use bearer or basic or digest over strict path domain samesite lax none httponly secure k9x';
    assert.strictEqual(
      scrubCredentialsFromString(prose, credsWithAttrs),
      'Use bearer or basic or digest over strict path domain samesite lax none httponly secure [REDACTED]'
    );
  });

  it('hardens __proto__, constructor, and prototype across header bags, allowlists, outbound headers, and cookie parsing', () => {
    // 1. toOutboundHeaders skips proto keys safely while preserving {} & Object.prototype
    const creds = createCallerCredentialsPort({
      extraHeaders: { 'x-api-key': 'safe-key-123' },
    });
    const skipped = creds.toOutboundHeaders([
      ' __proto__ ',
      'constructor',
      '  PROTOTYPE  ',
      'x-forwarded-for',
    ]);
    assert.deepStrictEqual(skipped, {});
    assert.strictEqual(Object.getPrototypeOf(skipped), Object.prototype);
    assert.strictEqual(({} as Record<string, unknown>).polluted, undefined);

    // 2. normalizeAllowedHeaderSet & createCallerCredentialsPort reject proto keys
    for (const bad of ['__proto__', ' __proto__ ', 'CONSTRUCTOR', 'prototype']) {
      assert.throws(
        () => createCallerCredentialsPort({ allowedHeaders: [bad] }),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED &&
          err.statusCode === 400
      );
      assert.throws(
        () => createCallerCredentialsPort({ extraHeaders: { [bad]: 'evil' } }),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED &&
          err.statusCode === 400
      );
      assert.throws(
        () => extractCallerCredentialsFromHeaders({ 'x-api-key': 'k9x' }, { allowedHeaders: [bad] }),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED &&
          err.statusCode === 400
      );
    }

    // 3. extractCallerCredentialsFromHeaders ignores proto entries in untrusted header bags
    const protoBag = JSON.parse(
      '{"__proto__":"evil-proto"," constructor ":"evil-ctor","prototype":"evil-pt","x-api-key":"k9x"}'
    ) as Record<string, string>;
    const extracted = extractCallerCredentialsFromHeaders(protoBag);
    assert.ok(extracted);
    assert.deepStrictEqual(extracted.toOutboundHeaders(), { 'x-api-key': 'k9x' });
    assert.strictEqual(({} as Record<string, unknown>).polluted, undefined);

    // 4. Cookie & auth parsing ignores __proto__ / constructor / prototype token names
    const protoCookieCreds = createCallerCredentialsPort({
      authorization: '__proto__ fakeToken123',
      cookie: '__proto__=evilCookieSecret; constructor=evilCtorVal; prototype=evilProtoVal; sid=ok9',
    });
    const cookieSecrets = protoCookieCreds.getSensitiveValues();
    assert.strictEqual(cookieSecrets.includes('fakeToken123'), false);
    assert.strictEqual(cookieSecrets.includes('evilCookieSecret'), false);
    assert.strictEqual(cookieSecrets.includes('evilCtorVal'), false);
    assert.strictEqual(cookieSecrets.includes('evilProtoVal'), false);
    assert.ok(cookieSecrets.includes('ok9'));
    assert.ok(cookieSecrets.includes('sid=ok9'));

    const onlyProtoCookieCreds = createCallerCredentialsPort({
      cookie: '__proto__=onlyProtoVal; path=/; HttpOnly',
    });
    assert.deepStrictEqual(onlyProtoCookieCreds.getSensitiveValues(), []);
  });
});
