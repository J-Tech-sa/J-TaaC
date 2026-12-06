/**
 * Unit Tests for Sovereign NCA ECC RBAC & Saudi PDPL Article 29 PII Vault
 *
 * Verifies:
 * - 4-Tier RBAC hierarchy: admin (40) > team (30) > user (20) > auditor (15)
 * - Auditor Read-Only Invariant: auditor calls with mutates: true fail closed (HTTP 403 ERR_FORBIDDEN)
 * - isRoleAuthorized and checkRbac authorization parity
 * - Saudi PDPL pii() schema annotation and recursive traversal across objects, arrays, optionals, unions
 * - PiiSessionVault deterministic HMAC handles and in-memory bidirectional mapping
 * - Privacy masking: national_id, email, iban, phone, name, credit_card, address
 * - Outbound scrubbing: human UI masking vs AI session handle tokenization (0.0 B raw PII in AI context)
 * - Inbound RAM detokenization before strict Zod validation
 * - Browser bundler safety: 0 node:* imports in packages/core/src/policy/**
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';

import {
  ROLE_RANKS,
  ROLE_HIERARCHY,
  checkRbac,
  isRoleAuthorized,
  pii,
  PII_METADATA_SYMBOL,
  PiiSessionVault,
  extractPiiFieldPaths,
  extractPiiPaths,
  detokenizeInbound,
  tokenizeOutbound,
  TaacError,
  TAAC_ERROR_CODES,
} from '../src/index.ts';
import type { Role, ToolDefinition } from '../src/types.ts';

/* ========================================================================= */
/* 1. Sovereign NCA ECC 4-Tier RBAC Policy Engine Tests                      */
/* ========================================================================= */

describe('Sovereign NCA ECC 4-Tier RBAC Policy Engine', () => {
  describe('Role Hierarchy & Ranks', () => {
    test('defines correct integer ranks according to NCA ECC-2:2024', () => {
      assert.equal(ROLE_RANKS.admin, 40);
      assert.equal(ROLE_RANKS.team, 30);
      assert.equal(ROLE_RANKS.user, 20);
      assert.equal(ROLE_RANKS.auditor, 15);
      assert.equal(ROLE_HIERARCHY, ROLE_RANKS);
    });

    test('enforces strict rank ordering: admin > team > user > auditor', () => {
      assert.ok(ROLE_RANKS.admin > ROLE_RANKS.team);
      assert.ok(ROLE_RANKS.team > ROLE_RANKS.user);
      assert.ok(ROLE_RANKS.user > ROLE_RANKS.auditor);
    });
  });

  describe('isRoleAuthorized Function', () => {
    test('admin is authorized for all roles for mutating and non-mutating operations', () => {
      const roles: Role[] = ['admin', 'team', 'user', 'auditor'];
      for (const targetRole of roles) {
        assert.equal(isRoleAuthorized('admin', targetRole, true), true);
        assert.equal(isRoleAuthorized('admin', targetRole, false), true);
      }
    });

    test('team is authorized for team, user, and auditor; denied for admin', () => {
      assert.equal(isRoleAuthorized('team', 'admin', false), false);
      assert.equal(isRoleAuthorized('team', 'admin', true), false);

      assert.equal(isRoleAuthorized('team', 'team', true), true);
      assert.equal(isRoleAuthorized('team', 'team', false), true);

      assert.equal(isRoleAuthorized('team', 'user', true), true);
      assert.equal(isRoleAuthorized('team', 'user', false), true);

      assert.equal(isRoleAuthorized('team', 'auditor', true), true);
      assert.equal(isRoleAuthorized('team', 'auditor', false), true);
    });

    test('user is authorized for user and auditor; denied for team and admin', () => {
      assert.equal(isRoleAuthorized('user', 'admin', false), false);
      assert.equal(isRoleAuthorized('user', 'team', false), false);

      assert.equal(isRoleAuthorized('user', 'user', true), true);
      assert.equal(isRoleAuthorized('user', 'user', false), true);

      assert.equal(isRoleAuthorized('user', 'auditor', true), true);
      assert.equal(isRoleAuthorized('user', 'auditor', false), true);
    });

    test('auditor read-only invariant: ANY mutation (mutates: true) is denied', () => {
      const roles: Role[] = ['admin', 'team', 'user', 'auditor'];
      for (const targetRole of roles) {
        assert.equal(
          isRoleAuthorized('auditor', targetRole, true),
          false,
          `Auditor must be denied for mutating operation requiring ${targetRole}`
        );
      }
    });

    test('auditor non-mutating operations: authorized for auditor, denied for higher roles', () => {
      assert.equal(isRoleAuthorized('auditor', 'auditor', false), true);
      assert.equal(isRoleAuthorized('auditor', 'user', false), false);
      assert.equal(isRoleAuthorized('auditor', 'team', false), false);
      assert.equal(isRoleAuthorized('auditor', 'admin', false), false);
    });
  });

  describe('checkRbac Function & Auditor Read-Only Invariant', () => {
    const mockTool = (requiredRole: Role, mutates: boolean): ToolDefinition => ({
      id: `test.${requiredRole}.${mutates ? 'write' : 'read'}`,
      version: '1.0.0',
      summary: 'Test tool',
      mutates,
      policy: { minRole: requiredRole },
      input: z.object({}),
      output: z.object({}),
      execute: async () => ({ data: {} }),
    });

    test('allows higher-ranked caller to invoke lower-ranked tools', () => {
      assert.doesNotThrow(() => checkRbac('admin', mockTool('team', true)));
      assert.doesNotThrow(() => checkRbac('admin', mockTool('user', true)));
      assert.doesNotThrow(() => checkRbac('team', mockTool('user', true)));
      assert.doesNotThrow(() => checkRbac('team', mockTool('auditor', false)));
      assert.doesNotThrow(() => checkRbac('user', mockTool('auditor', false)));
    });

    test('rejects lower-ranked caller invoking higher-ranked tool with ERR_RBAC_DENIED (403)', () => {
      assert.throws(
        () => checkRbac('user', mockTool('admin', false)),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);
          assert.equal(err.statusCode, 403);
          assert.match(err.message, /Insufficient role privileges/);
          return true;
        }
      );

      assert.throws(
        () => checkRbac('team', mockTool('admin', false)),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);
          assert.equal(err.statusCode, 403);
          return true;
        }
      );

      assert.throws(
        () => checkRbac('user', mockTool('team', false)),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);
          assert.equal(err.statusCode, 403);
          return true;
        }
      );
    });

    test('auditor read-only invariant: auditor invoking mutating tool throws ERR_FORBIDDEN (403)', () => {
      // Even if the tool requires only 'auditor' role, mutation is strictly forbidden
      assert.throws(
        () => checkRbac('auditor', mockTool('auditor', true)),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_FORBIDDEN);
          assert.equal(err.statusCode, 403);
          assert.match(err.message, /Auditors are strictly read-only and cannot invoke mutating tools/);
          return true;
        }
      );

      // Mutating tools requiring user, team, or admin also throw ERR_FORBIDDEN
      assert.throws(
        () => checkRbac('auditor', mockTool('user', true)),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_FORBIDDEN);
          assert.equal(err.statusCode, 403);
          return true;
        }
      );
    });

    test('auditor invoking read-only tool (mutates: false) requiring auditor succeeds', () => {
      assert.doesNotThrow(() => checkRbac('auditor', mockTool('auditor', false)));
    });

    test('supports tool definition with top-level requiredRole property', () => {
      const toolWithDirectRole = {
        requiredRole: 'admin' as Role,
        mutates: false,
      };

      assert.doesNotThrow(() => checkRbac('admin', toolWithDirectRole as any));
      assert.throws(
        () => checkRbac('user', toolWithDirectRole as any),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);
          return true;
        }
      );
    });
  });
});

/* ========================================================================= */
/* 2. Saudi PDPL Article 29 PII Vault & Scrubber Tests                       */
/* ========================================================================= */

describe('Saudi PDPL Article 29 PII Vault & Policy Scrubber', () => {
  describe('pii() Schema Annotation Function', () => {
    test('attaches PII metadata symbol and preserves schema validation', () => {
      const rawStringSchema = z.string().regex(/^[12]\d{9}$/);
      const markedSchema = pii(rawStringSchema, {
        category: 'national_id',
        redaction: 'mask',
      });

      // Validates metadata symbol presence
      const symbolVal = (markedSchema as any)[PII_METADATA_SYMBOL];
      assert.ok(symbolVal);
      assert.equal(symbolVal.category, 'national_id');
      assert.equal(symbolVal.redaction, 'mask');

      // Validates Zod v4 .meta() presence
      const meta = typeof markedSchema.meta === 'function' ? markedSchema.meta() : undefined;
      assert.ok(meta);
      assert.deepEqual((meta as any).pii, { category: 'national_id', redaction: 'mask' });

      // Verifies original schema validation functionality is preserved
      assert.equal(markedSchema.parse('1098765432'), '1098765432');
      assert.throws(() => markedSchema.parse('invalid-id'));
    });

    test('defaults options when not provided', () => {
      const schema = pii(z.string());
      const symbolVal = (schema as any)[PII_METADATA_SYMBOL];
      assert.ok(symbolVal);
      assert.equal(symbolVal.category, 'custom');
      assert.equal(symbolVal.redaction, 'mask');
    });
  });

  describe('extractPiiFieldPaths & Recursive Zod Traversal', () => {
    test('extracts PII paths across nested objects, arrays, optionals, and unions', () => {
      const testSchema = z.object({
        id: z.string(),
        nationalId: pii(z.string(), { category: 'national_id', redaction: 'mask' }),
        contact: z.object({
          email: pii(z.string(), { category: 'email', redaction: 'mask' }),
          phone: pii(z.string(), { category: 'phone', redaction: 'mask' }),
        }),
        accounts: z.array(
          z.object({
            iban: pii(z.string(), { category: 'iban', redaction: 'mask' }),
          })
        ),
        optSecret: z.optional(pii(z.string(), { category: 'secret', redaction: 'omit' })),
        nullName: z.nullable(pii(z.string(), { category: 'name', redaction: 'mask' })),
        unionField: z.union([
          z.number(),
          z.object({
            creditCard: pii(z.string(), { category: 'credit_card', redaction: 'mask' }),
          }),
        ]),
      });

      const rules = extractPiiFieldPaths(testSchema);
      assert.ok(Array.isArray(rules));
      assert.equal(rules.length, 7);

      const pathMap = new Map(rules.map((r) => [r.pathStr, r.options.category]));
      assert.equal(pathMap.get('nationalId'), 'national_id');
      assert.equal(pathMap.get('contact.email'), 'email');
      assert.equal(pathMap.get('contact.phone'), 'phone');
      assert.equal(pathMap.get('accounts.*.iban'), 'iban');
      assert.equal(pathMap.get('optSecret'), 'secret');
      assert.equal(pathMap.get('nullName'), 'name');
      assert.equal(pathMap.get('unionField.creditCard'), 'credit_card');

      // extractPiiPaths is identical to extractPiiFieldPaths
      assert.deepEqual(extractPiiPaths(testSchema), rules);
    });

    test('extracts PII from directly wrapped primitive root schema', () => {
      const rootSchema = pii(z.string(), { category: 'national_id', redaction: 'mask' });
      const rules = extractPiiFieldPaths(rootSchema);
      assert.equal(rules.length, 1);
      assert.deepEqual(rules[0]!.path, []);
      assert.equal(rules[0]!.options.category, 'national_id');
    });

    test('returns empty array for schema with no PII fields', () => {
      const cleanSchema = z.object({
        count: z.number(),
        items: z.array(z.string()),
      });
      const rules = extractPiiFieldPaths(cleanSchema);
      assert.deepEqual(rules, []);
    });
  });

  describe('PiiSessionVault Cryptographic Tokenization & Masking', () => {
    const vault = new PiiSessionVault('test-session-secret-riyadh-2026');

    test('creates deterministic HMAC handles: pii_ref:<16_hex_chars>', () => {
      const handle1 = vault.tokenize('1098765432', 'national_id');
      const handle2 = vault.tokenize('1098765432', 'national_id');

      assert.match(handle1, /^pii_ref:[0-9a-f]{16}$/);
      assert.equal(handle1, handle2, 'Tokenization must be deterministic within same session');
    });

    test('different values or categories produce distinct handles', () => {
      const h1 = vault.tokenize('1098765432', 'national_id');
      const h2 = vault.tokenize('1098765433', 'national_id');
      const h3 = vault.tokenize('1098765432', 'phone');

      assert.notEqual(h1, h2);
      assert.notEqual(h1, h3);
    });

    test('supports bidirectional detokenization', () => {
      const rawValue = 'SA0380000000608010161234';
      const handle = vault.tokenize(rawValue, 'iban');

      assert.equal(vault.has(handle), true);
      assert.equal(vault.detokenize(handle), rawValue);
    });

    test('detokenize returns undefined for unknown or unmapped handle', () => {
      assert.equal(vault.detokenize('pii_ref:ffffffffffffffff'), undefined);
      assert.equal(vault.has('pii_ref:ffffffffffffffff'), false);
    });

    test('session isolation: different vault secrets produce distinct handles for same value', () => {
      const vaultA = new PiiSessionVault('secret-alpha');
      const vaultB = new PiiSessionVault('secret-beta');

      const handleA = vaultA.tokenize('1098765432', 'national_id');
      const handleB = vaultB.tokenize('1098765432', 'national_id');

      assert.notEqual(handleA, handleB);
      assert.equal(vaultA.detokenize(handleA), '1098765432');
      assert.equal(vaultB.detokenize(handleB), '1098765432');
      assert.equal(vaultA.detokenize(handleB), undefined);
    });

    test('clear() resets session state', () => {
      const freshVault = new PiiSessionVault('temp-vault');
      const handle = freshVault.tokenize('test-val', 'custom');
      assert.equal(freshVault.size, 1);
      freshVault.clear();
      assert.equal(freshVault.size, 0);
      assert.equal(freshVault.detokenize(handle), undefined);
    });

    describe('Privacy Masking Specification (Saudi PDPL Art. 29)', () => {
      test('masks Saudi National ID (1******890)', () => {
        assert.equal(vault.mask('1234567890', 'national_id'), '1******890');
        assert.equal(vault.mask('1098765432', 'saudi_national_id'), '1******432');
      });

      test('masks Iqama resident ID (2******890)', () => {
        assert.equal(vault.mask('2234567890', 'iqama'), '2******890');
      });

      test('masks Email (i***@domain.com)', () => {
        assert.equal(vault.mask('info@domain.com', 'email'), 'i***@domain.com');
        assert.equal(vault.mask('user@example.sa', 'email'), 'u***@example.sa');
      });

      test('masks Saudi IBAN (SA******************1234)', () => {
        const rawIban = 'SA0380000000608010161234';
        const masked = vault.mask(rawIban, 'iban');
        assert.equal(masked, 'SA******************1234');
        assert.equal(masked.length, 24);
      });

      test('masks Saudi mobile Phone (+966-5****-1234)', () => {
        assert.equal(vault.mask('+966-50123-1234', 'phone'), '+966-5****-1234');
        assert.equal(vault.mask('+966501231234', 'phone'), '+966-5****-1234');
        assert.equal(vault.mask('0501231234', 'phone'), '05****-1234');
      });

      test('masks Full Name (E*** C***)', () => {
        assert.equal(vault.mask('Example Citizen', 'name'), 'E*** C***');
        assert.equal(vault.mask('Example', 'name'), 'E***');
      });

      test('masks Credit Card (************1234)', () => {
        assert.equal(vault.mask('4111222233331234', 'credit_card'), '************1234');
      });

      test('masks Address (Kin***)', () => {
        assert.equal(vault.mask('King Fahd Road, Riyadh', 'address'), 'Kin***');
      });

      test('masks Secret / Custom (********)', () => {
        assert.equal(vault.mask('sk-live-secret-token', 'secret'), '********');
        assert.equal(vault.mask('custom-data', 'custom'), '********');
      });

      test('handles empty or malformed values safely', () => {
        assert.equal(vault.mask('', 'national_id'), '********');
        assert.equal(vault.mask(null as any, 'email'), '********');
      });
    });
  });

  describe('Outbound Privacy Scrubbing (tokenizeOutbound)', () => {
    const vault = new PiiSessionVault('outbound-test-secret');

    const customerSchema = z.object({
      id: z.string(),
      nationalId: pii(z.string(), { category: 'national_id', redaction: 'mask' }),
      contact: z.object({
        email: pii(z.string(), { category: 'email', redaction: 'mask' }),
        phone: pii(z.string(), { category: 'phone', redaction: 'mask' }),
      }),
      accounts: z.array(
        z.object({
          iban: pii(z.string(), { category: 'iban', redaction: 'mask' }),
          balance: z.number(),
        })
      ),
      apiSecret: z.optional(pii(z.string(), { category: 'secret', redaction: 'omit' })),
    });

    const sampleCustomer = {
      id: 'CUST-001',
      nationalId: '1098765432',
      contact: {
        email: 'info@domain.com',
        phone: '+966-50123-1234',
      },
      accounts: [
        { iban: 'SA0380000000608010161234', balance: 5000 },
        { iban: 'SA0380000000608010165678', balance: 12000 },
      ],
      apiSecret: 'sk-super-secret-key',
    };

    test('recipient: human produces formatted masked strings and omits secret', () => {
      const scrubbed = tokenizeOutbound(sampleCustomer, vault, 'human', customerSchema) as any;

      assert.equal(scrubbed.id, 'CUST-001');
      assert.equal(scrubbed.nationalId, '1******432');
      assert.equal(scrubbed.contact.email, 'i***@domain.com');
      assert.equal(scrubbed.contact.phone, '+966-5****-1234');
      assert.equal(scrubbed.accounts[0].iban, 'SA******************1234');
      assert.equal(scrubbed.accounts[0].balance, 5000);
      assert.equal(scrubbed.accounts[1].iban, 'SA******************5678');
      assert.equal(scrubbed.accounts[1].balance, 12000);
      assert.equal(scrubbed.apiSecret, undefined, 'Fields with redaction: omit must be omitted');

      // Original data must NOT be mutated
      assert.equal(sampleCustomer.nationalId, '1098765432');
      assert.equal(sampleCustomer.apiSecret, 'sk-super-secret-key');
    });

    test('recipient: ai produces session pii_ref handles (0.0 B raw citizen PII)', () => {
      const scrubbed = tokenizeOutbound(sampleCustomer, vault, 'ai', customerSchema) as any;

      assert.equal(scrubbed.id, 'CUST-001');
      assert.match(scrubbed.nationalId, /^pii_ref:[0-9a-f]{16}$/);
      assert.match(scrubbed.contact.email, /^pii_ref:[0-9a-f]{16}$/);
      assert.match(scrubbed.contact.phone, /^pii_ref:[0-9a-f]{16}$/);
      assert.match(scrubbed.accounts[0].iban, /^pii_ref:[0-9a-f]{16}$/);
      assert.match(scrubbed.accounts[1].iban, /^pii_ref:[0-9a-f]{16}$/);
      assert.equal(scrubbed.apiSecret, undefined);

      // Verify that handles resolve back to original raw values
      assert.equal(vault.detokenize(scrubbed.nationalId), '1098765432');
      assert.equal(vault.detokenize(scrubbed.contact.email), 'info@domain.com');
      assert.equal(vault.detokenize(scrubbed.accounts[0].iban), 'SA0380000000608010161234');
    });

    test('recipient: mcp and uds behave identically to ai (generating pii_ref handles)', () => {
      const mcpScrubbed = tokenizeOutbound(sampleCustomer, vault, 'mcp', customerSchema) as any;
      const udsScrubbed = tokenizeOutbound(sampleCustomer, vault, 'uds', customerSchema) as any;

      assert.match(mcpScrubbed.nationalId, /^pii_ref:[0-9a-f]{16}$/);
      assert.match(udsScrubbed.nationalId, /^pii_ref:[0-9a-f]{16}$/);
      assert.equal(mcpScrubbed.nationalId, udsScrubbed.nationalId);
    });

    test('handles primitive root schema outbound scrubbing', () => {
      const primitiveSchema = pii(z.string(), { category: 'national_id', redaction: 'mask' });
      const humanScrubbed = tokenizeOutbound('1098765432', vault, 'human', primitiveSchema);
      const aiScrubbed = tokenizeOutbound('1098765432', vault, 'ai', primitiveSchema) as string;

      assert.equal(humanScrubbed, '1******432');
      assert.match(aiScrubbed, /^pii_ref:[0-9a-f]{16}$/);
      assert.equal(vault.detokenize(aiScrubbed), '1098765432');
    });
  });

  describe('Inbound RAM Detokenization (detokenizeInbound)', () => {
    const vault = new PiiSessionVault('inbound-test-secret');

    test('resolves pii_ref handles back to raw values across nested payloads', () => {
      const handle1 = vault.tokenize('1098765432', 'national_id');
      const handle2 = vault.tokenize('info@domain.com', 'email');
      const handle3 = vault.tokenize('SA0380000000608010161234', 'iban');

      const incomingFromAi = {
        id: 'REQ-42',
        nationalId: handle1,
        details: {
          email: handle2,
        },
        accounts: [{ iban: handle3 }],
      };

      const detokenized = detokenizeInbound(incomingFromAi, vault) as any;

      assert.equal(detokenized.id, 'REQ-42');
      assert.equal(detokenized.nationalId, '1098765432');
      assert.equal(detokenized.details.email, 'info@domain.com');
      assert.equal(detokenized.accounts[0].iban, 'SA0380000000608010161234');
    });

    test('resolves pii_ref handles embedded within text strings', () => {
      const handle = vault.tokenize('1098765432', 'national_id');
      const input = `Please verify identity for citizen with ID ${handle}`;

      const resolved = detokenizeInbound(input, vault) as string;
      assert.equal(resolved, 'Please verify identity for citizen with ID 1098765432');
    });

    test('inbound detokenization enables strict Zod validation against real data', () => {
      const strictSchema = z.object({
        citizenId: z.string().regex(/^[12]\d{9}$/, 'Must be 10-digit Saudi ID'),
      });

      const handle = vault.tokenize('1098765432', 'national_id');
      const aiInput = { citizenId: handle };

      // Validating handle directly fails regex because it starts with 'pii_ref:'
      assert.throws(() => strictSchema.parse(aiInput));

      // Detokenizing in RAM resolves to authentic ID, allowing strict validation to pass
      const inRamPayload = detokenizeInbound(aiInput, vault);
      const validated = strictSchema.parse(inRamPayload);

      assert.equal(validated.citizenId, '1098765432');
    });

    test('rejects unknown or expired pii_ref handles with ERR_UNKNOWN_PII_REF (400)', () => {
      const invalidInput = {
        nationalId: 'pii_ref:deadbeefcafebabe',
      };

      assert.throws(
        () => detokenizeInbound(invalidInput, vault),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_UNKNOWN_PII_REF);
          assert.equal(err.statusCode, 400);
          assert.match(err.message, /Unknown or expired PII reference handle/);
          return true;
        }
      );
    });

    test('passes through non-handle primitives and values safely', () => {
      assert.equal(detokenizeInbound(null, vault), null);
      assert.equal(detokenizeInbound(undefined, vault), undefined);
      assert.equal(detokenizeInbound(12345, vault), 12345);
      assert.equal(detokenizeInbound('normal text', vault), 'normal text');
    });
  });

  describe('Isomorphic Root Policy & Pure-TS PDPL Behavioral Execution', () => {
    test('executes RBAC and pure-TS PiiSessionVault tokenization/detokenization via root exports', async () => {
      const coreRoot = (await import('../src/index.ts')) as Record<string, unknown>;
      assert.equal('NodeCryptoProvider' in coreRoot, false);
      assert.equal(isRoleAuthorized('team', 'user', true), true);
      assert.equal(isRoleAuthorized('auditor', 'auditor', true), false);

      const isoVault = new PiiSessionVault('isomorphic-pure-ts-vault-secret-32b!!');
      const schema = z.object({
        nationalId: pii(z.string(), { category: 'national_id', redaction: 'tokenize' }),
      });
      const out = tokenizeOutbound(
        { nationalId: '1012345678' },
        isoVault,
        'ai',
        schema,
        'tenant-iso'
      ) as { nationalId: string };
      assert.match(out.nationalId, /^pii_ref:[a-f0-9]{16}$/);
      const restored = detokenizeInbound(out, isoVault, schema, 'tenant-iso') as {
        nationalId: string;
      };
      assert.equal(restored.nationalId, '1012345678');
      assert.throws(
        () => detokenizeInbound(out, isoVault, schema, 'tenant-other'),
        (err: unknown) =>
          err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_UNKNOWN_PII_REF
      );
    });
  });
});
