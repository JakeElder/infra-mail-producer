# infra-mail-producer

Email queue and delivery service (ADR 0015, layers 4, 5, and 7 in
`core/packages/automation/docs/adr/0015-email-architecture.md`). One Bun
process accepts pre-rendered HTML over HTTP, enqueues it in BullMQ, and
sends it through the configured ESP lane. Templates are rendered by
consumers; queue data and suppression live in Valkey on the mail VM.

## Development

Prerequisites: Bun and access to Valkey and the ESP credentials.

```bash
bun install
bun run dev
bun test
bun run typecheck
bun run format
bun run check-env
```

`check-env --strict` exits nonzero on invalid env; setting `CI` enables the
same gate when the command is invoked. The boot log carries the same masked
report. DSN passwords are replaced with `****`; tokens and SMTP credentials
show only `[set, N chars]`.

Required env:

- `VALKEY_URL` (the value keeps the `redis://` scheme; the producer stays on
  ioredis so the OTel instrumentation keeps working)
- `BEARER_AUTH_TOKEN`
- `MAILPACE_USERNAME`
- `MAILPACE_PASSWORD`
- `KING_SMTP_USERNAME`
- `KING_SMTP_PASSWORD`
- `MAILEROO_SMTP_USERNAME`
- `MAILEROO_SMTP_PASSWORD`
- `OTEL_EXPORTER_OTLP_ENDPOINT`

HTTP delivery requires both runtime-selectable provider credentials:

- `MAILPACE_API_TOKEN` when `DELIVERY_METHOD=http`
- `MAILEROO_API_KEY` when `DELIVERY_METHOD=http`

Defaults:

| Key                         | Default                                |
| --------------------------- | -------------------------------------- |
| `PORT`                      | `8080`                                 |
| `WORKER_CONCURRENCY`        | `5`                                    |
| `LOG_LEVEL`                 | `info`                                 |
| `DELIVERY_METHOD`           | `smtp`                                 |
| `MAILPACE_API_URL`          | `https://app.mailpace.com/api/v1/send` |
| `RUNTIME_CONFIG_BACKEND`    | `file`                                 |
| `RUNTIME_CONFIG_FILE`       | `./tmp/runtime-config.json`            |
| `RUNTIME_CONFIG_VALKEY_DSN` | empty                                  |
| `RUNTIME_CONFIG_NAMESPACE`  | `infra-mail-producer`                  |
| `OTEL_ENABLED`              | `false`                                |
| `OTEL_SERVICE_NAME`         | `infra-mail-producer`                  |
| `OTEL_BAGGAGE_EGRESS_HOSTS` | empty                                  |
| `OTEL_RESOURCE_ATTRIBUTES`  | empty                                  |

`src/lib/env.ts` owns validators and maskers; `src/lib/config.ts` validates
before Valkey, SMTP, or HTTP resources open. Invalid env prints the masked
report and exits nonzero.

## HTTP and queue contract

- `POST /send` requires bearer `BEARER_AUTH_TOKEN` and a TypeBox body of exactly
  `{to, subject, html}` plus an optional bounded `tag`. The producer stamps
  the current runtime `mail-lane` into the job; clients cannot select a provider.
- Success returns `200` with `{queued: true, jobId}`. It never sends inline.
- A suppressed recipient returns 422; queue/Valkey failure returns a generic 503. Validation failures are 400 and bad auth is 401.
- `GET /healthz` is trivial liveness. `GET /readyz` checks Valkey with a
  timeout. `POST /webhooks/:esp` remains a stub for verified bounce and
  complaint ingress.
- BullMQ applies three attempts with exponential backoff and bounded job
  retention. Suppression is checked at intake and again before sending.
- At-least-once delivery can duplicate mail after an ambiguous provider
  failure. MailPace HTTP retries use the job ID as its idempotency key;
  correlation alone is not idempotency.

The queue is also the trace boundary. Intake stamps a W3C carrier into the
job; the worker extracts it and continues the same trace. Keep
`requireParentSpan` enabled so BullMQ polling does not create unrelated
queue-store traces.

The runtime client hydrates before intake starts and subscribes for changes.
The built-in fallback is `mailpace` when the runtime key is absent. Runtime
values accept all lanes with SMTP and only MailPace/Maileroo with HTTP. Valkey uses
`runtime-config:infra-mail-producer:mail-lane`, with JSON string values and the
namespace's `changes` channel for invalidation. Selection occurs at enqueue;
a runtime switch does not retag jobs already in the queue.

Each lane retains a pooled SMTP transport with up to 5 connections and 100
messages per connection. MailPace and Maileroo can instead use their HTTP APIs
with `DELIVERY_METHOD=http`; King is SMTP-only. `MAILPACE_API_URL` is the full
MailPace send endpoint and defaults to the real provider URL. Set it to the
esp-double endpoint only in the staging double profile, keeping the `mailpace`
lane and request contract unchanged. Cluster workloads reach the double through
the VM bridge IP rather than Tailscale MagicDNS. Startup emits
`smtp.pool.configured` per lane, and each attempt uses `smtp.send` or
`http.send` according to the selected method.

## Logging and PII

Stdout is human-readable pino-pretty. The structured record ships via OTLP
with source severity and active trace context. pino loads through a lazy
`createRequire` seam so the preloaded instrumentation patches it before
first use. ioredis uses the same require seam.

Named occurrences go through `Logger.event(name, payload)` against
`src/lib/events.ts`. Names are low-cardinality dot-separated snake_case;
each registry entry owns severity, message, and exact payload type.
Operational startup/shutdown lines use the ordinary level methods.

Correlation uses `jobId`, `lane`, `attempt`, and `messageId`:

```text
HTTP acceptance -> jobId -> worker attempt -> messageId -> ESP webhook
```

Recipient addresses, recipient hashes, raw tags, subjects, HTML, job data,
SMTP envelopes, authorization headers, DSNs, and raw provider errors never
enter logs or traces. Recipient lookup stays in access-controlled Valkey or
the consumer's database. Failure payloads retain only coded errors, error
classes, numeric provider codes, and explicitly allowlisted job facts.

## Failure handling

`src/lib/errors.ts` maps each `ErrorCode` to its event, optional HTTP
response, and exact safe context. `AppError` is one coded error type, not a
subclass hierarchy. Queue, suppression, and lane adapters translate technical
failures without logging them.

HTTP and worker boundaries differ deliberately:

- Intake records a sanitized exception, sets span `ERROR`, emits one event,
  and returns the registered safe response.
- The worker records sanitized exceptions on both `send.process` and the
  selected `smtp.send` or `http.send` span, emits one event per failed attempt
  with retry facts, then rethrows so BullMQ retries normally.
- `worker.on("failed")` does not log the same failure again. Background
  worker and Valkey `error` events have separate recovery events.

Suppression during processing is a successful ack, not a failed job.

## Tracing and runtime lifecycle

`src/instrument.ts` preloads the SDK before application modules initialize
pino or ioredis. With `OTEL_ENABLED=true`, logs and traces ship over
OTLP/HTTP. Resources include `service.name`,
`deployment.environment.name` from `NODE_ENV`, and `oo.stream=apps`.
Detectors run host, process, then env, so `OTEL_RESOURCE_ATTRIBUTES`
overrides detected values such as `host.name`.

Inbound W3C baggage from `/send` (and from each job's `_trace` carrier at
the worker) is reduced to the validated e2e entries `e2e.suite` (a lowercase
slug) and `e2e.run_id` (a UUID); arbitrary inbound baggage never enters
telemetry or the queue carrier. Filtered baggage processors copy those two
entries onto every span and log record as attributes. Baggage egress
follows `lib/baggage-egress.ts`: loopback and private networks (the
mail-test ESP double) and `OTEL_BAGGAGE_EGRESS_HOSTS` keep the baggage
header; public ESP endpoints keep `traceparent` only.

Shutdown handles `SIGTERM` and `SIGINT` once, in dependency order:

1. Stop HTTP intake.
2. Close the queue against new work.
3. Drain the worker.
4. Close lane transports.
5. Close Valkey.
6. Flush OTel last.

A bounded timeout prevents a stalled dependency from holding termination
indefinitely. Uncaught exceptions and unhandled rejections emit one fatal
event, flush telemetry, and exit nonzero.

## Tests

Tests are env-independent and require no Valkey or SMTP service. Queue,
store, transport, and logger dependencies are injected as narrow structural
interfaces. `tests/tracing.ts` is the only global otel provider registration
site for the Bun test process. Real logger and process-fatal behavior runs
in isolated child processes.

Tests cover intake and worker outcomes, trace carriers and span status,
retry propagation, masked env output, and recipient/content exclusion from
telemetry. CI runs frozen install, tests, and typecheck before building the
image.

## Deployment

CI on `develop` builds and pushes an `<8-char-sha>` image, then commits the
chart tag back to `develop`; Argo CD syncs the stage environment. The image
exists before git can reference it, and deployment commits use `[skip ci]`.
The runtime image runs from source with the preload because a compiled binary
would bypass instrumentation.

Only secret-bearing values live in `mail-queue-env` and `mail-producer-env`.
Plain config, including `DELIVERY_METHOD`, the runtime backend and namespace,
and the OTLP endpoint, lives in chart values. Each secret key is
injected by its own `secretKeyRef`; HTTP API credentials are optional in the
chart so SMTP-only deployments need not create them. The stage chart selects
the Valkey runtime backend and injects its DSN from `mail-producer-env`.

The Bull Board dashboard is co-located on the mail VM at
`10.10.0.150:3000`, read-only, basic auth, VPN-only.

## Comments

TSDoc documents exported contracts and present-tense invariants: queue
retry semantics, trace propagation, PII exclusions, and shutdown ordering.
Registries own detailed event and error payloads; the README describes the
conventions rather than duplicating every field.
