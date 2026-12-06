import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import {
  toUiFormDescriptor,
  introspectField,
  humanizeIdentifier,
  humanizeFieldName,
  generateMaskedPlaceholder,
} from '../src/engine/form.ts';
import { pii } from '../src/policy/pdpl.ts';
import type { ToolDefinition } from '../src/types.ts';

describe('Human Auto-UI Form Compiler & Zod v4 Introspection (toUiFormDescriptor)', () => {
  describe('Identifier & Name Humanization', () => {
    it('humanizes tool IDs cleanly', () => {
      assert.equal(humanizeIdentifier('customer.register'), 'Customer Register');
      assert.equal(humanizeIdentifier('invoice.issueZatca'), 'Invoice Issue Zatca');
      assert.equal(humanizeIdentifier('export_audit_summary'), 'Export Audit Summary');
      assert.equal(humanizeIdentifier('user-profile-lookup'), 'User Profile Lookup');
    });

    it('humanizes field names cleanly', () => {
      assert.equal(humanizeFieldName('subtotalHalalas'), 'Subtotal Halalas');
      assert.equal(humanizeFieldName('vatNumber'), 'Vat Number');
      assert.equal(humanizeFieldName('seller_name'), 'Seller Name');
      assert.equal(humanizeFieldName('contact-email'), 'Contact Email');
    });
  });

  describe('Saudi PDPL Masked Placeholder Generation', () => {
    it('generates deterministic masked placeholders matching Article 29 format', () => {
      assert.equal(generateMaskedPlaceholder('saudi_national_id'), '1******890');
      assert.equal(generateMaskedPlaceholder('national_id'), '1******890');
      assert.equal(generateMaskedPlaceholder('iqama'), '2******890');
      assert.equal(generateMaskedPlaceholder('saudi_iban'), 'SA******************1234');
      assert.equal(generateMaskedPlaceholder('iban'), 'SA******************1234');
      assert.equal(generateMaskedPlaceholder('phone'), '+966-5****-1234');
      assert.equal(generateMaskedPlaceholder('email'), 'u***@example.com');
      assert.equal(generateMaskedPlaceholder('credit_card'), '************1234');
      assert.equal(generateMaskedPlaceholder('name'), 'F*** L***');
      assert.equal(generateMaskedPlaceholder('address'), 'Riy***');
      assert.equal(generateMaskedPlaceholder('secret'), '********');
      assert.equal(generateMaskedPlaceholder('custom'), '********');
    });
  });

  describe('Primitive Field Types & Constraints', () => {
    it('introspects string fields with min/max and regex constraints', () => {
      const schema = z.string().min(3).max(32).regex(/^[a-z0-9_]+$/).describe('Unique username');
      const field = introspectField('username', schema);

      assert.equal(field.name, 'username');
      assert.equal(field.type, 'string');
      assert.equal(field.label, 'Username');
      assert.equal(field.description, 'Unique username');
      assert.equal(field.required, true);
      assert.deepEqual(field.constraints, {
        min: 3,
        max: 32,
        pattern: '^[a-z0-9_]+$',
      });
    });

    it('introspects number fields with min/max/step constraints', () => {
      const schema = z.number().int().min(10).max(100).step(5);
      const field = introspectField('itemCount', schema);

      assert.equal(field.name, 'itemCount');
      assert.equal(field.type, 'number');
      assert.equal(field.label, 'Item Count');
      assert.equal(field.required, true);
      assert.deepEqual(field.constraints, {
        min: 10,
        max: 100,
        step: 5,
      });
    });

    it('introspects boolean fields', () => {
      const schema = z.boolean().default(false);
      const field = introspectField('agreeTerms', schema);

      assert.equal(field.name, 'agreeTerms');
      assert.equal(field.type, 'boolean');
      assert.equal(field.label, 'Agree Terms');
      assert.equal(field.required, false);
      assert.equal(field.defaultValue, false);
    });

    it('introspects date fields', () => {
      const schema = z.date().describe('Expiration date');
      const field = introspectField('expiryDate', schema);

      assert.equal(field.name, 'expiryDate');
      assert.equal(field.type, 'date');
      assert.equal(field.label, 'Expiry Date');
      assert.equal(field.description, 'Expiration date');
      assert.equal(field.required, true);
    });
  });

  describe('Optionals, Nullables & Default Values', () => {
    it('marks optional fields as required: false', () => {
      const schema = z.string().optional();
      const field = introspectField('middleName', schema);

      assert.equal(field.required, false);
      assert.equal(field.defaultValue, undefined);
    });

    it('extracts defaultValue and marks field required: false', () => {
      const schema = z.string().default('active');
      const field = introspectField('status', schema);

      assert.equal(field.required, false);
      assert.equal(field.defaultValue, 'active');
    });

    it('preserves required: true on nullable without optional', () => {
      const schema = z.string().nullable();
      const field = introspectField('avatarUrl', schema);

      assert.equal(field.required, true);
    });
  });

  describe('Enums & NativeEnums', () => {
    it('introspects z.enum into select field with options', () => {
      const schema = z.enum(['admin', 'team', 'user']);
      const field = introspectField('role', schema);

      assert.equal(field.type, 'select');
      assert.deepEqual(field.options, [
        { label: 'admin', value: 'admin' },
        { label: 'team', value: 'team' },
        { label: 'user', value: 'user' },
      ]);
    });

    it('introspects string z.nativeEnum into select field with labels and values', () => {
      const Status = { Active: 'ACTIVE', Pending: 'PENDING', Inactive: 'INACTIVE' } as const;
      const schema = z.nativeEnum(Status);
      const field = introspectField('status', schema);

      assert.equal(field.type, 'select');
      assert.deepEqual(field.options, [
        { label: 'Active', value: 'ACTIVE' },
        { label: 'Pending', value: 'PENDING' },
        { label: 'Inactive', value: 'INACTIVE' },
      ]);
    });

    it('introspects numeric z.nativeEnum filtering out reverse numeric mapping keys', () => {
      const Priority = {
        Low: 1,
        Medium: 2,
        High: 3,
        1: 'Low',
        2: 'Medium',
        3: 'High',
      } as const;
      const schema = z.nativeEnum(Priority as any);
      const field = introspectField('priority', schema);

      assert.equal(field.type, 'select');
      assert.deepEqual(field.options, [
        { label: 'Low', value: 1 },
        { label: 'Medium', value: 2 },
        { label: 'High', value: 3 },
      ]);
    });
  });

  describe('Nested Objects & Arrays', () => {
    it('introspects nested object recursively', () => {
      const schema = z.object({
        city: z.string().default('Riyadh'),
        postalCode: z.string().min(5).max(5),
      });
      const field = introspectField('address', schema);

      assert.equal(field.type, 'object');
      assert.equal(field.label, 'Address');
      assert.ok(Array.isArray(field.fields));
      assert.equal(field.fields.length, 2);

      const city = field.fields.find((f) => f.name === 'city');
      assert.ok(city);
      assert.equal(city.type, 'string');
      assert.equal(city.defaultValue, 'Riyadh');
      assert.equal(city.required, false);

      const postal = field.fields.find((f) => f.name === 'postalCode');
      assert.ok(postal);
      assert.equal(postal.type, 'string');
      assert.equal(postal.required, true);
      assert.deepEqual(postal.constraints, { min: 5, max: 5 });
    });

    it('introspects array and preserves array type when optional', () => {
      const schema = z.array(z.string()).min(1).max(5).optional();
      const field = introspectField('tags', schema);

      assert.equal(field.type, 'array');
      assert.equal(field.required, false);
      assert.deepEqual(field.constraints, { min: 1, max: 5 });
      assert.ok(field.items);
      assert.equal(field.items.type, 'string');
    });
  });

  describe('Saudi PDPL Article 29 PII Markers', () => {
    it('introspects PII national ID with Article 29 maskedPlaceholder', () => {
      const schema = pii(z.string().describe('Citizen National ID'), {
        category: 'saudi_national_id',
      });
      const field = introspectField('nationalId', schema);

      assert.equal(field.isPii, true);
      assert.equal(field.piiCategory, 'saudi_national_id');
      assert.equal(field.maskedPlaceholder, '1******890');
      assert.equal(field.placeholder, '1******890');
    });

    it('introspects PII Saudi IBAN with maskedPlaceholder', () => {
      const schema = pii(z.string(), { category: 'saudi_iban' });
      const field = introspectField('iban', schema);

      assert.equal(field.isPii, true);
      assert.equal(field.piiCategory, 'saudi_iban');
      assert.equal(field.maskedPlaceholder, 'SA******************1234');
      assert.equal(field.placeholder, 'SA******************1234');
    });

    it('introspects PII Phone with maskedPlaceholder', () => {
      const schema = pii(z.string(), { category: 'phone' });
      const field = introspectField('mobile', schema);

      assert.equal(field.isPii, true);
      assert.equal(field.piiCategory, 'phone');
      assert.equal(field.maskedPlaceholder, '+966-5****-1234');
      assert.equal(field.placeholder, '+966-5****-1234');
    });

    it('preserves developer custom placeholder even when isPii is true', () => {
      const schema = pii(
        z.string().meta({ placeholder: 'Enter 10-digit ID' }),
        { category: 'saudi_national_id' }
      );
      const field = introspectField('nationalId', schema);

      assert.equal(field.isPii, true);
      assert.equal(field.placeholder, 'Enter 10-digit ID');
      assert.equal(field.maskedPlaceholder, '1******890');
    });
  });

  describe('Metadata (.meta()) and Arabic Localization (labelAr)', () => {
    it('extracts label, labelAr, and custom description from .meta()', () => {
      const schema = z
        .string()
        .meta({
          label: 'Customer Full Name',
          labelAr: 'الاسم الكامل للعميل',
          description: 'Official registered name',
          placeholder: 'e.g. Example Citizen',
        });
      const field = introspectField('fullName', schema);

      assert.equal(field.label, 'Customer Full Name');
      assert.equal(field.labelAr, 'الاسم الكامل للعميل');
      assert.equal(field.description, 'Official registered name');
      assert.equal(field.placeholder, 'e.g. Example Citizen');
    });
  });

  describe('Full Tool toUiFormDescriptor Compilation', () => {
    const enterpriseInvoiceTool: ToolDefinition = {
      id: 'invoice.issueZatca',
      version: '1.0.0',
      summary: 'Issue a tax invoice compliant with ZATCA Phase-2 specifications',
      mutates: true,
      policy: { minRole: 'team' },
      input: z.object({
        customerIqama: pii(z.string().describe('Resident Iqama number'), { category: 'iqama' }),
        sellerVatNumber: z
          .string()
          .regex(/^[3][0-9]{13}[3]$/)
          .meta({ label: 'Seller VAT Number', labelAr: 'الرقم الضريبي للمنشأة' }),
        subtotalHalalas: z.number().int().positive().meta({ label: 'Subtotal (Halalas)' }),
        currency: z.enum(['SAR', 'USD']).default('SAR'),
        lineItems: z.array(
          z.object({
            description: z.string(),
            amountHalalas: z.number().int(),
          })
        ),
      }),
      output: z.object({
        invoiceId: z.string(),
        success: z.boolean(),
      }),
      execute: async () => ({
        data: { invoiceId: 'inv_001', success: true },
        undoPayload: { invoiceId: 'inv_001' },
      }),
      goldenTests: [
        {
          name: 'valid invoice',
          input: {
            customerIqama: '2000000890',
            sellerVatNumber: '300000000000003',
            subtotalHalalas: 100000,
            currency: 'SAR',
            lineItems: [{ description: 'Cloud Engine', amountHalalas: 100000 }],
          },
          expectOutput: (out) => out.success === true,
        },
      ],
    };

    it('compiles full ToolDefinition into compliant UiFormDescriptor', () => {
      const descriptor = toUiFormDescriptor(enterpriseInvoiceTool);

      assert.equal(descriptor.toolId, 'invoice.issueZatca');
      assert.equal(descriptor.name, 'Invoice Issue Zatca');
      assert.equal(
        descriptor.summary,
        'Issue a tax invoice compliant with ZATCA Phase-2 specifications'
      );
      assert.equal(descriptor.mutates, true);
      assert.equal(descriptor.minRole, 'team');
      assert.equal(descriptor.riskLevel, 'medium');

      assert.equal(descriptor.fields.length, 5);

      // 1. customerIqama
      const iqamaField = descriptor.fields[0]!;
      assert.equal(iqamaField.name, 'customerIqama');
      assert.equal(iqamaField.type, 'string');
      assert.equal(iqamaField.isPii, true);
      assert.equal(iqamaField.piiCategory, 'iqama');
      assert.equal(iqamaField.maskedPlaceholder, '2******890');
      assert.equal(iqamaField.required, true);

      // 2. sellerVatNumber
      const vatField = descriptor.fields[1]!;
      assert.equal(vatField.name, 'sellerVatNumber');
      assert.equal(vatField.label, 'Seller VAT Number');
      assert.equal(vatField.labelAr, 'الرقم الضريبي للمنشأة');
      assert.equal(vatField.constraints?.pattern, '^[3][0-9]{13}[3]$');

      // 3. subtotalHalalas
      const subtotalField = descriptor.fields[2]!;
      assert.equal(subtotalField.name, 'subtotalHalalas');
      assert.equal(subtotalField.type, 'number');
      assert.equal(subtotalField.label, 'Subtotal (Halalas)');
      assert.equal(subtotalField.constraints?.min, 0);

      // 4. currency
      const currencyField = descriptor.fields[3]!;
      assert.equal(currencyField.name, 'currency');
      assert.equal(currencyField.type, 'select');
      assert.equal(currencyField.defaultValue, 'SAR');
      assert.equal(currencyField.required, false);
      assert.equal(currencyField.options?.length, 2);

      // 5. lineItems
      const itemsField = descriptor.fields[4]!;
      assert.equal(itemsField.name, 'lineItems');
      assert.equal(itemsField.type, 'array');
      assert.ok(itemsField.items);
      assert.equal(itemsField.items.type, 'object');
      assert.equal(itemsField.items.fields?.length, 2);
    });

    it('infers riskLevel based on mutates and minRole correctly', () => {
      // Read-only tool -> low risk
      const readOnlyTool: ToolDefinition = {
        id: 'user.get',
        version: '1.0.0',
        summary: 'Get user details',
        mutates: false,
        policy: { minRole: 'user' },
        input: z.object({ id: z.string() }),
        output: z.any(),
        execute: async () => ({ data: {} }),
        goldenTests: [{ name: 't1', input: { id: '1' }, expectOutput: () => true }],
      };
      assert.equal(toUiFormDescriptor(readOnlyTool).riskLevel, 'low');

      // Admin mutating tool -> high risk
      const adminTool: ToolDefinition = {
        id: 'system.wipe',
        version: '1.0.0',
        summary: 'Wipe database',
        mutates: true,
        policy: { minRole: 'admin' },
        input: z.object({ confirm: z.boolean() }),
        output: z.any(),
        execute: async () => ({ data: {} }),
        goldenTests: [{ name: 't2', input: { confirm: true }, expectOutput: () => true }],
      };
      assert.equal(toUiFormDescriptor(adminTool).riskLevel, 'high');

      // Explicit override on policy
      const overrideTool: ToolDefinition = {
        ...readOnlyTool,
        policy: { minRole: 'user', riskLevel: 'critical' } as any,
      };
      assert.equal(toUiFormDescriptor(overrideTool).riskLevel, 'critical');
    });

    it('handles tools with empty input schema gracefully', () => {
      const noInputTool: ToolDefinition = {
        id: 'ping',
        version: '1.0.0',
        summary: 'System health ping',
        mutates: false,
        policy: { minRole: 'user' },
        input: z.object({}),
        output: z.boolean(),
        execute: async () => ({ data: true }),
        goldenTests: [{ name: 't3', input: {}, expectOutput: (d) => d === true }],
      };

      const desc = toUiFormDescriptor(noInputTool);
      assert.equal(desc.toolId, 'ping');
      assert.equal(desc.name, 'Ping');
      assert.deepEqual(desc.fields, []);
    });
  });
});
