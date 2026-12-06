import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  z,
  defineTool,
  pii,
  PII_METADATA_SYMBOL,
  PiiSessionVault,
  createInMemoryPiiVaultStore,
  createInMemoryBlobUploadPort,
  InMemoryUndoLedger,
  createRegistry,
  createRuntime,
  toToolJsonSchema,
  toStrictOpenAiToolSchema,
  toOutputJsonSchema,
  toUiFormDescriptor,
  toFilteredCompactCatalog,
  rankCatalogTools,
  extractPiiFieldPaths,
  TaacError,
  TAAC_ERROR_CODES,
  TRANSACTION_GROUP_TOOL_ID,
  type InferToolMap,
  type TelemetryPort,
  type ToolDefinition,
} from '../src/index.ts';

function makeBaseContext(overrides: Record<string, any> = {}) {
  return {
    tenantId: 'tenant-ksa-01',
    callerId: 'operator-01',
    callerRole: 'team' as const,
    idempotencyKey: `idem-${Math.random().toString(36).slice(2)}`,
    ports: {},
    computeStateHash: async (v: unknown) => `hash:${JSON.stringify(v ?? null).length}`,
    nowIso: () => '2026-11-15T06:00:00.000Z',
    nowMs: () => 1794722400000,
    ...overrides,
  };
}

describe('J-TaaC v0.3.0 Core Completeness Suite (Transactions, Standard Schema, Progress, Bilingual Ranker)', () => {
  describe('Composite TransactionScope, LIFO Rollback & PDPL Zero-PII Ledger', () => {
    it('commits a 3-step saga, persists 0.0 B raw PII (ASCII + Arabic-Indic), and undoes in strict LIFO order (3 -> 2 -> 1)', async () => {
      const state = {
        customers: new Map<string, { name: string; nationalId: string }>(),
        orders: new Map<string, { customerId: string; amount: number }>(),
        shipments: new Map<string, { orderId: string; tracking: string }>(),
        undoOrder: [] as string[],
      };

      const step1Tool = defineTool({
        id: 'saga.customerCreate',
        version: '1.0.0',
        summary: 'Create customer in saga',
        mutates: true,
        policy: { minRole: 'team', requireDryRunBeforeExecute: false },
        input: z.object({
          customerId: z.string(),
          name: pii(z.string(), { category: 'name' }),
          nationalId: pii(z.string(), { category: 'national_id' }),
          arabicId: pii(z.string().optional(), { category: 'national_id' }),
          arabicPhone: pii(z.string().optional(), { category: 'phone' }),
        }),
        output: z.object({ customerId: z.string() }),
        execute: async (input) => {
          state.customers.set(input.customerId, { name: input.name, nationalId: input.nationalId });
          return {
            data: { customerId: input.customerId },
            undoPayload: {
              customerId: input.customerId,
              nationalId: input.nationalId,
              arabicId: input.arabicId,
              arabicPhone: input.arabicPhone,
            },
          };
        },
        undo: async (payload: { customerId: string }) => {
          state.undoOrder.push('step1');
          state.customers.delete(payload.customerId);
        },
        goldenTests: [
          {
            name: 'boot-step1',
            mockPorts: () => ({}),
            input: { customerId: 'c1', name: 'Test User', nationalId: '1011223344' },
            expectOutput: (o) => o.customerId === 'c1',
          },
        ],
      });

      const step2Tool = defineTool({
        id: 'saga.orderCreate',
        version: '1.0.0',
        summary: 'Create order in saga',
        mutates: true,
        policy: { minRole: 'team', requireDryRunBeforeExecute: false },
        input: z.object({ orderId: z.string(), customerId: z.string(), amount: z.number().int().positive() }),
        output: z.object({ orderId: z.string() }),
        execute: async (input) => {
          if (!state.customers.has(input.customerId)) {
            throw new Error('Missing customer for order');
          }
          state.orders.set(input.orderId, { customerId: input.customerId, amount: input.amount });
          return {
            data: { orderId: input.orderId },
            undoPayload: { orderId: input.orderId },
          };
        },
        undo: async (payload: { orderId: string }) => {
          if ([...state.shipments.values()].some((s) => s.orderId === payload.orderId)) {
            throw new Error('Order cannot be deleted while shipment exists (LIFO violation)');
          }
          state.undoOrder.push('step2');
          state.orders.delete(payload.orderId);
        },
        goldenTests: [
          {
            name: 'boot-step2',
            mockPorts: () => {
              state.customers.set('boot-c', { name: 'Boot', nationalId: '1000000001' });
              return {};
            },
            input: { orderId: 'o1', customerId: 'boot-c', amount: 500 },
            expectOutput: (o) => o.orderId === 'o1',
          },
        ],
      });

      const step3Tool = defineTool({
        id: 'saga.shipmentBook',
        version: '1.0.0',
        summary: 'Book shipment in saga',
        mutates: true,
        policy: { minRole: 'team', requireDryRunBeforeExecute: false },
        input: z.object({ shipmentId: z.string(), orderId: z.string(), tracking: z.string() }),
        output: z.object({ shipmentId: z.string() }),
        execute: async (input) => {
          if (!state.orders.has(input.orderId)) {
            throw new Error('Missing order for shipment');
          }
          state.shipments.set(input.shipmentId, { orderId: input.orderId, tracking: input.tracking });
          return {
            data: { shipmentId: input.shipmentId },
            undoPayload: { shipmentId: input.shipmentId },
          };
        },
        undo: async (payload: { shipmentId: string }) => {
          state.undoOrder.push('step3');
          state.shipments.delete(payload.shipmentId);
        },
        goldenTests: [
          {
            name: 'boot-step3',
            mockPorts: () => {
              state.orders.set('boot-o', { customerId: 'boot-c', amount: 500 });
              return {};
            },
            input: { shipmentId: 's1', orderId: 'boot-o', tracking: 'TRK-1' },
            expectOutput: (o) => o.shipmentId === 's1',
          },
        ],
      });

      const registry = await createRegistry([step1Tool, step2Tool, step3Tool] as const);
      state.customers.clear();
      state.orders.clear();
      state.shipments.clear();
      state.undoOrder.length = 0;

      const undoLedger = new InMemoryUndoLedger();
      const piiVault = new PiiSessionVault({ sessionSecret: 'tx-saga-secret-32-bytes-key-0001' });
      const runtime = createRuntime({
        registry,
        undoLedger,
        piiVault,
        systemSecret: 'tx-system-secret-32-bytes-key-01',
      });

      // Compile-time + runtime check on InferToolMap
      type SagaMap = InferToolMap<typeof runtime>;
      const _typeCheck: keyof SagaMap = 'saga.customerCreate';
      assert.strictEqual(_typeCheck, 'saga.customerCreate');

      const ctx = makeBaseContext({ idempotencyKey: 'tx-turn-01' });
      const commitReceipt = await runtime.withTransaction(ctx, async (tx) => {
        const r1 = await tx.execute('saga.customerCreate', {
          customerId: 'cust-100',
          name: 'Customer One',
          nationalId: '1088776655',
          arabicId: '١٠٩٩٨٨٧٧٦٦',
          arabicPhone: '٠٥٥١٢٣٤٥٦٧',
        });
        const r2 = await tx.execute('saga.orderCreate', {
          orderId: 'ord-200',
          customerId: r1.data.customerId,
          amount: 15000,
        });
        const r3 = await tx.execute('saga.shipmentBook', {
          shipmentId: 'shp-300',
          orderId: r2.data.orderId,
          tracking: 'SA-POST-900',
        });
        return { shipmentId: r3.data.shipmentId };
      });

      assert.strictEqual(commitReceipt.status, 'COMMITTED');
      assert.ok(commitReceipt.groupUndoToken?.startsWith('grp_undo_'));
      assert.strictEqual(commitReceipt.steps.length, 3);
      assert.strictEqual(commitReceipt.result.shipmentId, 'shp-300');
      assert.strictEqual(state.customers.has('cust-100'), true);
      assert.strictEqual(state.orders.has('ord-200'), true);
      assert.strictEqual(state.shipments.has('shp-300'), true);

      // Verify 0.0 B raw PII in ledger (both ASCII and Arabic-Indic digits) across group + child records
      const groupRecord = await undoLedger.getUndoRecord(commitReceipt.groupUndoToken!);
      assert.ok(groupRecord);
      assert.strictEqual(groupRecord.toolId, TRANSACTION_GROUP_TOOL_ID);
      const childRecords = await Promise.all(
        commitReceipt.steps
          .map((s) => s.undoToken)
          .filter((t): t is string => typeof t === 'string')
          .map((t) => undoLedger.getUndoRecord(t))
      );
      const serializedLedger = JSON.stringify({ groupRecord, childRecords });
      for (const rawSecret of ['Customer One', '1088776655', '١٠٩٩٨٨٧٧٦٦', '1099887766', '٠٥٥١٢٣٤٥٦٧', '0551234567']) {
        assert.strictEqual(
          serializedLedger.includes(rawSecret),
          false,
          `Ledger must contain 0.0 B raw PII, found ${rawSecret}`
        );
      }

      // 1-click undo reverses strictly in LIFO order: step3 -> step2 -> step1
      await runtime.undo(commitReceipt.groupUndoToken!, { context: makeBaseContext() });
      assert.deepStrictEqual(state.undoOrder, ['step3', 'step2', 'step1']);
      assert.strictEqual(state.shipments.size, 0);
      assert.strictEqual(state.orders.size, 0);
      assert.strictEqual(state.customers.size, 0);

      // Double undo on groupUndoToken fails closed with 409 ERR_ALREADY_UNDONE
      await assert.rejects(
        () => runtime.undo(commitReceipt.groupUndoToken!, { context: makeBaseContext() }),
        (err: unknown) => err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_ALREADY_UNDONE
      );
    });

    it('automatically rolls back committed steps in LIFO order on mid-chain failure and enforces RBAC & irreversible guards', async () => {
      const log: string[] = [];
      const activeItems = new Set<string>();

      const itemAddTool = defineTool({
        id: 'inv.add',
        version: '1.0.0',
        summary: 'Add inventory item',
        mutates: true,
        policy: { minRole: 'team', requireDryRunBeforeExecute: false },
        input: z.object({ id: z.string() }),
        output: z.object({ id: z.string() }),
        execute: async (input) => {
          activeItems.add(input.id);
          log.push(`exec:${input.id}`);
          return { data: { id: input.id }, undoPayload: { id: input.id } };
        },
        undo: async (payload: { id: string }) => {
          activeItems.delete(payload.id);
          log.push(`undo:${payload.id}`);
        },
        goldenTests: [
          {
            name: 'boot-add',
            mockPorts: () => ({}),
            input: { id: 'boot' },
            expectOutput: (o) => o.id === 'boot',
          },
        ],
      });

      const adminLockTool = defineTool({
        id: 'inv.adminLock',
        version: '1.0.0',
        summary: 'Admin lock item',
        mutates: true,
        policy: { minRole: 'admin', requireDryRunBeforeExecute: false },
        input: z.object({ id: z.string(), shouldFail: z.boolean().optional() }),
        output: z.object({ locked: z.boolean() }),
        execute: async (input) => {
          if (input.shouldFail) {
            throw new Error('Upstream warehouse lock rejected');
          }
          log.push(`lock:${input.id}`);
          return { data: { locked: true }, undoPayload: { id: input.id } };
        },
        undo: async (payload: { id: string }) => {
          log.push(`unlock:${payload.id}`);
        },
        goldenTests: [
          {
            name: 'boot-lock',
            mockPorts: () => ({}),
            input: { id: 'boot' },
            expectOutput: (o) => o.locked === true,
          },
        ],
      });

      const irreversiblePurgeTool = defineTool({
        id: 'inv.purge',
        version: '1.0.0',
        summary: 'Irreversible hardware shred',
        mutates: true,
        policy: {
          minRole: 'admin',
          requireDryRunBeforeExecute: false,
          irreversibleReason: 'Cryptographic key shred cannot be reversed',
        },
        input: z.object({ id: z.string() }),
        output: z.object({ purged: z.boolean() }),
        execute: async () => ({ data: { purged: true } }),
        goldenTests: [
          {
            name: 'boot-purge',
            mockPorts: () => ({}),
            input: { id: 'boot' },
            expectOutput: (o) => o.purged === true,
          },
        ],
      });

      const registry = await createRegistry([itemAddTool, adminLockTool, irreversiblePurgeTool] as const);
      activeItems.clear();
      log.length = 0;

      const runtime = createRuntime({
        registry,
        undoLedger: new InMemoryUndoLedger(),
        systemSecret: 'midchain-secret-32-bytes-key-0001',
      });

      // 1. Mid-chain failure on step 3 automatically rolls back step 2 then step 1
      await assert.rejects(
        () =>
          runtime.withTransaction(makeBaseContext({ callerRole: 'admin' }), async (tx) => {
            await tx.execute('inv.add', { id: 'A' });
            await tx.execute('inv.add', { id: 'B' });
            await tx.execute('inv.adminLock', { id: 'B', shouldFail: true });
          }),
        /Upstream warehouse lock rejected/
      );
      assert.deepStrictEqual(log, ['exec:A', 'exec:B', 'undo:B', 'undo:A']);
      assert.strictEqual(activeItems.size, 0);

      // 2. Irreversible tool blocked inside transaction by default (400 ERR_IRREVERSIBLE_IN_TRANSACTION)
      await assert.rejects(
        () =>
          runtime.withTransaction(
            makeBaseContext({ callerRole: 'admin', irreversibleConfirmed: true }),
            async (tx) => {
              await tx.execute('inv.purge', { id: 'X' });
            }
          ),
        (err: unknown) =>
          err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_IRREVERSIBLE_IN_TRANSACTION
      );

      // 3. Closed transaction rejects reuse with 409 ERR_TRANSACTION_CLOSED
      const manualTx = runtime.createTransaction(makeBaseContext({ callerRole: 'admin' }));
      await manualTx.execute('inv.add', { id: 'C' });
      const committed = await manualTx.commit();
      await assert.rejects(
        () => manualTx.execute('inv.add', { id: 'D' }),
        (err: unknown) => err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_TRANSACTION_CLOSED
      );
      await runtime.undo(committed.groupUndoToken!, { context: makeBaseContext({ callerRole: 'admin' }) });

      // 4. Child RBAC enforcement on groupUndoToken: 'team' cannot undo a group containing an 'admin' step
      log.length = 0;
      const adminGroup = await runtime.withTransaction(
        makeBaseContext({ callerRole: 'admin' }),
        async (tx) => {
          await tx.execute('inv.add', { id: 'E' });
          await tx.execute('inv.adminLock', { id: 'E' });
        }
      );
      await assert.rejects(
        () => runtime.undo(adminGroup.groupUndoToken!, { context: makeBaseContext({ callerRole: 'team' }) }),
        (err: unknown) => err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_RBAC_DENIED
      );
      // Neither step was undone by the unauthorized 'team' caller
      assert.deepStrictEqual(log, ['exec:E', 'lock:E']);
    });
  });

  describe('Standard Schema v1 (@standard-schema/spec), PiiVaultStorePort & TelemetryPort', () => {
    it('supports pure non-Zod StandardJSONSchemaV1 + StandardSchemaV1 tools across boot goldenTests, schema compiler, UI form compiler, and execution', async () => {
      const customStandardInput = {
        '~standard': {
          version: 1 as const,
          vendor: 'custom-standard-v1',
          validate(value: unknown) {
            if (!value || typeof value !== 'object') {
              return { issues: [{ message: 'Expected object input' }] };
            }
            const obj = value as Record<string, unknown>;
            if (typeof obj.sku !== 'string' || obj.sku.length < 3) {
              return { issues: [{ message: 'sku must be at least 3 chars', path: ['sku'] }] };
            }
            if (typeof obj.qty !== 'number' || !Number.isInteger(obj.qty) || obj.qty <= 0) {
              return { issues: [{ message: 'qty must be positive integer', path: ['qty'] }] };
            }
            return { value: { sku: obj.sku, qty: obj.qty } };
          },
          jsonSchema: {
            input() {
              return {
                type: 'object',
                properties: {
                  sku: { type: 'string', minLength: 3, description: 'Warehouse SKU code' },
                  qty: { type: 'integer', minimum: 1, description: 'Order quantity' },
                },
                required: ['sku', 'qty'],
                additionalProperties: false,
              };
            },
            output() {
              return { type: 'object' };
            },
          },
        },
      };

      const customStandardOutput = {
        '~standard': {
          version: 1 as const,
          vendor: 'custom-standard-v1',
          validate(value: unknown) {
            const obj = value as { reserved: boolean; totalUnits: number };
            if (!obj || typeof obj.reserved !== 'boolean' || typeof obj.totalUnits !== 'number') {
              return { issues: [{ message: 'Invalid output' }] };
            }
            return { value: obj };
          },
          jsonSchema: {
            input() {
              return { type: 'object' };
            },
            output() {
              return {
                type: 'object',
                properties: {
                  reserved: { type: 'boolean' },
                  totalUnits: { type: 'integer' },
                },
                required: ['reserved', 'totalUnits'],
              };
            },
          },
        },
      };

      const stdTool = defineTool({
        id: 'warehouse.reserveStandard',
        version: '1.0.0',
        summary: 'Reserve stock with Standard Schema v1',
        mutates: false,
        policy: { minRole: 'user' },
        input: customStandardInput,
        output: customStandardOutput,
        execute: async (input) => ({
          data: { reserved: true, totalUnits: input.qty },
        }),
        goldenTests: [
          {
            name: 'reserve-valid-sku',
            mockPorts: () => ({}),
            input: { sku: 'KSA-001', qty: 4 },
            expectOutput: (o) => o.reserved === true && o.totalUnits === 4,
          },
        ],
      });

      const registry = await createRegistry([stdTool] as const);
      const llamaSchema = toToolJsonSchema(stdTool);
      assert.strictEqual(llamaSchema.function.name, 'warehouse.reserveStandard');
      assert.strictEqual((llamaSchema.function.parameters as any).additionalProperties, false);

      const formDesc = toUiFormDescriptor(stdTool);
      assert.strictEqual(formDesc.fields.length, 2);
      assert.strictEqual(formDesc.fields[0]?.name, 'sku');
      assert.strictEqual(formDesc.fields[0]?.required, true);
      assert.strictEqual(formDesc.fields[1]?.name, 'qty');
      assert.strictEqual(formDesc.fields[1]?.type, 'number');

      const runtime = createRuntime({ registry });
      const receipt = await runtime.execute('warehouse.reserveStandard', makeBaseContext(), {
        sku: 'RUH-900',
        qty: 7,
      });
      assert.deepStrictEqual(receipt.data, { reserved: true, totalUnits: 7 });

      // Invalid input fails closed via ~standard.validate
      await assert.rejects(
        () => runtime.execute('warehouse.reserveStandard', makeBaseContext(), { sku: 'A', qty: 0 }),
        (err: unknown) =>
          err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED
      );
    });

    it('resolves StandardJSONSchemaV1 $defs/definitions/$ref (including cyclic refs & allOf) and ~standard.jsonSchema.output PII across form, PDPL, output schema, and ranker', async () => {
      type PayoutRefInput = {
        referenceCode: string;
        beneficiary: { name: string; iban: string };
        rows: Array<{ title: string; halalas: number }>;
        category?: { label: string; parent?: unknown };
      };
      type PayoutRefOutput = {
        citizen: { nationalId: string; cleared: boolean };
      };

      const ibanNode: Record<string, unknown> = {
        type: 'string',
        description: 'Beneficiary Saudi IBAN',
      };
      Object.defineProperty(ibanNode, PII_METADATA_SYMBOL, {
        value: { category: 'saudi_iban', redaction: 'tokenize' },
        enumerable: false,
      });

      const outNationalIdNode: Record<string, unknown> = {
        type: 'string',
        description: 'Citizen 10-digit national ID',
      };
      Object.defineProperty(outNationalIdNode, PII_METADATA_SYMBOL, {
        value: { category: 'national_id', redaction: 'tokenize' },
        enumerable: false,
      });

      const stdRefInput = {
        '~standard': {
          version: 1 as const,
          vendor: 'std-defs-ref-v1',
          validate(value: unknown) {
            const v = value as PayoutRefInput | undefined;
            if (!v || typeof v.referenceCode !== 'string' || typeof v.beneficiary?.iban !== 'string') {
              return { issues: [{ message: 'Invalid payout input' }] };
            }
            return { value: v };
          },
          jsonSchema: {
            input() {
              return {
                $defs: {
                  Beneficiary: {
                    type: 'object',
                    properties: {
                      name: { type: 'string', description: 'Beneficiary full name' },
                      iban: ibanNode,
                    },
                    required: ['name', 'iban'],
                  },
                  CategoryNode: {
                    type: 'object',
                    properties: {
                      label: { type: 'string' },
                      parent: { $ref: '#/$defs/CategoryNode' },
                    },
                    required: ['label'],
                  },
                },
                definitions: {
                  LineRow: {
                    type: 'object',
                    properties: {
                      title: { type: 'string' },
                      halalas: { type: 'integer', minimum: 1 },
                    },
                    required: ['title', 'halalas'],
                  },
                },
                allOf: [
                  {
                    type: 'object',
                    properties: {
                      referenceCode: { type: 'string', minLength: 2 },
                    },
                    required: ['referenceCode'],
                  },
                  {
                    type: 'object',
                    properties: {
                      beneficiary: { $ref: '#/$defs/Beneficiary' },
                      rows: {
                        type: 'array',
                        items: { $ref: '#/definitions/LineRow' },
                      },
                      category: { $ref: '#/$defs/CategoryNode' },
                    },
                    required: ['beneficiary', 'rows'],
                  },
                ],
              };
            },
            output() {
              return { type: 'object' };
            },
          },
        },
      };

      const stdRefOutput = {
        '~standard': {
          version: 1 as const,
          vendor: 'std-defs-ref-v1',
          validate(value: unknown) {
            const v = value as PayoutRefOutput | undefined;
            if (!v?.citizen || typeof v.citizen.nationalId !== 'string') {
              return { issues: [{ message: 'Invalid citizen output' }] };
            }
            return { value: v };
          },
          jsonSchema: {
            // Intentionally return empty input() so PDPL & OpenAPI MUST inspect output()!
            input() {
              return { type: 'object' };
            },
            output() {
              return {
                $defs: {
                  CitizenRecord: {
                    type: 'object',
                    properties: {
                      nationalId: outNationalIdNode,
                      cleared: { type: 'boolean' },
                    },
                    required: ['nationalId', 'cleared'],
                  },
                },
                type: 'object',
                properties: {
                  citizen: { $ref: '#/$defs/CitizenRecord' },
                },
                required: ['citizen'],
              };
            },
          },
        },
      };

      const payoutRefTool = defineTool({
        id: 'pay.disburse',
        version: '1.0.0',
        summary: 'Disburse payout',
        mutates: true,
        policy: { minRole: 'team', requireDryRunBeforeExecute: false },
        input: stdRefInput,
        output: stdRefOutput,
        execute: async (input) => ({
          data: {
            citizen: {
              nationalId: '1077889900',
              cleared: true,
            },
          },
          undoPayload: {
            referenceCode: input.referenceCode,
            iban: input.beneficiary.iban,
          },
        }),
        undo: async () => {},
        goldenTests: [
          {
            name: 'boot-ref',
            mockPorts: () => ({}),
            input: {
              referenceCode: 'REF-01',
              beneficiary: { name: 'Beneficiary One', iban: 'SA0380000000608010167519' },
              rows: [{ title: 'Service', halalas: 500 }],
            },
            expectOutput: (o) => o.citizen.cleared === true,
          },
        ],
      });

      // 1. UI Form Descriptor resolves allOf + $defs/$ref + definitions/$ref + cyclic CategoryNode safely
      const formDesc = toUiFormDescriptor(payoutRefTool);
      const refCodeField = formDesc.fields.find((f) => f.name === 'referenceCode');
      const benField = formDesc.fields.find((f) => f.name === 'beneficiary');
      const rowsField = formDesc.fields.find((f) => f.name === 'rows');
      assert.strictEqual(refCodeField?.required, true);
      assert.strictEqual(benField?.type, 'object');
      const ibanSub = benField?.fields?.find((sf) => sf.name === 'iban');
      assert.strictEqual(ibanSub?.isPii, true);
      assert.strictEqual(ibanSub?.piiCategory, 'saudi_iban');
      assert.strictEqual(rowsField?.type, 'array');
      assert.strictEqual(rowsField?.items?.fields?.length, 2);

      // 2. Output JSON Schema compiler resolves ~standard.jsonSchema.output() & strips $defs
      const outSchema = toOutputJsonSchema(payoutRefTool) as Record<string, any>;
      assert.strictEqual(outSchema.$defs, undefined);
      assert.strictEqual(outSchema.properties?.citizen?.properties?.nationalId?.type, 'string');

      // 3. PDPL extractor discovers PII paths across both input $ref and output() $ref
      const inPii = extractPiiFieldPaths(payoutRefTool.input);
      const outPii = extractPiiFieldPaths(payoutRefTool.output);
      assert.ok(inPii.some((r) => r.path.join('.') === 'beneficiary.iban' && r.options.category === 'saudi_iban'));
      assert.ok(outPii.some((r) => r.path.join('.') === 'citizen.nationalId' && r.options.category === 'national_id'));

      // 4. Ranker indexes nested $ref property hints
      const ranked = rankCatalogTools([payoutRefTool], 'beneficiary iban', { includeUnmatchedFallback: false });
      assert.strictEqual(ranked[0]?.tool.id, 'pay.disburse');

      // 5. Runtime execution tokenizes output() PII for AI recipient and scrubs ledger PII
      const registry = await createRegistry([payoutRefTool] as const);
      const undoLedger = new InMemoryUndoLedger();
      const piiVault = new PiiSessionVault({ sessionSecret: 'std-ref-vault-secret-32-bytes-01' });
      const runtime = createRuntime({
        registry,
        undoLedger,
        piiVault,
        systemSecret: 'std-ref-sys-secret-32-bytes-0001',
      });

      const receipt = await runtime.execute(
        'pay.disburse',
        makeBaseContext({ recipient: 'ai' }),
        {
          referenceCode: 'PAY-900',
          beneficiary: { name: 'Beneficiary One', iban: 'SA4420000001234567891234' },
          rows: [{ title: 'Invoice 1', halalas: 15000 }],
        }
      );
      assert.match(receipt.data.citizen.nationalId, /^pii_ref:[0-9a-f]{16}$/);
      assert.strictEqual(JSON.stringify(receipt).includes('1077889900'), false);
      const savedUndo = await undoLedger.getUndoRecord(receipt.undoToken!);
      assert.strictEqual(JSON.stringify(savedUndo).includes('SA4420000001234567891234'), false);
    });

    it('re-hydrates pii_ref handles across worker restarts via PiiVaultStorePort and emits zero-PII TelemetryPort spans', async () => {
      const backingStore = createInMemoryPiiVaultStore();
      const sharedSecret = 'cluster-shared-vault-secret-32b!';

      const spans: Array<{ name: string; attrs: Record<string, unknown>; exceptions: string[] }> = [];
      const histograms: Array<{ name: string; value: number; attrs?: Record<string, unknown> }> = [];
      const telemetry: TelemetryPort = {
        startSpan(name, opts) {
          const record = {
            name,
            attrs: { ...(opts?.attributes ?? {}) },
            exceptions: [] as string[],
          };
          spans.push(record);
          return {
            setAttribute(k, v) {
              record.attrs[k] = v;
            },
            recordException(ex) {
              record.exceptions.push(ex instanceof Error ? ex.message : String(ex));
            },
            end() {},
          };
        },
        recordHistogram(name, value, attrs) {
          histograms.push({ name, value, ...(attrs ? { attrs } : {}) });
        },
      };

      let savedNationalId = '';
      const lookupTool = defineTool({
        id: 'kyc.fetchCitizen',
        version: '1.0.0',
        summary: 'Fetch citizen PII token',
        mutates: false,
        policy: { minRole: 'team' },
        input: z.object({ id: z.string() }),
        output: z.object({
          nationalId: pii(z.string(), { category: 'national_id' }),
          iban: pii(z.string(), { category: 'saudi_iban' }),
        }),
        execute: async () => ({
          data: {
            nationalId: '1055667788',
            iban: 'SA0380000000608010167519',
          },
        }),
        goldenTests: [
          {
            name: 'boot-fetch',
            mockPorts: () => ({}),
            input: { id: '1' },
            expectOutput: (o) => o.nationalId.length === 10,
          },
        ],
      });

      const verifyTool = defineTool({
        id: 'kyc.verifyCitizen',
        version: '1.0.0',
        summary: 'Verify citizen using pii_ref handle',
        mutates: false,
        policy: { minRole: 'team' },
        input: z.object({
          nationalId: pii(z.string().regex(/^[12]\d{9}$/), { category: 'national_id' }),
        }),
        output: z.object({ verified: z.boolean() }),
        execute: async (input) => {
          savedNationalId = input.nationalId;
          return { data: { verified: input.nationalId === '1055667788' } };
        },
        goldenTests: [
          {
            name: 'boot-verify',
            mockPorts: () => ({}),
            input: { nationalId: '1055667788' },
            expectOutput: (o) => o.verified === true,
          },
        ],
      });

      const registry = await createRegistry([lookupTool, verifyTool] as const);

      // Worker 1 generates pii_ref handle and persists to backingStore
      const vaultWorker1 = new PiiSessionVault({ sessionSecret: sharedSecret, store: backingStore });
      const runtimeWorker1 = createRuntime({ registry, piiVault: vaultWorker1, telemetry });
      const r1 = await runtimeWorker1.execute('kyc.fetchCitizen', makeBaseContext({ recipient: 'ai' }), {
        id: 'c-1',
      });
      assert.ok(r1.data.nationalId.startsWith('pii_ref:'));
      await vaultWorker1.flush();
      assert.ok(backingStore.entries.size >= 2);

      // Worker 2 boots cold with empty RAM, sharing only backingStore + sessionSecret
      const vaultWorker2 = new PiiSessionVault({ sessionSecret: sharedSecret, store: backingStore });
      const runtimeWorker2 = createRuntime({ registry, piiVault: vaultWorker2, telemetry });
      const r2 = await runtimeWorker2.execute('kyc.verifyCitizen', makeBaseContext({ recipient: 'ai' }), {
        nationalId: r1.data.nationalId,
      });
      assert.strictEqual(r2.data.verified, true);
      assert.strictEqual(savedNationalId, '1055667788');

      // Telemetry spans & histograms recorded with 0.0 B raw PII
      assert.ok(spans.length >= 2);
      assert.ok(histograms.length >= 2);
      const telemetryDump = JSON.stringify({ spans, histograms });
      assert.strictEqual(telemetryDump.includes('1055667788'), false);
      assert.strictEqual(telemetryDump.includes('SA0380000000608010167519'), false);

      // Also verify createInMemoryBlobUploadPort produces content-addressed SHA-256 handle with 0 Base64
      const blobPort = createInMemoryBlobUploadPort();
      const pdfBytes = new TextEncoder().encode('%PDF-1.7 ZATCA Invoice Attachment');
      const uploaded = await blobPort.upload(pdfBytes, {
        filename: 'invoice.pdf',
        mimeType: 'application/pdf',
      });
      assert.match(uploaded.handle, /^blob:sha256:[a-f0-9]{64}$/);
      assert.strictEqual(uploaded.sizeBytes, pdfBytes.byteLength);
      assert.deepStrictEqual(blobPort.getBytes(uploaded.handle), pdfBytes);
    });

    it('eliminates dangling $ref cycles in compiled schemas and enforces Saudi PDPL PII scrubbing at arbitrary recursion depth (>= 3)', async () => {
      interface NodeA {
        label: string;
        branchB: NodeB;
      }
      interface NodeB {
        phone: string;
        nextA?: NodeA | undefined;
      }

      const makeRecursiveDefs = (propKey: 'phone' | 'contactPhone') => ({
        NodeA: {
          type: 'object',
          properties: {
            label: { type: 'string' },
            branchB: { $ref: '#/$defs/NodeB' },
          },
          required: ['label', 'branchB'],
        },
        NodeB: {
          type: 'object',
          anyOf: [
            {
              type: 'object',
              properties: {
                [propKey]: {
                  type: 'string',
                  'x-taac-pii': { category: 'phone', redaction: 'tokenize' },
                },
                nextA: { $ref: '#/$defs/NodeA' },
              },
              required: [propKey],
            },
          ],
        },
      });

      const mutualInputSchema = {
        '~standard': {
          version: 1 as const,
          vendor: 'mutual-ref-test',
          validate(val: unknown) {
            return { value: val as { tree: NodeA } };
          },
          jsonSchema: {
            input() {
              return {
                type: 'object',
                $defs: makeRecursiveDefs('phone'),
                properties: {
                  tree: { $ref: '#/$defs/NodeA' },
                },
                required: ['tree'],
              };
            },
            output() {
              return this.input();
            },
          },
        },
      };

      const mutualOutputSchema = {
        '~standard': {
          version: 1 as const,
          vendor: 'mutual-ref-test',
          validate(val: unknown) {
            return { value: val as { echoedTree: unknown } };
          },
          jsonSchema: {
            input() {
              return { type: 'object', properties: {} };
            },
            output() {
              return {
                type: 'object',
                $defs: makeRecursiveDefs('contactPhone'),
                properties: {
                  echoedTree: { $ref: '#/$defs/NodeA' },
                },
                required: ['echoedTree'],
              };
            },
          },
        },
      };

      const mapInputToOutput = (node: NodeA): any => ({
        label: node.label,
        branchB: {
          contactPhone: node.branchB.phone,
          ...(node.branchB.nextA ? { nextA: mapInputToOutput(node.branchB.nextA) } : {}),
        },
      });

      const mutualTool = defineTool({
        id: 'org.syncHierarchy',
        version: '1.0.0',
        summary: 'Sync recursive hierarchy with PDPL protection',
        mutates: true,
        policy: { minRole: 'team' },
        input: mutualInputSchema,
        output: mutualOutputSchema,
        execute: async (input) => {
          const echoedTree = mapInputToOutput(input.tree);
          return {
            data: { echoedTree },
            undoPayload: { originalTree: input.tree, echoedTree },
          };
        },
        undo: async () => {},
        goldenTests: [
          {
            name: 'boot-mutual',
            mockPorts: () => ({}),
            input: {
              tree: {
                label: 'root',
                branchB: { phone: '+966501112233' },
              },
            },
            expectOutput: (o: any) => o.echoedTree.label === 'root',
          },
        ],
      });

      // 1. Compiled tool, strict OpenAI, output, and UI form schemas must contain 0 dangling $ref pointers
      const llamaSchema = toToolJsonSchema(mutualTool);
      const strictOpenAi = toStrictOpenAiToolSchema(mutualTool);
      const outJsonSchema = toOutputJsonSchema(mutualTool);
      const formDesc = toUiFormDescriptor(mutualTool);

      assert.strictEqual(JSON.stringify(llamaSchema).includes('"$ref"'), false);
      assert.strictEqual(JSON.stringify(strictOpenAi).includes('"$ref"'), false);
      assert.strictEqual(JSON.stringify(outJsonSchema).includes('"$ref"'), false);
      assert.strictEqual(formDesc.fields[0]?.name, 'tree');

      // 2. Depth 1, Depth 2, and Depth 3 PII values (including output-only raw phones not present in input!) must ALL be scrubbed
      const registry = await createRegistry([mutualTool] as const);
      const ledger = new InMemoryUndoLedger();
      const runtime = createRuntime({
        registry,
        undoLedger: ledger,
        systemSecret: 'mutual-ref-pdpl-secret-32-bytes!',
      });

      const deepInput = {
        tree: {
          label: 'lvl-1',
          branchB: {
            phone: '+966500000001',
            nextA: {
              label: 'lvl-2',
              branchB: {
                phone: '+966500000002',
                nextA: {
                  label: 'lvl-3',
                  branchB: {
                    phone: '+966500000003',
                  },
                },
              },
            },
          },
        },
      };

      const aiReceipt = await runtime.execute(
        'org.syncHierarchy',
        makeBaseContext({ recipient: 'ai' }),
        deepInput
      );
      const aiDump = JSON.stringify(aiReceipt);
      assert.strictEqual(aiDump.includes('+966500000001'), false);
      assert.strictEqual(aiDump.includes('+966500000002'), false);
      assert.strictEqual(aiDump.includes('+966500000003'), false);
      assert.match(
        (aiReceipt.data.echoedTree as any).branchB.nextA.branchB.nextA.branchB.contactPhone,
        /^pii_ref:[0-9a-f]{16}$/
      );

      const undoRecord = await ledger.getUndoRecord(aiReceipt.undoToken!);
      const ledgerDump = JSON.stringify(undoRecord);
      assert.strictEqual(ledgerDump.includes('+966500000001'), false);
      assert.strictEqual(ledgerDump.includes('+966500000002'), false);
      assert.strictEqual(ledgerDump.includes('+966500000003'), false);

      // 3. Also verify output-only depth-3 PII (never registered via input) is tokenized via recursive cycle matching
      const outputOnlyReadTool = defineTool({
        id: 'org.readHierarchy',
        version: '1.0.0',
        summary: 'Read recursive hierarchy',
        mutates: false,
        policy: { minRole: 'user' },
        input: z.object({ orgId: z.string() }),
        output: mutualOutputSchema,
        execute: async () => ({
          data: {
            echoedTree: {
              label: 'd1',
              branchB: {
                contactPhone: '+966559991111',
                nextA: {
                  label: 'd2',
                  branchB: {
                    contactPhone: '+966559992222',
                    nextA: {
                      label: 'd3',
                      branchB: {
                        contactPhone: '+966559993333',
                      },
                    },
                  },
                },
              },
            },
          },
        }),
        goldenTests: [
          {
            name: 'boot-read-hier',
            mockPorts: () => ({}),
            input: { orgId: 'o1' },
            expectOutput: (o: any) => o.echoedTree.label === 'd1',
          },
        ],
      });

      const readReg = await createRegistry([outputOnlyReadTool] as const);
      const readRuntime = createRuntime({
        registry: readReg,
        systemSecret: 'read-hier-pdpl-secret-32-bytes!!',
      });
      const readReceipt = await readRuntime.execute(
        'org.readHierarchy',
        makeBaseContext({ recipient: 'ai' }),
        { orgId: 'ksa-hq' }
      );
      const readDump = JSON.stringify(readReceipt);
      assert.strictEqual(readDump.includes('+966559991111'), false);
      assert.strictEqual(readDump.includes('+966559992222'), false);
      assert.strictEqual(readDump.includes('+966559993333'), false);
      assert.match(
        (readReceipt.data.echoedTree as any).branchB.nextA.branchB.nextA.branchB.contactPhone,
        /^pii_ref:[0-9a-f]{16}$/
      );
    });
  });

  describe('Cooperative AbortSignal Cancellation & PDPL-Scrubbed Progress Streaming', () => {
    it('streams scrubbed progress events and aborts mid-execution with 499 ERR_ABORTED', async () => {
      const progressEvents: any[] = [];

      const batchAuditTool = defineTool({
        id: 'audit.scanBatch',
        version: '1.0.0',
        summary: 'Long-running batch audit with progress and cancellation',
        mutates: false,
        policy: { minRole: 'auditor' },
        input: z.object({
          nationalId: pii(z.string(), { category: 'national_id' }),
          steps: z.number().int().min(1).max(10),
        }),
        output: z.object({ completedSteps: z.number() }),
        execute: async (input, ctx) => {
          for (let i = 1; i <= input.steps; i++) {
            if (ctx.signal?.aborted) {
              throw TaacError.aborted('Batch scan cancelled');
            }
            await ctx.reportProgress?.({
              step: `step-${i}`,
              current: i,
              total: input.steps,
              percent: Math.round((i / input.steps) * 100),
              message: `Scanning record for ${input.nationalId} (٠٥٠١٢٣٤٥٦٧)`,
            });
            if (ctx.signal?.aborted) {
              throw TaacError.aborted('Batch scan cancelled');
            }
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, 5);
              ctx.signal?.addEventListener(
                'abort',
                () => {
                  clearTimeout(timer);
                  resolve();
                },
                { once: true }
              );
            });
          }
          return { data: { completedSteps: input.steps } };
        },
        goldenTests: [
          {
            name: 'boot-scan',
            mockPorts: () => ({}),
            input: { nationalId: '1022334455', steps: 1 },
            expectOutput: (o) => o.completedSteps === 1,
          },
        ],
      });

      const registry = await createRegistry([batchAuditTool] as const);
      const runtime = createRuntime({ registry });

      // 1. Complete run with progress reporting — verify 0.0 B raw PII in progress stream
      const done = await runtime.execute(
        'audit.scanBatch',
        makeBaseContext({
          callerRole: 'auditor',
          recipient: 'mcp',
          reportProgress: (ev: unknown) => {
            progressEvents.push(ev);
          },
        }),
        { nationalId: '1099887766', steps: 3 }
      );
      assert.strictEqual(done.data.completedSteps, 3);
      assert.strictEqual(progressEvents.length, 3);
      const progressJson = JSON.stringify(progressEvents);
      assert.strictEqual(progressJson.includes('1099887766'), false);
      assert.strictEqual(progressJson.includes('٠٥٠١٢٣٤٥٦٧'), false);

      // 2. Pre-aborted signal fails closed before execution with 499 ERR_ABORTED
      const preAborted = new AbortController();
      preAborted.abort('Operator clicked Stop');
      await assert.rejects(
        () =>
          runtime.execute(
            'audit.scanBatch',
            makeBaseContext({ callerRole: 'auditor', signal: preAborted.signal }),
            { nationalId: '1099887766', steps: 3 }
          ),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === TAAC_ERROR_CODES.ERR_ABORTED &&
          err.statusCode === 499
      );

      // 3. Mid-flight cancellation aborts cleanly
      const midAbort = new AbortController();
      await assert.rejects(
        () =>
          runtime.execute(
            'audit.scanBatch',
            makeBaseContext({
              callerRole: 'auditor',
              signal: midAbort.signal,
              reportProgress: (ev: any) => {
                if (ev.current === 1) midAbort.abort('Mid-flight stop');
              },
            }),
            { nationalId: '1099887766', steps: 5 }
          ),
        (err: unknown) => err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_ABORTED
      );
      await new Promise((r) => setImmediate(r));

      // 4. Cooperative abort triggered inside reportProgress listener halts mutating execute() immediately via throwIfAborted(signal)
      let mutatedAfterProgress = false;
      const mutatingProgressTool = defineTool({
        id: 'audit.mutatingProgress',
        version: '1.0.0',
        summary: 'Mutating tool yielding progress before mutation',
        mutates: true,
        policy: { minRole: 'team' },
        input: z.object({ label: z.string() }),
        output: z.object({ ok: z.boolean() }),
        execute: async (input, ctx) => {
          await ctx.reportProgress?.({
            step: 'pre-mutate',
            current: 1,
            total: 2,
            percent: 50,
            message: `Preparing ${input.label}`,
          });
          // Intentionally no manual ctx.signal?.aborted re-check here
          mutatedAfterProgress = true;
          return { data: { ok: true }, undoPayload: { label: input.label } };
        },
        undo: async () => {
          mutatedAfterProgress = false;
        },
        goldenTests: [
          {
            name: 'mutating-progress-boot',
            mockPorts: () => ({ computeStateHash: () => String(mutatedAfterProgress) }),
            input: { label: 'test' },
            expectOutput: (o) => o.ok === true,
            verifyUndo: true,
          },
        ],
      });
      const mutReg = await createRegistry([mutatingProgressTool] as const);
      mutatedAfterProgress = false;
      const mutRuntime = createRuntime({ registry: mutReg });
      const listenerAbort = new AbortController();
      await assert.rejects(
        () =>
          mutRuntime.execute(
            'audit.mutatingProgress',
            makeBaseContext({
              callerRole: 'team',
              signal: listenerAbort.signal,
              reportProgress: () => {
                listenerAbort.abort('Stop during reportProgress');
              },
            }),
            { label: 'release-cutover' }
          ),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === TAAC_ERROR_CODES.ERR_ABORTED &&
          err.statusCode === 499
      );
      await new Promise((r) => setImmediate(r));
      assert.strictEqual(
        mutatedAfterProgress,
        false,
        'wrapScrubbedProgress must throwIfAborted(signal) immediately after reportProgress so post-progress mutations never execute'
      );
    });
  });

  describe('520-Tool Bilingual (AR/EN) BM25 & Consonantal Root Ranker (< 250 Zone A Tokens)', () => {
    it('ranks 520 enterprise tools in Arabic (broken plurals + tashkeel) and English within < 250 Zone A tokens', () => {
      const domains = [
        { prefix: 'hr.emp', en: 'Manage employee record', ar: 'إدارة ملف الموظف والموارد البشرية', tag: 'hr' },
        { prefix: 'scm.ship', en: 'Track container customs', ar: 'تتبع شحنات المستودع والتخليص الجمركي', tag: 'logistics' },
        { prefix: 'leg.doc', en: 'Review vendor clause', ar: 'مراجعة عقود الموردين والامتثال القانوني', tag: 'legal' },
        { prefix: 'sec.fw', en: 'Audit security policy', ar: 'تدقيق سياسات أمن الشبكات والصلاحيات', tag: 'security' },
        { prefix: 'crm.tkt', en: 'Resolve support case', ar: 'معالجة تذاكر الدعم الفني للعملاء', tag: 'support' },
      ];

      const catalogTools: ToolDefinition[] = [];
      for (let i = 0; i < 518; i++) {
        const d = domains[i % domains.length]!;
        catalogTools.push({
          id: `${d.prefix}_${i}`,
          version: '1.0.0',
          summary: d.en,
          summaryAr: `${d.ar} ${i}`,
          tags: [d.tag, `domain_${i % 10}`],
          mutates: i % 2 === 0,
          policy: { minRole: i % 5 === 0 ? 'admin' : 'user' },
          input: z.object({ id: z.string() }),
          output: z.object({ ok: z.boolean() }),
          execute: async () => ({ data: { ok: true } }),
        });
      }

      // Target Arabic + English ZATCA tools embedded inside the 520-tool estate (Zone A <= 15 tok/tool)
      catalogTools.push({
        id: 'zatca.issueInvoice',
        version: '1.0.0',
        summary: 'Issue ZATCA invoice with QR',
        summaryAr: 'إصدار فاتورة ضريبية إلكترونية متوافقة مع الزكاة والضريبة',
        tags: ['zatca', 'invoice', 'vat', 'فاتورة', 'ضريبة'],
        mutates: true,
        policy: { minRole: 'team' },
        input: z.object({ customerId: z.string(), subtotalHalalas: z.number() }),
        output: z.object({ invoiceId: z.string() }),
        execute: async () => ({ data: { invoiceId: 'inv-1' } }),
      });

      catalogTools.push({
        id: 'zatca.applyDiscount',
        version: '1.0.0',
        summary: 'Apply discount to invoice',
        summaryAr: 'تطبيق خصم تجاري على الفاتورة المصدرة',
        tags: ['zatca', 'discount', 'خصم', 'فاتورة'],
        mutates: true,
        policy: { minRole: 'team' },
        input: z.object({ invoiceId: z.string(), discountHalalas: z.number() }),
        output: z.object({ status: z.string() }),
        execute: async () => ({ data: { status: 'DISCOUNTED' } }),
      });

      assert.strictEqual(catalogTools.length, 520);

      // 1. Arabic query with diacritics + broken plural "فَوَاتِير" matches singular "فاتورة" via consonantal root skeleton
      const t0 = performance.now();
      const arFiltered = toFilteredCompactCatalog(
        catalogTools,
        'إِصْدَار فَوَاتِير ضَرِيبِيَّة للزكاة',
        { maxTokens: 240 }
      );
      const elapsedMs = performance.now() - t0;

      assert.strictEqual(arFiltered.totalTools, 520);
      assert.ok(arFiltered.totalTokens > 0 && arFiltered.totalTokens < 250, `Expected < 250 tokens, got ${arFiltered.totalTokens}`);
      assert.ok(elapsedMs < 50, `Expected fast BM25 ranking (< 50ms), took ${elapsedMs.toFixed(2)}ms`);
      assert.strictEqual(arFiltered.matches[0]?.tool.id, 'zatca.issueInvoice');

      // 2. English query ranks commercial discount #1 within < 250 tokens
      const enFiltered = toFilteredCompactCatalog(
        catalogTools,
        'apply commercial discount to invoice',
        { maxTokens: 240 }
      );
      assert.ok(enFiltered.totalTokens < 250);
      assert.strictEqual(enFiltered.matches[0]?.tool.id, 'zatca.applyDiscount');

      // 3. RBAC role filter ('auditor') excludes 'team' and 'admin' mutating tools
      const auditorMatches = rankCatalogTools(catalogTools, 'zatca invoice', {
        callerRole: 'auditor',
        includeUnmatchedFallback: false,
      });
      assert.strictEqual(
        auditorMatches.some((m) => m.tool.id === 'zatca.issueInvoice'),
        false,
        'Auditor must not see minRole=team tools in filtered catalog'
      );

      // 4. Unmatched query with includeUnmatchedFallback: false returns empty array cleanly
      const noMatches = rankCatalogTools(catalogTools, 'zzzz_nonexistent_quantum_flux_999', {
        includeUnmatchedFallback: false,
      });
      assert.strictEqual(noMatches.length, 0);

      // 5. Inseparable Arabic clitic prepositions/conjunctions (بفاتورة، وفواتير، وبالضريبة، بخصم) match #1
      const cliticInvoice = toFilteredCompactCatalog(catalogTools, 'إصدار بفاتورة وبالضريبة', {
        maxTokens: 240,
      });
      assert.strictEqual(cliticInvoice.matches[0]?.tool.id, 'zatca.issueInvoice');

      const cliticPlural = toFilteredCompactCatalog(catalogTools, 'وفواتير الزكاة', {
        maxTokens: 240,
      });
      assert.strictEqual(cliticPlural.matches[0]?.tool.id, 'zatca.issueInvoice');

      const cliticDiscount = toFilteredCompactCatalog(catalogTools, 'تعديل بخصم للفاتورة', {
        maxTokens: 240,
      });
      assert.strictEqual(cliticDiscount.matches[0]?.tool.id, 'zatca.applyDiscount');

      // Verify PII_METADATA_SYMBOL remains exported for custom Standard Schema wrappers
      assert.strictEqual(typeof PII_METADATA_SYMBOL, 'symbol');
    });
  });

  describe('Adversarial Edge Cases: Manual Rollback, Commit-Boundary Abort & Multi-Worker Replay Masking', () => {
    it('rejects manual tx.rollback() inside withTransaction with 409 ERR_TRANSACTION_CLOSED and preserves rolledBackUndoTokens on commit-boundary abort', async () => {
      const activeItems = new Set<string>();
      const itemTool = defineTool({
        id: 'inv.allocateSlot',
        version: '1.0.0',
        summary: 'Allocate slot',
        mutates: true,
        policy: { minRole: 'team', requireDryRunBeforeExecute: false },
        input: z.object({ slot: z.string() }),
        output: z.object({ allocated: z.string() }),
        execute: async (input) => {
          activeItems.add(input.slot);
          return { data: { allocated: input.slot }, undoPayload: { slot: input.slot } };
        },
        undo: async (p: { slot: string }) => {
          activeItems.delete(p.slot);
        },
        goldenTests: [
          {
            name: 'boot',
            mockPorts: () => ({}),
            input: { slot: 'boot-s' },
            expectOutput: (o) => o.allocated === 'boot-s',
          },
        ],
      });

      const registry = await createRegistry([itemTool] as const);
      activeItems.clear();
      const runtime = createRuntime({
        registry,
        undoLedger: new InMemoryUndoLedger(),
        systemSecret: 'edge-tx-secret-32-bytes-key-0001',
      });

      // (a) Calling await tx.rollback() inside withTransaction without throwing MUST NOT synthesize COMMITTED
      await assert.rejects(
        () =>
          runtime.withTransaction(makeBaseContext(), async (tx) => {
            await tx.execute('inv.allocateSlot', { slot: 'manual-rb-1' });
            await tx.rollback();
            return 'silently-returned';
          }),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === TAAC_ERROR_CODES.ERR_TRANSACTION_CLOSED &&
          err.statusCode === 409
      );
      assert.strictEqual(activeItems.has('manual-rb-1'), false);

      // (b) AbortSignal triggered right before commit rolls back committed steps AND preserves rolledBackUndoTokens
      const boundaryAbort = new AbortController();
      let capturedAbortErr: TaacError | undefined;
      await assert.rejects(
        () =>
          runtime.withTransaction(makeBaseContext({ signal: boundaryAbort.signal }), async (tx) => {
            await tx.execute('inv.allocateSlot', { slot: 'boundary-1' });
            await tx.execute('inv.allocateSlot', { slot: 'boundary-2' });
            boundaryAbort.abort('Aborted right at commit boundary');
            return 'unreachable-commit';
          }),
        (err: unknown) => {
          if (err instanceof TaacError) capturedAbortErr = err;
          return err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_ABORTED;
        }
      );
      assert.strictEqual(activeItems.size, 0);
      const details = capturedAbortErr?.details as { rolledBackUndoTokens?: string[] } | undefined;
      assert.strictEqual(details?.rolledBackUndoTokens?.length, 2);
    });

    it('hydrates PiiVaultStorePort tokens on cross-worker idempotency replay for human recipients', async () => {
      const backingStore = createInMemoryPiiVaultStore();
      const sharedLedger = new InMemoryUndoLedger();
      const sharedSecret = 'multi-worker-replay-secret-32-bytes';

      const createAccountTool = defineTool({
        id: 'acct.openKyc',
        version: '1.0.0',
        summary: 'Open KYC account',
        mutates: true,
        policy: { minRole: 'team', requireDryRunBeforeExecute: false },
        input: z.object({ accountCode: z.string() }),
        output: z.object({
          accountCode: z.string(),
          nationalId: pii(z.string(), { category: 'national_id' }),
        }),
        execute: async (input) => ({
          data: { accountCode: input.accountCode, nationalId: '1055667788' },
          undoPayload: { accountCode: input.accountCode },
        }),
        undo: async () => {},
        goldenTests: [
          {
            name: 'boot',
            mockPorts: () => ({}),
            input: { accountCode: 'A1' },
            expectOutput: (o) => o.accountCode === 'A1',
          },
        ],
      });

      const registry = await createRegistry([createAccountTool] as const);

      // Worker 1 executes and stores pii_ref in sharedLedger + encrypted plaintext in backingStore
      const vault1 = new PiiSessionVault({ sessionSecret: sharedSecret, store: backingStore });
      const runtime1 = createRuntime({
        registry,
        undoLedger: sharedLedger,
        piiVault: vault1,
        systemSecret: sharedSecret,
      });
      const r1 = await runtime1.execute(
        'acct.openKyc',
        makeBaseContext({ idempotencyKey: 'shared-idem-777', recipient: 'ai' }),
        { accountCode: 'ACC-900' }
      );
      assert.match(r1.data.nationalId, /^pii_ref:[0-9a-f]{16}$/);
      await vault1.flush();

      // Worker 2 (cold RAM vault) replays same idempotencyKey for 'human' UI recipient -> exact mask 1******788
      const vault2 = new PiiSessionVault({ sessionSecret: sharedSecret, store: backingStore });
      const runtime2 = createRuntime({
        registry,
        undoLedger: sharedLedger,
        piiVault: vault2,
        systemSecret: sharedSecret,
      });
      const r2 = await runtime2.execute(
        'acct.openKyc',
        makeBaseContext({ idempotencyKey: 'shared-idem-777', recipient: 'human' }),
        { accountCode: 'ACC-900' }
      );
      assert.strictEqual(r2.replay, true);
      assert.strictEqual(r2.data.nationalId, '1******788');
    });
  });
});
