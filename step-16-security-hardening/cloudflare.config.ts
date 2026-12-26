import { bindings, defineConfig, exports, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "learn-mcp-step-16-v2",
    compatibilityDate: "2026-12-26",
    entrypoint: "src/index.ts",
    observability: {
      enabled: true,
    },
    triggers: [
      triggers.queue({
        deadLetterQueue: "order-imports-step-16-v2-dlq",
        maxBatchSize: 10,
        maxRetries: 3,
        name: "order-imports-step-16-v2",
      }),
      // Closes imports that kept failing, so nobody waits on them forever.
      triggers.queue({
        maxBatchSize: 10,
        maxRetries: 3,
        name: "order-imports-step-16-v2-dlq",
      }),
      triggers.queue({
        maxBatchSize: 20,
        maxRetries: 3,
        name: "sales-events-step-16-v2",
      }),
    ],
    env: {
      // Set with `cf workers secrets update`; .dev.vars supplies it locally.
      BETTER_AUTH_SECRET: bindings.secret(),
      // HMAC key that seals confirmations (src/confirm.ts). At least 32 bytes.
      CONFIRMATION_KEY: bindings.secret(),
      AUTH_DB: bindings.d1({
        name: "learn-mcp-step-16-v2-auth",
        id: "90f358fa-5505-45bc-952f-814c0def408f",
      }),
      HYPERDRIVE: bindings.hyperdrive({
        id: "542269271b5e4e0c81bcd98d78441cc4",
        dev: {
          connectionString: "postgresql://stockroom_app:local@localhost:5432/neondb",
        },
      }),
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
        id: "3053ca9685fe4cf68add6e93d9cb58c1",
        dev: {
          connectionString: "postgresql://stockroom_app:local@localhost:5432/neondb_enterprise",
        },
      }),
      SETTINGS: bindings.kv({
        id: "c01c20ba7dac41558f2fc42178d901b2",
      }),
      ORDER_IMPORTS: bindings.queue({
        name: "order-imports-step-16-v2",
      }),
      SALES_EVENTS: bindings.queue({
        name: "sales-events-step-16-v2",
      }),
      USER_STATE: bindings.durableObject({
        worker: "learn-mcp-step-16-v2",
        exportName: "UserState",
      }),
      SALES_REPORT_WORKFLOW: bindings.workflow({
        name: "generate-sales-report-step-16-v2",
        worker: "learn-mcp-step-16-v2",
        exportName: "SalesReportWorkflow",
      }),
      AI: bindings.ai({}),
    },
    exports: {
      UserState: exports.durableObject({
        storage: "sqlite",
      }),
      SalesReportWorkflow: exports.workflow({
        name: "generate-sales-report-step-16-v2",
      }),
    },
  },
});
