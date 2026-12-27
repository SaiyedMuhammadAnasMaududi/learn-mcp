import { bindings, defineConfig, exports, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "learn-mcp-step-17-v2",
    compatibilityDate: "2026-12-27",
    entrypoint: "src/index.ts",
    observability: {
      // OAuth puts one-time codes in URLs, so URLs are stored without them.
      redactQueryString: true,
      // Our own JSON lines only. Invocation logs copy each request's details, and
      // the trace already shows its status and timing.
      logs: { enabled: true, headSamplingRate: 1, invocationLogs: false },
      traces: { enabled: true, headSamplingRate: 1 },
    },
    triggers: [
      triggers.queue({
        deadLetterQueue: "order-imports-step-17-v2-dlq",
        maxBatchSize: 10,
        maxRetries: 3,
        name: "order-imports-step-17-v2",
      }),
      // Closes imports that kept failing, so nobody waits on them forever.
      triggers.queue({
        maxBatchSize: 10,
        maxRetries: 3,
        name: "order-imports-step-17-v2-dlq",
      }),
      triggers.queue({
        maxBatchSize: 20,
        maxRetries: 3,
        name: "sales-events-step-17-v2",
      }),
    ],
    env: {
      // Set with `cf workers secrets update`; .dev.vars supplies it locally.
      BETTER_AUTH_SECRET: bindings.secret(),
      // HMAC key that seals confirmations (src/confirm.ts). At least 32 bytes.
      CONFIRMATION_KEY: bindings.secret(),
      AUTH_DB: bindings.d1({
        name: "learn-mcp-step-17-v2-auth",
        id: "859b1f2a-ab2b-450e-a6a3-572d67ca27b8",
      }),
      HYPERDRIVE: bindings.hyperdrive({
        id: "cd40ec5656d14f769bfcd73eef2c8a20",
        dev: {
          connectionString: "postgresql://stockroom_app:local@localhost:5432/neondb",
        },
      }),
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
        id: "d99b2c02553845689e48030793426f09",
        dev: {
          connectionString: "postgresql://stockroom_app:local@localhost:5432/neondb_enterprise",
        },
      }),
      SETTINGS: bindings.kv({
        id: "d3e97574ee26487f96ffe2fd0afb28ca",
      }),
      ORDER_IMPORTS: bindings.queue({
        name: "order-imports-step-17-v2",
      }),
      SALES_EVENTS: bindings.queue({
        name: "sales-events-step-17-v2",
      }),
      USER_STATE: bindings.durableObject({
        worker: "learn-mcp-step-17-v2",
        exportName: "UserState",
      }),
      SALES_REPORT_WORKFLOW: bindings.workflow({
        name: "generate-sales-report-step-17-v2",
        worker: "learn-mcp-step-17-v2",
        exportName: "SalesReportWorkflow",
      }),
      AI: bindings.ai({}),
    },
    exports: {
      UserState: exports.durableObject({
        storage: "sqlite",
      }),
      SalesReportWorkflow: exports.workflow({
        name: "generate-sales-report-step-17-v2",
      }),
    },
  },
});
