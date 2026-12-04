# Observability Guide (`OBSERVABILITY.md`)

- **Structured logs & traces:** Every `/mcp` request emits an OpenTelemetry-style JSON log (`otel: true`, `traceId`, `spanId`, `durationMs`, `status`) with secrets redacted via `src/telemetry.ts`.
- **Cloudflare Dashboard:** Workers & Pages → `learn-mcp-step-17` → **Logs** (real-time tail via `npx wrangler tail`).
- **Queues:** Check `order-imports-dlq` for failed CSV import batches.
- **Workflows:** Inspect `generate-sales-report` instances in Workers → Workflows.
- **Neon:** Check Monitoring / Query History on the `step-17` branch for slow queries or RLS policy denials.
