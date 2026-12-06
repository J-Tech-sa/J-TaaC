import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { defineTool, pii } from '@j-tech-sa/taac';
import { toUiFormDescriptor } from '../dist/index.js';

describe('toUiFormDescriptor Compiler via @j-tech-sa/taac-ui', () => {
  test('compiles primitive fields and constraints', () => {
    const tool = defineTool({
      id: 'customer.register',
      version: '1.0.0',
      summary: 'Register new customer',
      mutates: true,
      policy: { minRole: 'team', requireDryRunBeforeExecute: true },
      input: z.object({
        name: z.string().min(2).max(100).describe('Full legal name'),
        age: z.number().int().min(18).max(120),
        active: z.boolean().default(true),
        tier: z.enum(['standard', 'vip', 'enterprise']),
      }),
      output: z.object({ customerId: z.string() }),
      execute: async () => ({ data: { customerId: 'c1' } }),
    });

    const desc = toUiFormDescriptor(tool);
    assert.equal(desc.toolId, 'customer.register');
    assert.equal(desc.name, 'Customer Register');
    assert.equal(desc.mutates, true);
    assert.equal(desc.minRole, 'team');
    assert.equal(desc.riskLevel, 'medium');
    assert.equal(desc.fields.length, 4);

    const nameField = desc.fields.find((f) => f.name === 'name');
    assert.ok(nameField);
    assert.equal(nameField.type, 'string');
    assert.equal(nameField.required, true);
    assert.equal(nameField.constraints?.min, 2);
    assert.equal(nameField.constraints?.max, 100);

    const tierField = desc.fields.find((f) => f.name === 'tier');
    assert.ok(tierField);
    assert.equal(tierField.type, 'select');
    assert.equal(tierField.options?.length, 3);
  });

  test('extracts Saudi PDPL Art. 29 PII metadata and generates masked placeholder', () => {
    const tool = defineTool({
      id: 'citizen.verify',
      version: '1.0.0',
      summary: 'Verify citizen national ID',
      mutates: false,
      policy: { minRole: 'user' },
      input: z.object({
        nationalId: pii(z.string().regex(/^[12]\d{9}$/), { category: 'national_id' }),
        iban: pii(z.string().startsWith('SA'), { category: 'saudi_iban' }),
      }),
      output: z.object({ valid: z.boolean() }),
      execute: async () => ({ data: { valid: true } }),
    });

    const desc = toUiFormDescriptor(tool);
    assert.equal(desc.riskLevel, 'low');

    const nid = desc.fields.find((f) => f.name === 'nationalId');
    assert.ok(nid);
    assert.equal(nid.isPii, true);
    assert.equal(nid.piiCategory, 'national_id');
    assert.equal(nid.maskedPlaceholder, '1******890');

    const iban = desc.fields.find((f) => f.name === 'iban');
    assert.ok(iban);
    assert.equal(iban.isPii, true);
    assert.equal(iban.piiCategory, 'saudi_iban');
    assert.equal(iban.maskedPlaceholder, 'SA******************1234');
  });
});
