import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import {
  toToolJsonSchema,
  toCompactCatalog,
  toCompactCatalogEntry,
  toZoneBHydrationSchema,
  estimateTokenCount,
  blobHandleSchema,
  DEFAULT_THOUGHT_TRIGGERS,
} from '../src/engine/schema.ts';
import {
  BLOB_HANDLE_REGEX,
  isValidBlobHandle,
  formatBlobHandle,
} from '../src/types.ts';
import { TaacError, TAAC_ERROR_CODES } from '../src/errors.ts';
import { ToolRegistry } from '../src/engine/registry.ts';
import { pii } from '../src/policy/pdpl.ts';
import type { ToolDefinition } from '../src/types.ts';

describe('llama-server draft-2020-12 Schema Compiler & Progressive Disclosure', () => {
  const sampleUserTool: ToolDefinition = {
    id: 'user.create',
    version: '1.0.0',
    summary: 'Create a new user account with profile',
    mutates: true,
    policy: { minRole: 'team' },
    input: z.object({
      username: z.string().min(3).max(32),
      email: z.string().email(),
      age: z.number().int().min(18).optional(),
      metadata: z.object({
        role: z.enum(['admin', 'user']),
        tags: z.array(z.string()),
      }),
    }),
    output: z.object({
      id: z.string(),
      success: z.boolean(),
    }),
    execute: async (input) => ({
      data: { id: 'usr_123', success: true },
      undoPayload: { id: 'usr_123' },
    }),
    goldenTests: [
      {
        name: 'creates user',
        input: {
          username: 'tester',
          email: 'test@example.com',
          metadata: { role: 'user', tags: ['dev'] },
        },
        expectOutput: (out) => out.success === true,
      },
    ],
  };

  describe('toToolJsonSchema & draft-2020-12 format', () => {
    it('compiles Zod schema to strict draft-2020-12 LlamaServerToolSchema', () => {
      const toolSchema = toToolJsonSchema(sampleUserTool);

      assert.equal(toolSchema.type, 'function');
      assert.equal(toolSchema.function.name, 'user.create');
      assert.equal(toolSchema.function.description, 'Create a new user account with profile');

      const params = toolSchema.function.parameters;
      assert.equal(params.$schema, 'https://json-schema.org/draft/2020-12/schema');
      assert.equal(params.type, 'object');
      assert.equal(params.additionalProperties, false);

      const props = params.properties as Record<string, any>;
      assert.ok(props.username);
      assert.ok(props.email);
      assert.ok(props.metadata);
      assert.equal(props.metadata.type, 'object');
      assert.equal(props.metadata.additionalProperties, false);
      assert.equal(props.metadata.properties.role.enum[0], 'admin');
    });

    it('enforces grammar_lazy: true and thought triggers', () => {
      const toolSchema = toToolJsonSchema(sampleUserTool);

      assert.equal(toolSchema.grammar_lazy, true);
      assert.deepEqual(toolSchema.grammar_triggers, DEFAULT_THOUGHT_TRIGGERS);
      assert.ok(toolSchema.grammar_triggers.includes('</think>'));
      assert.ok(toolSchema.grammar_triggers.includes('<|thought|>'));
      assert.ok(toolSchema.grammar_triggers.includes('<thought|>'));
      assert.ok(toolSchema.grammar_triggers.includes('</thought>'));
      assert.ok(toolSchema.grammar_triggers.includes('<channel|>'));
    });

    it('supports custom thought triggers override', () => {
      const customTriggers = ['</reasoning>', '<|end_of_thought|>'];
      const toolSchema = toToolJsonSchema(sampleUserTool, {
        thoughtTriggers: customTriggers,
      });

      assert.equal(toolSchema.grammar_lazy, true);
      assert.deepEqual(toolSchema.grammar_triggers, customTriggers);
    });

    it('inlines definitions and strips unsupported keywords', () => {
      const rawWithDefs: ToolDefinition = {
        id: 'invoice.create',
        version: '1.0.0',
        summary: 'Create invoice',
        mutates: true,
        policy: { minRole: 'team' },
        input: {
          $schema: 'https://json-schema.org/draft/2020-12/schema',
          type: 'object',
          $defs: {
            Address: {
              type: 'object',
              properties: { street: { type: 'string' } },
            },
          },
          patternProperties: { '^s_': { type: 'string' } },
          properties: {
            billing: { $ref: '#/$defs/Address' },
          },
        },
        output: z.any(),
        execute: async () => ({ data: {} }),
        goldenTests: [{ name: 't1', input: {}, expectOutput: () => true }],
      };

      const toolSchema = toToolJsonSchema(rawWithDefs);
      const params = toolSchema.function.parameters;

      // $defs and patternProperties must be stripped
      assert.equal(params.$defs, undefined);
      assert.equal(params.patternProperties, undefined);

      // Inlined definition
      const billing = (params.properties as any).billing;
      assert.equal(billing.$ref, undefined);
      assert.equal(billing.type, 'object');
      assert.ok(billing.properties.street);
      assert.equal(billing.additionalProperties, false);
    });
  });

  describe('Zone A Compact Catalog (<= 15 tokens/tool)', () => {
    it('formats a single tool descriptor within <= 15 tokens', () => {
      const entry = toCompactCatalogEntry(sampleUserTool);
      assert.ok(entry.includes('user.create'));
      assert.ok(entry.includes('[mut]'));

      const tokens = estimateTokenCount(entry);
      assert.ok(
        tokens <= 15,
        `Zone A tool entry exceeded 15 tokens: got ${tokens} tokens for "${entry}"`
      );
    });

    it('generates Zone A catalog for 50 tools within <= 750 tokens total (<= 15 tok/tool)', async () => {
      const tools: ToolDefinition[] = [];
      for (let i = 1; i <= 50; i++) {
        tools.push({
          id: `mod.tool_${i}`,
          version: '1.0.0',
          summary: `Execute action ${i} on system`,
          mutates: i % 2 === 0,
          policy: { minRole: 'user' },
          input: z.object({ id: z.string() }),
          output: z.object({ ok: z.boolean() }),
          execute: async () => ({ data: { ok: true } }),
          goldenTests: [{ name: 'gt', input: { id: 'x' }, expectOutput: () => true }],
        });
      }

      // Test with ToolDefinition array
      const catalog = toCompactCatalog(tools);
      const lines = catalog.split('\n');
      assert.equal(lines.length, 50);

      for (let i = 0; i < lines.length; i++) {
        const lineTokens = estimateTokenCount(lines[i]!);
        assert.ok(
          lineTokens <= 15,
          `Line ${i} exceeded 15 tokens: ${lineTokens} tokens ("${lines[i]}")`
        );
      }

      const totalTokens = estimateTokenCount(catalog);
      assert.ok(
        totalTokens <= 750,
        `Total 50-tool catalog exceeded 750 tokens: got ${totalTokens} tokens`
      );
    });

    it('generates Zone A catalog from a ToolRegistry instance', async () => {
      const registry = new ToolRegistry();
      await registry.registerTool(sampleUserTool);

      const catalog = toCompactCatalog(registry);
      assert.ok(catalog.includes('user.create'));
      assert.ok(estimateTokenCount(catalog) <= 15);
    });

    it('throws TaacError (HTTP 400) when compact catalog entry exceeds 15 tokens', () => {
      const bloatedTool: ToolDefinition = {
        id: 'invoice.extremely_long_tool_identifier_that_takes_up_many_characters',
        version: '1.0.0',
        summary: 'This is an exceedingly verbose summary intended specifically to blow past the 15 token budget ceiling of Zone A',
        mutates: true,
        policy: { minRole: 'user' },
        input: z.object({ id: z.string() }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true } }),
        goldenTests: [{ name: 't1', input: { id: 'x' }, expectOutput: () => true }],
      };

      assert.throws(
        () => toCompactCatalogEntry(bloatedTool),
        (err: any) => {
          assert.equal(err instanceof TaacError, true);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED);
          assert.equal(err.statusCode, 400);
          assert.match(err.message, /exceeds Zone A budget/);
          return true;
        }
      );
    });
  });

  describe('Blob Handle Validation & Format (Phase 4.5)', () => {
    it('validates 64-hex SHA-256 blob handles via isValidBlobHandle', () => {
      const validHash = 'a'.repeat(64);
      const validHandle = `blob:sha256:${validHash}`;
      assert.equal(isValidBlobHandle(validHandle), true);
      assert.match(validHandle, BLOB_HANDLE_REGEX);

      assert.equal(isValidBlobHandle('blob:sha256:short'), false);
      assert.equal(isValidBlobHandle('sha256:' + validHash), false);
      assert.equal(isValidBlobHandle('blob:md5:' + validHash), false);
      assert.equal(isValidBlobHandle(null), false);
      assert.equal(isValidBlobHandle(123), false);
      assert.equal(isValidBlobHandle('AQZKAFRlY2g='), false); // Raw Base64 rejected
    });

    it('formats 64-hex SHA-256 digest into canonical blob handle', () => {
      const hex = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      assert.equal(formatBlobHandle(hex), `blob:sha256:${hex}`);
      assert.equal(formatBlobHandle(hex.toUpperCase()), `blob:sha256:${hex}`);

      assert.throws(() => formatBlobHandle('too_short'), /Invalid SHA-256 hex digest/);
      assert.throws(() => formatBlobHandle('not-hex-chars!'.repeat(5)), /Invalid SHA-256 hex digest/);
    });

    it('validates blob handles with Zod blobHandleSchema', () => {
      const validHash = 'b'.repeat(64);
      const validHandle = `blob:sha256:${validHash}`;
      assert.equal(blobHandleSchema.parse(validHandle), validHandle);

      assert.throws(() => blobHandleSchema.parse('invalid_handle'));
      assert.throws(() => blobHandleSchema.parse('blob:sha256:12345'));
    });
  });

  describe('Zone B Active Hydration Schema (<= 850 tokens)', () => {
    it('hydrated tool schema is strictly <= 850 tokens', () => {
      const hydrated = toZoneBHydrationSchema(sampleUserTool);
      const jsonStr = JSON.stringify(hydrated, null, 2);
      const tokens = estimateTokenCount(jsonStr);

      assert.ok(
        tokens <= 850,
        `Zone B active schema exceeded 850 tokens: got ${tokens} tokens`
      );
    });

    it('widens pii()-tagged regex/email schemas in Zone B hydration to accept pii_ref handles while keeping toToolJsonSchema raw by default', () => {
      const piiTool: ToolDefinition = {
        id: 'citizen.verify',
        version: '1.0.0',
        summary: 'Verify citizen record',
        mutates: false,
        input: z.object({
          nationalId: pii(z.string().regex(/^[12]\d{9}$/), { category: 'saudi_national_id' }),
          email: pii(z.string().email(), { category: 'email' }),
        }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true } }),
        goldenTests: [
          {
            name: 'verifies-citizen',
            input: { nationalId: '1088776655', email: 'citizen@example.sa' },
            expectOutput: (o) => o.ok === true,
          },
        ],
      };

      const raw = toToolJsonSchema(piiTool);
      const rawProps = raw.function.parameters.properties as Record<string, any>;
      assert.equal(rawProps.nationalId.pattern, '^[12]\\d{9}$');
      assert.equal(rawProps.email.format, 'email');

      const zoneB = toZoneBHydrationSchema(piiTool);
      const zoneBProps = zoneB.function.parameters.properties as Record<string, any>;
      const idRegex = new RegExp(zoneBProps.nationalId.pattern);
      const emailRegex = new RegExp(zoneBProps.email.pattern);
      assert.equal(idRegex.test('1088776655'), true);
      assert.equal(idRegex.test('pii_ref:0123456789abcdef'), true);
      assert.equal(idRegex.test('bad-id'), false);
      assert.equal(emailRegex.test('citizen@example.sa'), true);
      assert.equal(emailRegex.test('pii_ref:fedcba9876543210'), true);
      assert.equal(zoneBProps.email.format, undefined);
    });
  });
});
