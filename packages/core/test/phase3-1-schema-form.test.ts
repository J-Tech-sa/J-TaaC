// SPDX-License-Identifier: Apache-2.0
/**
 * Dedicated Phase 3.1 Regression Suite:
 * - JTAC-17: Zod v4 .transform(), .pipe(), z.date(), z.coerce.date(), z.bigint(), claims unwrapping, Standard Schema { issues: [] }
 * - JTAC-48: Strict OpenAI normalization (records, prefixItems, const, root unions, unsupported keywords, UI/PII meta stripping, pii_ref description hint)
 * - JTAC-50: Plain Standard Schema v1 without jsonSchema (~standard never leaks)
 * - JTAC-53: toUiFormDescriptor rich Zod v4 types & .pipe(pii(...)) Saudi PDPL Art. 29 metadata propagation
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
  toUiFormDescriptor,
  introspectField,
  pii,
} from '../src/index.ts';

describe('Phase 3.1 Stage 3.1 — Schema Compiler & Auto-UI Form Descriptor', () => {
  describe('JTAC-48: Complete OpenAI Strict Schema Normalization', () => {
    it('normalizes z.record, heterogeneous/homogeneous z.tuple, z.literal const, and strips all unsupported keywords', () => {
      const complexTool = defineTool({
        id: 'strict.complexTypes',
        version: '1.0.0',
        summary: 'Complex OpenAI strict normalization test',
        mutates: false,
        policy: { minRole: 'user' },
        input: z.object({
          kind: z.literal('PAYMENT'),
          attributes: z.record(
            z.string(),
            z.object({
              phone: pii(z.string().min(8).max(15), { category: 'phone' }),
              note: z.string().default('n/a'),
            })
          ),
          samePair: z.tuple([z.string().min(2), z.string().max(10)]),
          mixedPair: z.tuple([
            z.string().regex(/^[A-Z]+$/),
            z.number().int().min(1).max(99).multipleOf(2),
          ]),
          createdAt: z.date(),
          sequenceNo: z.bigint(),
        }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true } }),
      });

      const strict = toStrictOpenAiToolSchema(complexTool, { allowPiiRefHandles: true });
      const params = strict.function.parameters as Record<string, any>;
      const jsonStr = JSON.stringify(params);

      // No $schema and no unsupported OpenAI strict keywords anywhere
      assert.equal(params.$schema, undefined);
      for (const kw of [
        '$schema',
        'default',
        'format',
        'pattern',
        'minLength',
        'maxLength',
        'minimum',
        'maximum',
        'exclusiveMinimum',
        'exclusiveMaximum',
        'multipleOf',
        'propertyNames',
        'prefixItems',
        'minItems',
        'maxItems',
        'uniqueItems',
        'patternProperties',
        'examples',
        'const',
        'oneOf',
      ]) {
        assert.equal(jsonStr.includes(`"${kw}"`), false, `Strict OpenAI schema must not contain "${kw}"`);
      }

      const props = params.properties as Record<string, any>;
      // const -> enum: [value]
      assert.deepEqual(props.kind, { type: 'string', enum: ['PAYMENT'] });

      // z.record -> array of { key, value } entries
      assert.equal(props.attributes.type, 'array');
      assert.equal(props.attributes.items.type, 'object');
      assert.deepEqual(props.attributes.items.required, ['key', 'value']);
      assert.equal(props.attributes.items.additionalProperties, false);
      assert.deepEqual(props.attributes.items.properties.key, { type: 'string' });
      assert.equal(props.attributes.items.properties.value.type, 'object');
      assert.deepEqual(props.attributes.items.properties.value.required, ['phone', 'note']);
      assert.match(
        String(props.attributes.items.properties.value.properties.phone.description),
        /pii_ref:<16hex>/
      );
      assert.deepEqual(props.attributes.items.properties.value.properties.note.type, [
        'string',
        'null',
      ]);

      // homogeneous prefixItems -> single schema in items
      assert.equal(props.samePair.type, 'array');
      assert.deepEqual(props.samePair.items, { type: 'string' });

      // heterogeneous prefixItems -> anyOf in items
      assert.equal(props.mixedPair.type, 'array');
      assert.deepEqual(props.mixedPair.items, {
        anyOf: [{ type: 'string' }, { type: 'integer' }],
      });

      assert.deepEqual(props.createdAt, { type: 'string' });
      assert.deepEqual(props.sequenceNo, { type: 'string' });
    });

    it('normalizes root discriminatedUnion and object union into strict root object with nullable branch-only fields', () => {
      const discUnionTool = defineTool({
        id: 'payout.route',
        version: '1.0.0',
        summary: 'Route payout by channel',
        mutates: true,
        policy: { minRole: 'team' },
        input: z.discriminatedUnion('channel', [
          z.object({
            channel: z.literal('iban'),
            iban: pii(z.string().regex(/^SA\d{22}$/), { category: 'saudi_iban' }),
            reference: z.string(),
          }),
          z.object({
            channel: z.literal('wallet'),
            walletId: z.string(),
            reference: z.string(),
          }),
        ]),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true }, undoPayload: {} }),
        undo: async () => {},
      });

      const strict = toStrictOpenAiToolSchema(discUnionTool, { allowPiiRefHandles: true });
      const params = strict.function.parameters as Record<string, any>;

      assert.equal(params.type, 'object');
      assert.equal(params.additionalProperties, false);
      assert.equal(params.$schema, undefined);
      assert.equal(params.oneOf, undefined);
      assert.equal(params.anyOf, undefined);
      assert.deepEqual(params.required, ['channel', 'iban', 'reference', 'walletId']);

      assert.deepEqual(params.properties.channel, {
        type: 'string',
        enum: ['iban', 'wallet'],
      });
      assert.deepEqual(params.properties.reference, { type: 'string' });
      assert.deepEqual(params.properties.iban.type, ['string', 'null']);
      assert.match(String(params.properties.iban.description), /pii_ref:<16hex>/);
      assert.deepEqual(params.properties.walletId.type, ['string', 'null']);
    });

    it('wraps non-object root unions under { value: { anyOf: [...] } } in strict OpenAI mode', () => {
      const primitiveUnionTool = defineTool({
        id: 'lookup.byToken',
        version: '1.0.0',
        summary: 'Lookup by numeric or string token',
        mutates: false,
        policy: { minRole: 'user' },
        input: z.union([z.string().min(2), z.number().int()]),
        output: z.object({ found: z.boolean() }),
        execute: async () => ({ data: { found: true } }),
      });

      const strict = toStrictOpenAiToolSchema(primitiveUnionTool);
      const params = strict.function.parameters as Record<string, any>;

      assert.equal(params.type, 'object');
      assert.equal(params.additionalProperties, false);
      assert.deepEqual(params.required, ['value']);
      assert.deepEqual(params.properties.value, {
        anyOf: [{ type: 'string' }, { type: 'integer' }],
      });
    });
  });

  describe('JTAC-53: toUiFormDescriptor Zod v4 rich types & .pipe(pii)', () => {
    it('preserves Saudi PDPL Art. 29 PII metadata & maskedPlaceholder across .pipe(pii(...)) and chained .transform().pipe()', () => {
      const schema = z.object({
        nationalId: z
          .string()
          .trim()
          .pipe(
            pii(z.string().regex(/^[12]\d{9}$/), {
              category: 'saudi_national_id',
            })
          ),
        email: z
          .string()
          .transform((v) => v.trim().toLowerCase())
          .pipe(
            pii(
              z.string().meta({
                label: 'Contact Email',
                labelAr: 'البريد الإلكتروني',
              }),
              { category: 'email' }
            )
          ),
        ibanAlias: z.string().pipe(
          z.string().meta({
            'x-taac-pii': { category: 'saudi_iban' },
            'x-taac-labelAr': 'الآيبان',
          })
        ),
        preprocessedPhone: z.preprocess(
          (val) => String(val),
          pii(z.string(), { category: 'phone' })
        ),
      });

      const tool = defineTool({
        id: 'citizen.updateContact',
        version: '1.0.0',
        summary: 'Update citizen contact via piped PDPL fields',
        mutates: true,
        policy: { minRole: 'team' },
        input: schema,
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true }, undoPayload: {} }),
        undo: async () => {},
      });

      const desc = toUiFormDescriptor(tool);
      assert.equal(desc.fields.length, 4);

      const nid = desc.fields.find((f) => f.name === 'nationalId')!;
      assert.equal(nid.type, 'string');
      assert.equal(nid.isPii, true);
      assert.equal(nid.piiCategory, 'saudi_national_id');
      assert.equal(nid.maskedPlaceholder, '1******890');
      assert.equal(nid.constraints?.pattern, '^[12]\\d{9}$');

      const email = desc.fields.find((f) => f.name === 'email')!;
      assert.equal(email.isPii, true);
      assert.equal(email.piiCategory, 'email');
      assert.equal(email.maskedPlaceholder, 'u***@example.com');
      assert.equal(email.label, 'Contact Email');
      assert.equal(email.labelAr, 'البريد الإلكتروني');

      const iban = desc.fields.find((f) => f.name === 'ibanAlias')!;
      assert.equal(iban.isPii, true);
      assert.equal(iban.piiCategory, 'saudi_iban');
      assert.equal(iban.maskedPlaceholder, 'SA******************1234');
      assert.equal(iban.labelAr, 'الآيبان');

      const phone = desc.fields.find((f) => f.name === 'preprocessedPhone')!;
      assert.equal(phone.isPii, true);
      assert.equal(phone.piiCategory, 'phone');
      assert.equal(phone.maskedPlaceholder, '+966-5****-1234');

      // Also verify Zone B hydration retains pii_ref support across .pipe(pii(...))
      const zoneB = toZoneBHydrationSchema(tool);
      const zoneBProps = zoneB.function.parameters.properties as Record<string, any>;
      const nidRe = new RegExp(zoneBProps.nationalId.pattern);
      assert.equal(nidRe.test('1098765432'), true);
      assert.equal(nidRe.test('pii_ref:0123456789abcdef'), true);
    });

    it('introspects z.bigint, z.literal, literal/nullable/optional unions, z.record, z.tuple, z.intersection, and recursive z.lazy', () => {
      const CategoryLazy: any = z.lazy(() =>
        z.object({
          name: z.string(),
          parent: CategoryLazy.optional(),
        })
      );

      const SharedAddress = z.lazy(() =>
        z.object({
          city: z.string(),
        })
      );

      const richTool = defineTool({
        id: 'forms.richTypes',
        version: '1.0.0',
        summary: 'Rich Zod v4 form introspection',
        mutates: false,
        policy: { minRole: 'user' },
        input: z.object({
          ledgerSeq: z.bigint().min(1n).max(1000n),
          currency: z.literal('SAR'),
          tiers: z.literal(['BASIC', 'PRO']),
          channelUnion: z.union([z.literal('POS'), z.literal('WEB')]),
          nullableAge: z.union([z.number().int().min(18), z.null()]),
          optionalStatus: z.union([z.enum(['OPEN', 'CLOSED']), z.undefined()]),
          tagsMap: z.record(
            z.string(),
            z.object({
              phone: pii(z.string(), { category: 'phone' }),
            })
          ),
          coordinates: z.tuple([
            z.number(),
            z.number(),
            z.string().optional(),
          ]),
          mergedMeta: z.intersection(
            z.object({ owner: z.string() }),
            z.object({ region: z.enum(['RIYADH', 'JEDDAH']) })
          ),
          categoryTree: CategoryLazy,
          billing: SharedAddress,
          shipping: SharedAddress,
        }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true } }),
      });

      const form = toUiFormDescriptor(richTool);
      const byName = new Map(form.fields.map((f) => [f.name, f]));

      // bigint
      const ledgerSeq = byName.get('ledgerSeq')!;
      assert.equal(ledgerSeq.type, 'string');
      assert.equal(ledgerSeq.required, true);
      assert.deepEqual(ledgerSeq.constraints, {
        min: 1,
        max: 1000,
        pattern: '^-?\\d+$',
      });

      // single literal
      const currency = byName.get('currency')!;
      assert.equal(currency.type, 'select');
      assert.equal(currency.required, true);
      assert.equal(currency.defaultValue, 'SAR');
      assert.deepEqual(currency.options, [{ label: 'SAR', value: 'SAR' }]);

      // multi-value literal
      const tiers = byName.get('tiers')!;
      assert.equal(tiers.type, 'select');
      assert.deepEqual(tiers.options, [
        { label: 'BASIC', value: 'BASIC' },
        { label: 'PRO', value: 'PRO' },
      ]);

      // literal union
      const channelUnion = byName.get('channelUnion')!;
      assert.equal(channelUnion.type, 'select');
      assert.deepEqual(channelUnion.options, [
        { label: 'POS', value: 'POS' },
        { label: 'WEB', value: 'WEB' },
      ]);

      // nullable union unwrapping (required stays true, type unwraps to number)
      const nullableAge = byName.get('nullableAge')!;
      assert.equal(nullableAge.type, 'number');
      assert.equal(nullableAge.required, true);
      assert.equal(nullableAge.constraints?.min, 18);

      // optional union unwrapping (required: false, type: select)
      const optionalStatus = byName.get('optionalStatus')!;
      assert.equal(optionalStatus.type, 'select');
      assert.equal(optionalStatus.required, false);
      assert.deepEqual(optionalStatus.options, [
        { label: 'OPEN', value: 'OPEN' },
        { label: 'CLOSED', value: 'CLOSED' },
      ]);

      // z.record
      const tagsMap = byName.get('tagsMap')!;
      assert.equal(tagsMap.type, 'object');
      assert.equal(tagsMap.recordKey?.type, 'string');
      assert.equal(tagsMap.recordValue?.type, 'object');
      assert.equal(tagsMap.recordValue?.fields?.[0]?.isPii, true);
      assert.equal(tagsMap.items?.type, 'object');
      assert.equal(tagsMap.items?.fields?.length, 2);

      // z.tuple
      const coordinates = byName.get('coordinates')!;
      assert.equal(coordinates.type, 'array');
      assert.equal(coordinates.tupleItems?.length, 3);
      assert.equal(coordinates.tupleItems?.[0]?.type, 'number');
      assert.equal(coordinates.tupleItems?.[2]?.type, 'string');
      assert.equal(coordinates.tupleItems?.[2]?.required, false);
      assert.equal(coordinates.constraints?.min, 2);
      assert.equal(coordinates.constraints?.max, 3);

      // z.intersection
      const mergedMeta = byName.get('mergedMeta')!;
      assert.equal(mergedMeta.type, 'object');
      assert.equal(mergedMeta.fields?.length, 2);
      assert.equal(mergedMeta.fields?.[0]?.name, 'owner');
      assert.equal(mergedMeta.fields?.[1]?.name, 'region');
      assert.equal(mergedMeta.fields?.[1]?.type, 'select');

      // recursive z.lazy cycle-safe termination
      const categoryTree = byName.get('categoryTree')!;
      assert.equal(categoryTree.type, 'object');
      assert.equal(categoryTree.fields?.find((f) => f.name === 'name')?.type, 'string');
      const parentField = categoryTree.fields?.find((f) => f.name === 'parent')!;
      assert.equal(parentField.type, 'object');
      assert.equal(parentField.required, false);

      // non-cyclic shared z.lazy expands both siblings
      assert.equal(byName.get('billing')?.fields?.[0]?.name, 'city');
      assert.equal(byName.get('shipping')?.fields?.[0]?.name, 'city');
    });

    it('extracts merged and discriminated fields at root level for discriminatedUnion, union, and intersection', () => {
      const rootDiscTool = defineTool({
        id: 'root.discUnion',
        version: '1.0.0',
        summary: 'Root discriminated union tool',
        mutates: true,
        policy: { minRole: 'team' },
        input: z.discriminatedUnion('method', [
          z.object({
            method: z.literal('iban'),
            iban: pii(z.string(), { category: 'saudi_iban' }),
            note: z.string(),
          }),
          z.object({
            method: z.literal('card'),
            last4: z.string().min(4).max(4),
            note: z.string(),
          }),
        ]),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true }, undoPayload: {} }),
        undo: async () => {},
      });

      const discForm = toUiFormDescriptor(rootDiscTool);
      assert.equal(discForm.discriminator, 'method');
      assert.equal(discForm.branches?.length, 2);
      assert.equal(discForm.branches?.[0]?.discriminatorValue, 'iban');
      assert.equal(discForm.branches?.[1]?.discriminatorValue, 'card');

      const methodField = discForm.fields.find((f) => f.name === 'method')!;
      assert.equal(methodField.type, 'select');
      assert.equal(methodField.required, true);
      assert.deepEqual(methodField.options, [
        { label: 'iban', value: 'iban' },
        { label: 'card', value: 'card' },
      ]);

      const noteField = discForm.fields.find((f) => f.name === 'note')!;
      assert.equal(noteField.required, true);

      const ibanField = discForm.fields.find((f) => f.name === 'iban')!;
      assert.equal(ibanField.required, false);
      assert.equal(ibanField.isPii, true);
      assert.equal(ibanField.piiCategory, 'saudi_iban');

      const last4Field = discForm.fields.find((f) => f.name === 'last4')!;
      assert.equal(last4Field.required, false);
      assert.deepEqual(last4Field.constraints, { min: 4, max: 4 });

      const rootIntersectionTool = defineTool({
        id: 'root.intersection',
        version: '1.0.0',
        summary: 'Root intersection tool',
        mutates: false,
        policy: { minRole: 'user' },
        input: z.intersection(
          z.object({ tenantCode: z.string() }),
          z.object({ auditLimit: z.number().int().max(500) })
        ),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true } }),
      });

      const interForm = toUiFormDescriptor(rootIntersectionTool);
      assert.equal(interForm.fields.length, 2);
      assert.equal(interForm.fields[0]?.name, 'tenantCode');
      assert.equal(interForm.fields[1]?.name, 'auditLimit');
      assert.equal(interForm.fields[1]?.type, 'number');

      // Direct mutual lazy cycle guard check
      const MutualA: any = z.lazy(() => MutualB);
      const MutualB: any = z.lazy(() => MutualA);
      const mutualField = introspectField('mutual', MutualA);
      assert.equal(mutualField.name, 'mutual');
    });

    it('drops ~standard safely in toUiFormDescriptor when plain Standard Schema lacks jsonSchema', () => {
      const plainStd = {
        '~standard': {
          version: 1 as const,
          vendor: 'plain-v1',
          validate(v: unknown) {
            return { value: v };
          },
        },
      };
      const form = toUiFormDescriptor({
        id: 'std.plainForm',
        version: '1.0.0',
        summary: 'Plain standard schema form',
        mutates: false,
        policy: { minRole: 'user' },
        input: plainStd,
        output: plainStd,
        execute: async (v) => ({ data: v }),
      });
      assert.deepEqual(form.fields, []);
    });
  });
});
