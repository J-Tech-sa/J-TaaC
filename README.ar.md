<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/assets/logo-cyan-rev.png">
    <source media="(prefers-color-scheme: light)" srcset="brand/assets/logo-cyan.png">
    <img alt="J-Tech — J-TaaC" src="brand/assets/logo-cyan.png" width="120">
  </picture>
</p>

<h1 align="center">J-TaaC</h1>

<p align="center">
  <strong>منصة الأدوات السيادية كجوهر تطبيق (<code>@j-tech-sa/taac</code>) — حزمة تطوير تطبيقات جاهزة للذكاء الاصطناعي وقابلة للتراجع</strong><br>
  عقد <code>TypeScript</code> واحد -&gt; <code>5</code> واجهات متزامنة · خروج شبكي وتسرب بيانات شخصية <code>0.0 B</code> · ترخيص <code>Apache-2.0</code>
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: Apache-2.0" src="brand/assets/badge-license.svg" height="20"></a>
  <a href="package.json"><img alt="Node.js >= 22" src="brand/assets/badge-node.svg" height="20"></a>
  <a href="tsconfig.base.json"><img alt="TypeScript Strict ESM" src="brand/assets/badge-typescript.svg" height="20"></a>
  <a href="SECURITY.md"><img alt="WAN Egress: 0.0 B" src="brand/assets/badge-wan.svg" height="20"></a>
  <br>
  <a href="README.md">English</a> · <strong>العربية</strong> · <a href="https://github.com/J-Tech-sa/J-TaaC">GitHub</a> · <a href="https://github.com/J-Tech-sa/J-TaaC/discussions">المناقشات</a> · <a href="https://starify.thej.sa/">الموقع الرسمي</a>
</p>

---

<div dir="rtl">

## المحتويات

- [التثبيت](#التثبيت)
- [لماذا J-TaaC؟](#لماذا-j-taac)
- [تجربة فورية خلال 30 ثانية](#تجربة-فورية-خلال-30-ثانية)
- [إعداد J-TaaC عبر وكيلك الذكي](#إعداد-j-taac-عبر-وكيلك-الذكي)
- [البدء السريع](#البدء-السريع)
  - [1. عرّف أداتك القابلة للتراجع مرة واحدة (@j-tech-sa/taac)](#1-عرّف-أداتك-القابلة-للتراجع-مرة-واحدة-j-tech-sataac)
  - [2. التشغيل عبر جميع الواجهات الخمس دون تكرار](#2-التشغيل-عبر-جميع-الواجهات-الخمس-دون-تكرار)
- [الحزم والوثائق](#الحزم-والوثائق)
- [ملخص النتائج المعيارية](#ملخص-النتائج-المعيارية)
- [منظومة J-Tech](#منظومة-j-tech)
- [الأمن والحوكمة والترخيص](#الأمن-والحوكمة-والترخيص)

---

> **خط الأساس المعتمد:** **`v0.7.0`** · اجتياز **`976`** اختباراً (`951 / 951` للحزم + `25 / 26` للمعايير مع تخطٍ اختياري واحد وصفر إخفاقات عبر **`317`** مجموعة) · اجتياز **`12 / 12`** بوابة إطلاق (`0` معلّق) · اعتماد وقت تشغيل صفري على `J-Agent` · خروج شبكي افتراضي **`0.0 B`** · **`5 / 5`** حزم مضغوطة (**`390,558 B`**) · [`https://github.com/J-Tech-sa/J-TaaC`](https://github.com/J-Tech-sa/J-TaaC)

---

## التثبيت

ثبّت النواة الأساسية (`Node.js >= 22` لمسار `@j-tech-sa/taac/node`):

<div dir="ltr">

```bash
pnpm add @j-tech-sa/taac
# or with npm:
npm install @j-tech-sa/taac
```

</div>

أضف محوّلات الواجهات الاختيارية التي يحتاجها تطبيقك فقط:

- **`@j-tech-sa/taac-http`** — واجهة `REST API` + مواصفات `OpenAPI 3.1` + بث مباشر + عميل المتصفح `/client`
- **`@j-tech-sa/taac-mcp`** — خادم `MCP` منخفض الرموز (`stdio` و`Streamable HTTP`) لـ Claude وCursor وWindsurf
- **`@j-tech-sa/taac-ui`** — نماذج مراجعة وتراجع ثنائية اللغة عربي/إنجليزي (`/react` و`/solid` و`/headless`)
- **`@j-tech-sa/taac-j-agent`** — جسر محلي خاص (`Mode 0660 UDS`) للربط مع **`J-Agent`** على خوادمك الخاصة فقط

---

## لماذا J-TaaC؟

تفرض تطبيقات الذكاء الاصطناعي الحديثة تكرار تعريف القدرة نفسها عبر 4–5 طبقات منفصلة (`Zod`، مسارات `REST`، مواصفات `OpenAPI`، مخططات `MCP` ضخمة تُرسل في كل دورة، ونماذج واجهة مستخدم مع كود حجب البيانات الشخصية والتراجع). يحوّل **`J-TaaC`** عقد `defineTool()` واحداً إلى **5 واجهات متزامنة** بسلامة مدمجة:

| التحدي دون `J-TaaC` | ما يمنحه عقد `defineTool()` الواحد | النتيجة الموثّقة (`v0.7.0`) |
| :--- | :--- | :--- |
| **تضخّم استهلاك رموز `MCP` و`OpenAPI`** | **فهرس مضغوط من مستويين ومرتّب عربي/إنجليزي (`BM25`):** إرسال فهرس `<= 15` رمزاً للأداة (`< 250` رمزاً لـ `500+` أداة) وتحميل المخطط الكامل عند الاستدعاء فقط | **`607` رموز** لـ `50` أداة · وفر **`-87.18%`** أمام `MCP` و **`-93.29%`** أمام `OpenAPI` عبر `10` دورات |
| **تكرار الكود وانحراف المخططات** | **مصدر واحد -> `5` واجهات واستدلال أنواع كامل:** واجهات `REST` + `OpenAPI 3.1.0` + `MCP` (`stdio` / `Streamable HTTP`) + واجهات `React 19` / `SolidJS 1.9` / `Headless` + مقبس `Mode 0660 UDS` | تقليص الأسطر **`-68.71%`** (`83.3` مقابل `266.1`) · نجاح **`7 / 7 (100%)`** مقابل `0 / 7` |
| **تعديلات مدمّرة دون قابلية تراجع** | **دورة `dryRun -> execute -> undo` + قفل تزامن `TOCTOU`:** معاينة الفروقات ونطاق الأثر (`blastRadius`)، رفض الانحراف (`409`)، رمز تراجع `SQLite WAL` أحادي الاستخدام، تراجع مجموعي بترتيب `LIFO`، والتحقق المتدرج (`requiresStepUp`) لأدوات التعديل والقراءة الحساسة | حماية `TOCTOU` والتراجع **`100%`** · **`5 / 5`** في سيناريوهات `τ-Bench` مقابل **`0 / 5`** للوضع الافتراضي |
| **تسرب البيانات الشخصية إلى النماذج والسجلات** | **خزنة `pii_ref` ثنائية الاتجاه وآمنة ضد إعادة الدخول (`0.0 B` تسرب):** تحويل الحقول الموسومة بـ `pii()` والنصوص الحرة (بما يشمل مفاتيح `AWS` ورموز `JWT` افتراضياً ومؤشرات الشبكة اختيارياً) وفق **نظام حماية البيانات الشخصية (المادة 29 - PDPL Article 29)** إلى رموز `pii_ref:<16hex>` | **`0.0 B`** بيانات خام متسربة (مقابل `40–513 B`) · إتمام سلاسل متعددة الخطوات بنسبة **`100%`** |
| **مرور الدوال الوهمية وترويسات الهوية المزيفة** | **اختبارات إقلاع حتمية (`goldenTests`) والتحقق الصارم:** رفض الأدوات الوهمية عند التشغيل (`400`) ورفض الترويسات غير الموثقة والصلاحيات المتجاوزة (`403`) | كشف الدوال الوهمية عند الإقلاع **`100%`** · قبول **`0`** ترويسات مزيفة |
| **غياب تتبع الأداء وتدقيق حالات الرفض** | **رصد مدمج صفر البيانات الشخصية وتتبع `W3C traceparent` (`v0.7.0`):** بث أحداث `ExecutionEvent` مجمّدة عبر `onExecutionEvent` مع تغطية حالات الرفض المسبقة (`403`) وتمرير `traceparent` بأداء `O(1)` مقاوم لـ `ReDoS` عبر `REST` و`MCP` و`Mode 0660 UDS`، وتحديثات أمنية لـ `hono ^4.13.28` و`@modelcontextprotocol/sdk 1.32.3` | **`0.0 B`** بيانات شخصية خام · **`0`** تخصيص ذاكرة عند التعطيل |

<div dir="ltr">

```mermaid
flowchart LR
    Contract["1 defineTool() Contract"] --> REST["REST + OpenAPI 3.1"]
    Contract --> MCP["Progressive / Streamable HTTP MCP"]
    Contract --> Schemas["Strict Function Schemas"]
    Contract --> UI["React 19 / SolidJS 1.9 / Headless Auto-UI"]
    Contract --> UDS["Mode 0660 UDS J-Agent Bridge"]

    REST --> Guards["PiiSessionVault · UndoLedger · goldenTests"]
    MCP --> Guards
    Schemas --> Guards
    UI --> Guards
    UDS --> Guards
```

</div>

---

## تجربة فورية خلال 30 ثانية

يعمل مثال الفوترة الإلكترونية السعودي الكامل (وسوم المرحلة الثانية لهيئة الزكاة والضريبة والجمارك `ZATCA Phase-2 Tags 1..9` و**PDPL Article 29**) محلياً خلال ثوانٍ:

<div dir="ltr">

```bash
pnpm install --frozen-lockfile --ignore-scripts && pnpm build && PORT=4090 pnpm --filter @j-tech-sa/example-zatca-invoice-slice start
```

</div>

يعرض الخادم المحلي لوحة `/ui` التفاعلية، ونقاط `/taac` لـ `REST`، وملف `/taac/openapi.json` دون أي اتصال خارجي، وفهرس `/taac/catalog` التدريجي.

---

## إعداد J-TaaC عبر وكيلك الذكي

يمكنك لصق التوجيهات الجاهزة داخل **Claude Code أو Cursor أو Antigravity أو Windsurf أو Codex أو Copilot أو `J-Agent`** مع الالتزام بضوابط [`AGENTS.md`](AGENTS.md):

1. **تغليف خادم حالي أو مواصفات `OpenAPI`:** استخدم `defineTool()` و`definePort()` (أو `parseOpenApiToToolDrafts()` مع `createRestProxyPort()` المحمي ضد `SSRF`)، وطبّق `dryRun -> execute -> undo` و`pii()` وفق المادة 29 من نظام حماية البيانات الشخصية، واربط `createHttpAdapter(runtime, { contextFactory })` بالتحقق الفعلي من الجلسات (`allowUnverifiedClaimsForDev: false`).
2. **إضافة خادم `MCP` منخفض الرموز وآمن للبيانات:** اربط `@j-tech-sa/taac-mcp` (`mode: 'progressive'`) عبر `stdio` أو `createMcpStreamableHttpGateway()` مع حماية `Host`/`Origin` (`403`) وموارد `taac://`، وتحقّق من تسرب `0.0 B` للبيانات الشخصية ومنع تعديلات `auditor` (`403`).
3. **بناء ميزة متكاملة قابلة للتراجع (`REST` + `MCP` + `Auto-UI`):** عرّف العقد في `@j-tech-sa/taac` (دون أي استيراد `node:*`) واستهلكه عبر `@j-tech-sa/taac-http/client` مع `@j-tech-sa/taac-ui/react` أو `@j-tech-sa/taac-ui/solid` والسمة الحيادية الافتراضية `NEUTRAL_THEME` دون أزرار اختصارات لوحة مفاتيح.

---

## البدء السريع

### 1. عرّف أداتك القابلة للتراجع مرة واحدة (`@j-tech-sa/taac`)

<div dir="ltr">

```ts
import {
  z,
  definePort,
  defineTool,
  pii,
  createRegistry,
  createRuntime,
  type ToolContext,
  type DryRunReceipt,
  type InferToolMap,
} from '@j-tech-sa/taac';
import { SqliteWalUndoLedger } from '@j-tech-sa/taac/node';

export interface BillingPorts {
  payouts: {
    getIban(accountId: string): Promise<string | null>;
    setIban(accountId: string, iban: string): Promise<void>;
  };
}

export const billingPorts = definePort<BillingPorts>({
  id: 'billing.ports',
  summary: 'Database/API port for customer payout destinations',
});

export const updatePayoutIbanTool = defineTool({
  id: 'billing.update_payout_iban',
  version: '1.0.0',
  summary: 'Update payout IBAN',
  mutates: true,
  policy: {
    minRole: 'team',
    requireDryRunBeforeExecute: true,
    auditClassification: 'PAYOUT_DESTINATION_CHANGE',
    plane: 'plane-2',
  },
  input: z.object({
    accountId: z.string().min(1),
    iban: pii(z.string().regex(/^SA\d{2}[0-9A-Z]{20}$/i), {
      category: 'saudi_iban',
      redaction: 'tokenize',
    }),
  }),
  output: z.object({
    accountId: z.string(),
    iban: pii(z.string(), { category: 'saudi_iban', redaction: 'tokenize' }),
    updated: z.boolean(),
  }),
  dryRun: async (input, ctx: ToolContext<BillingPorts>): Promise<DryRunReceipt> => {
    const previousIban = await ctx.ports.payouts.getIban(input.accountId);
    return {
      canExecute: previousIban !== null,
      preconditionStateHash: await ctx.computeStateHash({ accountId: input.accountId, previousIban }),
      riskLevel: 'high',
      affectedRecords: 1,
      reversible: true,
      summary: `Update payout IBAN for account ${input.accountId}`,
      diff: { before: { iban: previousIban }, after: { iban: input.iban } },
    };
  },
  execute: async (input, ctx: ToolContext<BillingPorts>) => {
    const previousIban = await ctx.ports.payouts.getIban(input.accountId);
    await ctx.ports.payouts.setIban(input.accountId, input.iban);
    return {
      data: { accountId: input.accountId, iban: input.iban, updated: true },
      undoPayload: { accountId: input.accountId, previousIban },
    };
  },
  undo: async (
    undoPayload: { accountId: string; previousIban: string | null },
    ctx: ToolContext<BillingPorts>
  ) => {
    if (undoPayload.previousIban !== null) {
      await ctx.ports.payouts.setIban(undoPayload.accountId, undoPayload.previousIban);
    }
  },
  goldenTests: [
    {
      name: 'updates-and-rolls-back-iban-in-memory',
      mockPorts: () => {
        const db = new Map([['acct-101', 'SA0380000000608010167519']]);
        return {
          payouts: {
            getIban: async (id: string) => db.get(id) ?? null,
            setIban: async (id: string, iban: string) => { db.set(id, iban); },
          },
          computeStateHash: async (inp: { accountId: string }) =>
            `${inp.accountId}:${db.get(inp.accountId) ?? 'null'}`,
        };
      },
      input: { accountId: 'acct-101', iban: 'SA4420000001234567891234' },
      expectOutput: (out) => out.updated === true,
      verifyUndo: true,
    },
  ],
});

const ibans = new Map<string, string>([['acct-101', 'SA0380000000608010167519']]);
export const registry = await createRegistry({ tools: [updatePayoutIbanTool] });
export type BillingToolMap = InferToolMap<typeof registry>;
export const runtime = createRuntime({
  registry,
  undoLedger: new SqliteWalUndoLedger('./taac-undo.sqlite'),
  ports: {
    payouts: {
      getIban: async (accountId: string) => ibans.get(accountId) ?? null,
      setIban: async (accountId: string, iban: string) => { ibans.set(accountId, iban); },
    },
  },
});
```

</div>

### 2. التشغيل عبر جميع الواجهات الخمس دون تكرار

- **`REST + OpenAPI 3.1` ([`@j-tech-sa/taac-http`](packages/adapter-http/README.md)):** مرّر `runtime` إلى `createHttpAdapter()` مع `contextFactory`، واستخدم `createTaacClient<BillingToolMap>()` من `@j-tech-sa/taac-http/client` في المتصفح.
- **`MCP` ([`@j-tech-sa/taac-mcp`](packages/adapter-mcp/README.md)):** شغّل `createMcpAdapter(runtime, { mode: 'progressive' }).startStdio()` أو بوابة `createMcpStreamableHttpGateway()` بخمس أدوات فائقة الاختصار وموارد `taac://` ومطالبات تأكيد غنية (`elicitation/create`) تشمل أدوات القراءة الحساسة (`requiresStepUp`) وبيانات `blastRadius` المنقّحة.
- **استدعاء الدوال ([`@j-tech-sa/taac`](packages/core/README.md)):** ولّد فهرساً مضغوطاً عبر `toCompactCatalog()` ومرشّح `AR/EN BM25` عبر `toFilteredCompactCatalog()` وحمّل `toStrictOpenAiToolSchema()` عند الطلب فقط.
- **واجهات المستخدم التلقائية ([`@j-tech-sa/taac-ui`](packages/adapter-ui/README.md)):** اعرض نماذج `Input -> Preview Diff -> Receipt & Undo` عبر `@j-tech-sa/taac-ui/react` أو `@j-tech-sa/taac-ui/solid` أو `@j-tech-sa/taac-ui/headless` بسمة `NEUTRAL_THEME` الحيادية ووضع الفئات المتوافق مع سياسة أمن المحتوى الصارمة (`stylingMode: 'classes'` و`toTaacUiStylesheet(theme, { includeVars, layer })` مع خيار `layer` الافتراضي دون تغليف أو داخل `@layer`، وبصفر خصائص `style=` مضمّنة) ودعم `dir="rtl"` الأصلي مع وراثة متغيرات `--jt-*` و`--jd-*` عبر جسر `--jt-* -> --jd-* -> --taac-*` دون أي اعتماد حزم تصميم خارجية.
- **التشغيل السيادي المحلي (`@j-tech-sa/taac-j-agent`):** اربط التطبيق نفسه عبر `ResidentServer` على مقابس `Mode 0660 UDS` ([`@j-tech-sa/taac-j-agent`](packages/adapter-j-agent/README.md)) للتكامل المباشر مع **`J-Agent`** بتكلفة رموز `$0.00` وخروج شبكي `0.0 B`.

---

## الحزم والوثائق

| الحزمة / الدليل | الدور والحدود التشغيلية | الاختبارات | الوثائق |
| :--- | :--- | :---: | :--- |
| **`@j-tech-sa/taac`** | النواة المتماثلة للمتصفح والخادم (`onExecutionEvent` و`parseTraceparent`) + `/node` لـ `SqliteWalUndoLedger` | `310 / 310` (`125` مجموعة) | [`packages/core/README.md`](packages/core/README.md) |
| **`@j-tech-sa/taac-http`** | واجهات `Hono (^4.13.28) REST` + `OpenAPI 3.1.0` + `SSE/NDJSON` + `traceparent` + حماية `SSRF` + عميل المتصفح `/client` | `109 / 109` (`49` مجموعة) | [`packages/adapter-http/README.md`](packages/adapter-http/README.md) |
| **`@j-tech-sa/taac-mcp`** | محوّل `@modelcontextprotocol/sdk (1.32.3)` عبر `stdio` و`Streamable HTTP` مع `traceparent` وحماية `Host`/`Origin` | `98 / 98` (`32` مجموعة) | [`packages/adapter-mcp/README.md`](packages/adapter-mcp/README.md) |
| **`@j-tech-sa/taac-ui`** | نواة حيادية للإطار + وضع `stylingMode: 'classes'` لـ `CSP` الصارم + مداخل `/react` و`/solid` و`/headless` | `86 / 86` (`18` مجموعة) | [`packages/adapter-ui/README.md`](packages/adapter-ui/README.md) |
| **`@j-tech-sa/taac-j-agent`** | جسر `Mode 0660 UDS` الموقّع (`RFC 8785 JCS` + `HMAC-SHA256`) و`traceparent` وتوجيه `128D MRL + BM25` | `229 / 229` (`54` مجموعة) | [`packages/adapter-j-agent/README.md`](packages/adapter-j-agent/README.md) |
| **`examples/zatca-invoice-slice`** | تطبيق مرجعي متكامل (`v0.1.0`) لفوترة `ZATCA Phase-2 Tags 1..9` و**PDPL Article 29** | `119 / 119` (`30` مجموعة) | [`examples/zatca-invoice-slice/README.md`](examples/zatca-invoice-slice/README.md) |

**الأدلة المعمارية والتشغيلية والمعايير:** [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) · [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) · [`docs/TROUBLESHOOTING.md`](docs/TROUBLESHOOTING.md) · [`docs/BENCHMARKS.md`](docs/BENCHMARKS.md) · [`benchmarks/README.md`](benchmarks/README.md) · [`AGENTS.md`](AGENTS.md)

---

## ملخص النتائج المعيارية

تُعرض التفاصيل الكاملة والإفصاحات المنهجية وأوامر إعادة الإنتاج المحلية في [`docs/BENCHMARKS.md`](docs/BENCHMARKS.md):

- **مقارنة `50` أداة معيارية (`World SDK Shootout`):** استهلاك **`607` رموز** مقدّرة مبدئياً (مقابل `6,062–11,575`)، وخفض **`-87.18%`** أمام `MCP` و **`-93.29%`** أمام `OpenAPI` خلال `10` دورات، وكشف **`100%`** للدوال الوهمية عند الإقلاع (`38.52 ms` لتشغيل `51` اختباراً حياً)، واجتياز **`5 / 5`** في سيناريوهات `τ-Bench` (`TAU-01..05`) مقابل **`0 / 5`** للوضع الافتراضي للمكتبات المنافسة.
- **الاختبار الحي على النموذج المحلي `B1: J-Star 12B` (`Mode 0660 UDS`):** تحقيق **`7 / 7 (100%)`** من التمرير الأول عبر 5 واجهات مع تقليص الأسطر **`-68.71%`**، وخفض الرموز **`-75.10%`** مع اجتياز `5 / 5` في `τ-Bench` وتسرب **`0.0 B`** للبيانات الشخصية عبر `20` أمراً طبيعياً غير مرئي، وخفض **`-85.29%`** (دون تخزين مؤقت) و **`-95.67%`** للرموز الجديدة بتسريع **`10.69x`** في مسارات `50` أداة لـ `10` دورات.

---

## منظومة J-Tech

طُوّرت المنظومة وتُدار في الرياض، المملكة العربية السعودية تحت علامة **`J-Tech`** ([starify.thej.sa](https://starify.thej.sa/)) — **`4` أُسس مفتوحة المصدر بترخيص `Apache-2.0`** إلى جانب **ركيزتَين تجاريّتَين سياديّتَين خاصّتَين** (كلفة اشتراك متكررة `$0.00`، خروج شبكي افتراضي `0.0 B`، والالتزام بـ **المادة 29 من نظام حماية البيانات الشخصية السعودي (Saudi PDPL Article 29)**). يعمل **`J-TaaC`** بصورة **مستقلة بنسبة `100%`** دون أي اعتماد تشغيلي على المشاريع الشقيقة أو التجارية، ويمكن لمنظومة **`J-Airlock`** تركيب **`J-TaaC`** (**التنفيذ**) + **`J-Decision`** (**القرار**) + **`J-Sigma`** (**الرصد**) اختيارياً. العلامات المحمية وفق [`TRADEMARKS.md`](TRADEMARKS.md) هي **`J-Tech`** و**`J-TaaC`** و**`J-Decision`** و**`J-Sigma`** و**`J-Airlock`** و**`J-Agent`** و**`J-Star`** و**`J-Cyber`**:

| المشروع | الدور والترخيص | المستودع |
| :--- | :--- | :--- |
| **`J-TaaC`** (`@j-tech-sa/taac*`) | حزمة تطوير تطبيقات سيادية وعقد أدوات قابل للتراجع عبر 5 واجهات (`Apache-2.0`) | [`https://github.com/J-Tech-sa/J-TaaC`](https://github.com/J-Tech-sa/J-TaaC) |
| **`J-Decision`** (`@j-tech-sa/decision*`, `j-decision`) | طبقة تحكم ومعايرة سيادية للقرارات باللغتين العربية والإنجليزية والامتناع عند الانحراف `OOD`؛ تتكامل اختيارياً مع `J-TaaC` عبر `@j-tech-sa/decision-taac` (`Apache-2.0`) | [`https://github.com/J-Tech-sa/J-Decision`](https://github.com/J-Tech-sa/J-Decision) |
| **`J-Sigma`** (`@j-tech-sa/sigma`) | مصرّف قواعد `Sigma` إلى `OCSF` عبر `6` لهجات ومحركات `SQLite`/`DuckDB`/`OpenSearch` المحلية (`Apache-2.0`) | [`https://github.com/J-Tech-sa/J-Sigma`](https://github.com/J-Tech-sa/J-Sigma) |
| **`J-Airlock`** (`@j-tech-sa/airlock*`) | بوابة عمليات الذكاء الاصطناعي ثنائية الأبواب التي تركّب اختيارياً `J-TaaC` + `J-Decision` + `J-Sigma` مع حفظ `.jflight` ما بعد الكمي (`Apache-2.0`) | [`https://github.com/J-Tech-sa/J-Airlock`](https://github.com/J-Tech-sa/J-Airlock) |
| **`J-Agent`** *(تجاري / خاص)* | الكائن الهندسي السيادي الخاص (`الكائن التقني`، مدعوم بـ `J-Star`)، ويتصل اختيارياً بـ `J-TaaC` عبر مقابس `Mode 0660 UDS` | [`J-Tech` (المملكة العربية السعودية) — starify.thej.sa](https://starify.thej.sa/) |
| **`J-Cyber`** *(تجاري / خاص)* | منصة العمليات الأمنية السيادية المستقلة (`Blue/Purple/RoE-Red`) | [`J-Tech` (المملكة العربية السعودية) — starify.thej.sa](https://starify.thej.sa/) |

---

## الأمن والحوكمة والترخيص

- **الأمن والامتثال:** يلتزم `J-TaaC` بالتحقق الإلزامي للهوية عبر `contextFactory`، وحماية البيانات الشخصية وفق **نظام حماية البيانات الشخصية (المادة 29 - Saudi PDPL Article 29)**، والتحكم بالوصول (`NCA ECC-2:2024`)، وضوابط التوريد المتساهل غير الصيني بخروج شبكي افتراضي `0.0 B`. للإبلاغ السري عن الثغرات راجع [`SECURITY.md`](SECURITY.md) أو عبر [GitHub Security Advisories](https://github.com/J-Tech-sa/J-TaaC/security/advisories/new).
- **المجتمع والحوكمة والعلامات والترخيص:** اطرح الأسئلة وشارك التجارب في [مناقشات GitHub (Discussions)](https://github.com/J-Tech-sa/J-TaaC/discussions). تحكمه أدلة [`CONTRIBUTING.md`](CONTRIBUTING.md) و[`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) و[`TRADEMARKS.md`](TRADEMARKS.md) و[`CHANGELOG.md`](CHANGELOG.md). مرخّص بالكامل بموجب **`Apache-2.0`** ([`LICENSE`](LICENSE) · [`NOTICE`](NOTICE)).
- **المصدر والموقع الرسمي:** طُوّر بواسطة [**`J-Tech`**](https://starify.thej.sa/) في الرياض، المملكة العربية السعودية — [`https://starify.thej.sa/`](https://starify.thej.sa/).

</div>
