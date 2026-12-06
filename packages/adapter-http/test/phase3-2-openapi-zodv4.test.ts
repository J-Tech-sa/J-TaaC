// SPDX-License-Identifier: Apache-2.0
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  z,
  defineTool,
  pii,
  createRegistry,
  createRuntime,
  InMemoryUndoLedger,
} from '@j-tech-sa/taac';
import { createHttpAdapter, generateOpenApiSpec } from '../src/index.ts';

describe('Phase 13 Wave 3 Stage 3.2 — OpenAPI Zod v4 Cross-Package Parity (JTAC-17)', () => {
  it('generates OpenAPI 3.1.0 schemas cleanly for .transform(), .pipe(), z.date(), z.coerce.date(), and z.bigint()', async () => {
    const complexTool = defineTool({
      id: 'zodv4.temporal.transform',
      version: '1.0.0',
      summary: 'Exercise Zod v4 dates, bigints, transforms, and pipes across OpenAPI',
      mutates: true,
      policy: { minRole: 'team' },
      input: z.object({
        dueDate: z.date(),
        coerceDate: z.coerce.date(),
        bigTotal: z.bigint(),
        normalizedCode: z
          .string()
          .trim()
          .transform((s) => s.toUpperCase()),
        nationalId: z
          .string()
          .transform((v) => v.trim())
          .pipe(pii(z.string().regex(/^[12]\d{9}$/), { category: 'national_id' })),
      }),
      output: z.object({
        recordedAt: z.date(),
        ledgerSeq: z.bigint(),
        statusTransformed: z.string().transform((v) => v.trim()),
        statusPiped: z.string().transform((v) => v.trim()).pipe(z.string()),
      }),
      execute: async (inp) => ({
        data: {
          recordedAt: inp.dueDate,
          ledgerSeq: inp.bigTotal,
          statusTransformed: inp.normalizedCode,
          statusPiped: inp.normalizedCode,
        },
        undoPayload: {},
      }),
      undo: async () => {},
      goldenTests: [
        {
          name: 'zodv4 smoke',
          input: {
            dueDate: new Date('2026-11-21T00:00:00.000Z'),
            coerceDate: new Date('2026-11-22T00:00:00.000Z'),
            bigTotal: 42n,
            normalizedCode: ' ok ',
            nationalId: '1098765432',
          },
          expectOutput: (out) => out.ledgerSeq === 42n && out.statusPiped === 'OK',
        },
      ],
    });

    const registry = await createRegistry([complexTool]);
    const runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      systemSecret: 'phase3-2-http-zodv4-openapi-secret-012345',
    });

    const spec = generateOpenApiSpec(registry, {
      basePath: '/taac',
      openApiTitle: 'Zod v4 OpenAPI Spec',
      openApiVersion: '0.3.1',
    }) as Record<string, any>;

    assert.equal(spec.openapi, '3.1.0');
    const paths = spec.paths as Record<string, any>;
    assert.ok(paths['/taac/tools/zodv4.temporal.transform/execute']);
    assert.ok(paths['/taac/tools/zodv4.temporal.transform/dry-run']);

    const execPost = paths['/taac/tools/zodv4.temporal.transform/execute'].post;
    const reqSchemaRef = execPost.requestBody.content['application/json'].schema as { $ref?: string };
    assert.equal(reqSchemaRef.$ref, '#/components/schemas/zodv4.temporal.transform.Input');

    const compSchemas = (spec.components as Record<string, any>).schemas as Record<string, any>;
    const reqProps = compSchemas['zodv4.temporal.transform.Input']?.properties as Record<string, any>;
    assert.ok(reqProps);

    assert.equal(reqProps.dueDate.type, 'string');
    assert.equal(reqProps.dueDate.format, 'date-time');
    assert.equal(reqProps.coerceDate.type, 'string');
    assert.equal(reqProps.coerceDate.format, 'date-time');
    assert.ok(reqProps.bigTotal.type === 'integer' || reqProps.bigTotal.type === 'string');
    assert.equal(reqProps.normalizedCode.type, 'string');
    assert.equal(reqProps.nationalId.type, 'string');

    const resDataProps = compSchemas['zodv4.temporal.transform.Output']?.properties as Record<string, any>;
    assert.ok(resDataProps);
    assert.equal(resDataProps.recordedAt.type, 'string');
    assert.equal(resDataProps.recordedAt.format, 'date-time');
    assert.ok(resDataProps.ledgerSeq.type === 'integer' || resDataProps.ledgerSeq.type === 'string');
    assert.ok('statusTransformed' in resDataProps);
    assert.equal(resDataProps.statusPiped.type, 'string');

    // Also verify GET /taac/openapi.json serves cleanly through HTTP adapter
    const app = createHttpAdapter(runtime, { basePath: '/taac', allowUnverifiedClaimsForDev: true });
    const httpRes = await app.request('/taac/openapi.json');
    assert.equal(httpRes.status, 200);
    const liveSpec = (await httpRes.json()) as Record<string, any>;
    assert.ok(liveSpec.paths['/taac/tools/zodv4.temporal.transform/execute']);
  });
});
