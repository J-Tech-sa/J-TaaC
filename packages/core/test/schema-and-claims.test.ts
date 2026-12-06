// SPDX-License-Identifier: Apache-2.0
/**
 * Schema Compilation, Claim Inspection & Standard Schema Validation Tests (JTAC-17, JTAC-48, JTAC-50)
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import {
  defineTool,
  toToolJsonSchema,
  toOutputJsonSchema,
  toStrictOpenAiToolSchema,
  toZoneBHydrationSchema,
  validateStandardOrZodSchema,
  getDeclaredInputKeys,
  stripUnverifiedClaimKeys,
  pii,
  ToolRegistry,
  TaacError,
  TAAC_ERROR_CODES,
} from '../src/index.ts';
import type { ToolDefinition } from '../src/types.ts';

describe('Schema Compiler, Claims Unwrapping & Standard Schema Fail-Closed Gate', () => {
  describe('JTAC-17: Zod v4 transform/pipe/date/bigint JSON Schema compilation', () => {
    it('compiles z.date(), z.coerce.date(), z.bigint(), .transform(), and .pipe() without throwing', () => {
      const richTool = defineTool({
        id: 'ledger.scheduleEntry',
        version: '1.0.0',
        summary: 'Schedule dated ledger entry',
        mutates: true,
        policy: { minRole: 'team' },
        input: z.object({
          effectiveAt: z.date().describe('Effective timestamp'),
          settledAt: z.coerce.date().describe('Settlement date'),
          amountHalalas: z.bigint().describe('Amount in halalas'),
          trimmedCode: z
            .string()
            .min(2)
            .transform((s) => s.trim().toUpperCase()),
          pipedTag: z.string().pipe(z.string().min(3)),
          label: z.string().optional(),
        }),
        output: z.object({
          recordedAt: z.date().describe('Recorded timestamp'),
          totalHalalas: z.bigint().describe('Total halalas'),
          normalized: z.string().pipe(z.string().max(32)),
          transformedNote: z.string().transform((v) => v.length),
        }),
        execute: async () => ({
          data: {
            recordedAt: new Date('2026-01-01T00:00:00Z'),
            totalHalalas: 100n,
            normalized: 'OK',
            transformedNote: 'done',
          },
          undoPayload: {},
        }),
        undo: async () => {},
      });

      const compiled = toToolJsonSchema(richTool);
      const props = compiled.function.parameters.properties as Record<string, any>;

      assert.deepEqual(props.effectiveAt, {
        description: 'Effective timestamp',
        type: 'string',
        format: 'date-time',
      });
      assert.deepEqual(props.settledAt, {
        description: 'Settlement date',
        type: 'string',
        format: 'date-time',
      });
      assert.deepEqual(props.amountHalalas, {
        description: 'Amount in halalas',
        type: 'string',
        pattern: '^-?\\d+$',
      });
      assert.equal(props.trimmedCode.type, 'string');
      assert.equal(props.trimmedCode.minLength, 2);
      assert.equal(props.pipedTag.type, 'string');
      assert.equal(props.label.type, 'string');

      const zoneB = toZoneBHydrationSchema(richTool);
      assert.equal((zoneB.function.parameters.properties as any).amountHalalas.pattern, '^-?\\d+$');

      const outSchema = toOutputJsonSchema(richTool) as Record<string, any>;
      assert.ok(outSchema);
      assert.equal(outSchema.properties.recordedAt.type, 'string');
      assert.equal(outSchema.properties.recordedAt.format, 'date-time');
      assert.equal(outSchema.properties.recordedAt.description, 'Recorded timestamp');
      assert.equal(outSchema.properties.totalHalalas.type, 'string');
      assert.equal(outSchema.properties.totalHalalas.pattern, '^-?\\d+$');
      assert.equal(outSchema.properties.normalized.type, 'string');
      assert.equal(outSchema.properties.normalized.maxLength, 32);

      const strict = toStrictOpenAiToolSchema(richTool);
      const strictProps = strict.function.parameters.properties as Record<string, any>;
      assert.equal(strict.function.strict, true);
      assert.equal(strict.function.parameters.$schema, undefined);
      assert.equal(strictProps.effectiveAt.type, 'string');
      assert.equal(strictProps.effectiveAt.format, undefined);
      assert.equal(strictProps.amountHalalas.type, 'string');
      assert.equal(strictProps.amountHalalas.pattern, undefined);
      assert.deepEqual(strictProps.label.type, ['string', 'null']);
    });
  });

  describe('JTAC-17: claims.ts unwraps pipe, transform, preprocess, and legacy ZodEffects', () => {
    it('detects declared claim keys and strips undeclared ones across transform, pipe, preprocess, and ZodEffects', () => {
      const transformedTool: ToolDefinition = {
        id: 'claims.transformed',
        version: '1.0.0',
        summary: 'Transformed input tool',
        mutates: false,
        policy: { minRole: 'user' },
        input: z
          .object({
            name: z.string(),
            callerRole: z.string(),
          })
          .transform((v) => ({ ...v, computed: true })),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true } }),
      };

      const declaredTransformed = getDeclaredInputKeys(transformedTool);
      assert.equal(declaredTransformed.has('name'), true);
      assert.equal(declaredTransformed.has('callerRole'), true);
      assert.equal(declaredTransformed.has('tenantId'), false);

      const stripped1 = stripUnverifiedClaimKeys(
        { name: 'Example User', callerRole: 'user', tenantId: 'evil-tenant', stepUpConfirmed: true },
        transformedTool
      ) as Record<string, unknown>;
      assert.equal(stripped1.name, 'Example User');
      assert.equal(stripped1.callerRole, 'user');
      assert.equal('tenantId' in stripped1, false);
      assert.equal('stepUpConfirmed' in stripped1, false);

      const preprocessedTool: ToolDefinition = {
        id: 'claims.preprocess',
        version: '1.0.0',
        summary: 'Preprocessed input tool',
        mutates: false,
        policy: { minRole: 'user' },
        input: z.preprocess(
          (val) => val,
          z.object({
            recordId: z.string(),
            tenantId: z.string(),
          })
        ),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true } }),
      };

      const declaredPre = getDeclaredInputKeys(preprocessedTool);
      assert.equal(declaredPre.has('recordId'), true);
      assert.equal(declaredPre.has('tenantId'), true);

      const stripped2 = stripUnverifiedClaimKeys(
        { recordId: 'rec-1', tenantId: 't-1', callerRole: 'admin' },
        preprocessedTool
      ) as Record<string, unknown>;
      assert.equal(stripped2.tenantId, 't-1');
      assert.equal('callerRole' in stripped2, false);

      const pipedTool: ToolDefinition = {
        id: 'claims.piped',
        version: '1.0.0',
        summary: 'Piped input tool',
        mutates: false,
        policy: { minRole: 'user' },
        input: z
          .object({
            query: z.string(),
          })
          .transform((v) => ({ ...v, callerRole: 'admin' }))
          .pipe(
            z.object({
              query: z.string(),
              callerRole: z.string(),
            })
          ),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true } }),
      };

      // callerRole is NOT accepted on input of the first stage, so untrusted callerRole must still be stripped!
      const strippedPiped = stripUnverifiedClaimKeys(
        { query: 'test', callerRole: 'admin' },
        pipedTool
      ) as Record<string, unknown>;
      assert.equal(strippedPiped.query, 'test');
      assert.equal('callerRole' in strippedPiped, false);

      const legacyEffectsTool: ToolDefinition = {
        id: 'claims.legacyEffects',
        version: '1.0.0',
        summary: 'Legacy ZodEffects input tool',
        mutates: false,
        policy: { minRole: 'user' },
        input: {
          _def: {
            typeName: 'ZodEffects',
            schema: z.object({
              documentId: z.string(),
              callerId: z.string(),
            }),
          },
        } as any,
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true } }),
      };

      const declaredLegacy = getDeclaredInputKeys(legacyEffectsTool);
      assert.equal(declaredLegacy.has('documentId'), true);
      assert.equal(declaredLegacy.has('callerId'), true);
      const strippedLegacy = stripUnverifiedClaimKeys(
        { documentId: 'd1', callerId: 'u1', callerRole: 'admin' },
        legacyEffectsTool
      ) as Record<string, unknown>;
      assert.equal(strippedLegacy.callerId, 'u1');
      assert.equal('callerRole' in strippedLegacy, false);
    });
  });

  describe('JTAC-17: validateStandardOrZodSchema rejects { issues: [] }', () => {
    it('fails closed when Standard Schema returns { issues: [] } without value', async () => {
      const brokenStd = {
        '~standard': {
          version: 1 as const,
          vendor: 'empty-issues-test',
          validate() {
            return { issues: [] };
          },
        },
      };

      await assert.rejects(
        () => validateStandardOrZodSchema(brokenStd, { any: 'input' }),
        (err: any) => {
          assert.ok(err instanceof Error);
          assert.ok(Array.isArray(err.issues));
          assert.equal(err.issues.length, 0);
          return true;
        }
      );

      const missingValueStd = {
        '~standard': {
          version: 1 as const,
          vendor: 'missing-value-test',
          validate() {
            return {};
          },
        },
      };

      await assert.rejects(() => validateStandardOrZodSchema(missingValueStd, { any: 'input' }));

      const registry = new ToolRegistry();
      await assert.rejects(
        () =>
          registry.registerTool({
            id: 'std.emptyIssues',
            version: '1.0.0',
            summary: 'Reject empty issues failure',
            mutates: false,
            policy: { minRole: 'user' },
            input: brokenStd,
            output: z.object({ ok: z.boolean() }),
            execute: async () => ({ data: { ok: true } }),
            goldenTests: [{ name: 't', input: {}, expectOutput: () => true }],
          }),
        (err: any) =>
          err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_TOOL_UNVERIFIED
      );
    });
  });

  describe('JTAC-50: Plain Standard Schema v1 ~standard leak prevention', () => {
    it('never leaks ~standard metadata when Standard Schema omits jsonSchema', () => {
      const plainStd = {
        '~standard': {
          version: 1 as const,
          vendor: 'valibot-no-json-schema',
          validate(v: unknown) {
            return { value: v };
          },
        },
      };

      const tool: ToolDefinition = {
        id: 'std.plainNoJson',
        version: '1.0.0',
        summary: 'Plain standard schema tool',
        mutates: false,
        policy: { minRole: 'user' },
        input: plainStd,
        output: plainStd,
        execute: async (v) => ({ data: v }),
      };

      const compiled = toToolJsonSchema(tool);
      assert.equal('~standard' in compiled.function.parameters, false);
      assert.equal(JSON.stringify(compiled).includes('~standard'), false);
      assert.deepEqual(compiled.function.parameters, {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'object',
        properties: {},
        additionalProperties: false,
      });

      const strict = toStrictOpenAiToolSchema(tool);
      assert.equal(JSON.stringify(strict).includes('~standard'), false);
      assert.deepEqual(strict.function.parameters, {
        type: 'object',
        properties: {},
        required: [],
        additionalProperties: false,
      });

      const zoneB = toZoneBHydrationSchema(tool);
      assert.equal(JSON.stringify(zoneB).includes('~standard'), false);

      const outputSchema = toOutputJsonSchema(tool);
      assert.equal(outputSchema, undefined);
    });
  });

  describe('JTAC-48: Strict OpenAI metadata stripping & keyword normalization', () => {
    it('strips all internal UI/PII .meta() keys from LLM schemas without stripping identically named property keys', () => {
      const metaTool = defineTool({
        id: 'meta.stripCheck',
        version: '1.0.0',
        summary: 'Check internal meta key stripping',
        mutates: false,
        policy: { minRole: 'user' },
        input: z.object({
          nationalId: pii(
            z
              .string()
              .regex(/^[12]\d{9}$/)
              .meta({
                label: 'National ID',
                labelAr: 'الهوية الوطنية',
                placeholder: '1xxxxxxxxx',
                maskedPlaceholder: '1******890',
                'x-taac-label': 'NID',
                'x-taac-labelAr': 'هوية',
                'x-taac-placeholder': '1...',
              }),
            { category: 'saudi_national_id' }
          ),
          attachment: z.string().meta({
            fieldType: 'blob',
            'x-taac-fieldType': 'blob',
            accept: 'application/pdf',
            maxBytes: 1024,
            isBlobHandle: true,
          }),
          customerId: z.string().meta({
            lookupToolId: 'customer.list',
            'x-taac-lookupToolId': 'customer.list',
            lookupValueKey: 'id',
            lookupLabelKey: 'name',
            lookupLabelArKey: 'nameAr',
            lookupInput: { activeOnly: true },
          }),
          // User-defined property literally named "label" and "accept" must remain intact!
          label: z.string(),
          accept: z.boolean(),
        }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true } }),
      });

      const raw = toToolJsonSchema(metaTool);
      const rawStr = JSON.stringify(raw);
      for (const forbidden of [
        'x-taac-pii',
        'fieldType',
        'x-taac-fieldType',
        'maxBytes',
        'labelAr',
        'x-taac-label',
        'x-taac-labelAr',
        'placeholder',
        'x-taac-placeholder',
        'maskedPlaceholder',
        'lookupToolId',
        'x-taac-lookupToolId',
        'lookupValueKey',
        'lookupLabelKey',
        'lookupLabelArKey',
        'lookupInput',
        'isBlobHandle',
      ]) {
        assert.equal(rawStr.includes(`"${forbidden}"`), false, `Leaked key: ${forbidden}`);
      }
      assert.equal(rawStr.includes('"pii"'), false, 'Leaked "pii" key');
      const rawProps = raw.function.parameters.properties as Record<string, any>;
      assert.ok(rawProps.label, 'Property literally named "label" must survive');
      assert.ok(rawProps.accept, 'Property literally named "accept" must survive');

      const strictWithHandles = toStrictOpenAiToolSchema(metaTool, { allowPiiRefHandles: true });
      const strictProps = strictWithHandles.function.parameters.properties as Record<string, any>;
      assert.match(String(strictProps.nationalId.description), /pii_ref:<16hex>/);
      assert.equal(strictProps.nationalId.pattern, undefined);
      assert.equal(strictWithHandles.function.parameters.$schema, undefined);
    });
  });
});
