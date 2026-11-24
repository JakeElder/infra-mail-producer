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
report. DSN passwords are replaced with `****`; tokens and provider credentials
show only `[set, N chars]`.

Required env:

- `VALKEY_URL` (the value keeps the `redis://` scheme; the producer stays on
  ioredis so the OTel instrumentation keeps working)
- `BEARER_AUTH_TOKEN`
- `OTEL_EXPORTER_OTLP_ENDPOINT`

HTTP delivery requires every real-provider lane credential:

- `MAILPACE_API_TOKEN`
- `KING_SMTP_API_KEY`
- `MAILEROO_API_KEY`
- `RESEND_API_KEY`

Application profiles in `src/lib/applications.ts` map the correlation tag's
origin to a sender identity and provider credentials. The 2pm profile accepts
`X_2PM_WEB_MAILPACE_API_TOKEN`, `X_2PM_WEB_KING_SMTP_API_KEY`,
`X_2PM_WEB_MAILEROO_API_KEY`, and `X_2PM_WEB_RESEND_API_KEY` as scoped overrides
for the shared variables above. Untagged, malformed, and unknown-origin mail
retains the 2pm sender and shared-credential fallback for compatibility.
The chaisot profile uses `CHAISOT_WEB_MAILPACE_API_TOKEN`,
`CHAISOT_WEB_MAILEROO_API_KEY`, and `CHAISOT_WEB_RESEND_API_KEY`. Its enabled
lanes are MailPace, ESP double, Maileroo, and Resend; KingSMTP is excluded
before weighted selection, independently of the 2pm lane configuration.

The additional `esp-double` lane uses `ESP_DOUBLE_API_URL` and
`ESP_DOUBLE_API_TOKEN`, both empty by default. Selecting that lane without
both values fails the send; it never falls back to MailPace configuration.

Defaults:

| Key                             | Default                                |
| ------------------------------- | -------------------------------------- |
| `PORT`                          | `8080`                                 |
| `WORKER_CONCURRENCY`            | `5`                                    |
| `LOG_LEVEL`                     | `info`                                 |
| `MAILPACE_API_URL`              | `https://app.mailpace.com/api/v1/send` |
| `ESP_DOUBLE_API_URL`            | empty                                  |
| `ESP_DOUBLE_API_TOKEN`          | empty                                  |
| `RUNTIME_CONFIG_BACKEND`        | `file`                                 |
| `RUNTIME_CONFIG_FILE`           | `./tmp/runtime-config.json`            |
| `RUNTIME_CONFIG_VALKEY_DSN`     | empty                                  |
| `RUNTIME_CONFIG_NAMESPACE`      | `infra-mail-producer`                  |
| `OTEL_ENABLED`                  | `false`                                |
| `OTEL_SERVICE_NAME`             | `infra-mail-producer`                  |
| `OTEL_BAGGAGE_EGRESS_HOSTS`     | empty                                  |
| `OTEL_RESOURCE_ATTRIBUTES`      | empty                                  |
| `TELEMETRY_TRACE_DOMAIN_PREFIX` | `2pm-trace`                            |

`src/lib/env.ts` owns validators and maskers; `src/lib/config.ts` validates
before Valkey or HTTP resources open. Invalid env prints the masked
report and exits nonzero.

## HTTP and queue contract

- `POST /send` requires bearer `BEARER_AUTH_TOKEN` and a TypeBox body of exactly
  `{to, subject, html}` plus an optional bounded `tag`. The producer selects
  a lane from the current runtime `mail-lane` value and stamps it into the job;
  clients cannot select a provider.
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
queue-store traces. Enqueue roots carry `telemetry.class=mail` and a stable
bucket derived from the normalized correlation ID; worker roots add those
attributes only when propagated context is absent or invalid. Missing or
malformed tags use the current trace ID. `TELEMETRY_TRACE_DOMAIN_PREFIX`
changes the hash domain only when deliberately reassigning cohorts and must
match the delivery relay for callback cohort agreement. The mail-path charts
set `2pm-web-trace`. Applications still create and export every span; the
collector owns trace retention.

The runtime client hydrates before intake starts and subscribes for changes.
The built-in fallback is `"mailpace"` when the runtime key is absent. Valkey
uses `runtime-config:infra-mail-producer:mail-lane` and the namespace's
`changes` channel for invalidation. The value accepts a legacy lane string or
a complete weight map:

```json
{
  "mailpace": 0,
  "esp-double": 0,
  "resend": 80,
  "maileroo": 20,
  "king": 0
}
```

Weights are relative non-negative integers; they need not total 100. Every
lane must be present, positive weights enable lanes, zero disables them, and
at least one weight must be positive. Invalid updates retain the last known
good value.

Each intake makes an independent weighted random selection. Selection occurs
at enqueue, so runtime changes do not retag queued jobs and BullMQ retries keep
their original lane. Disabling a lane does not drain or reroute existing jobs,
and provider failures do not fail over to another lane.

Every lane sends through its HTTP API. The ESP double uses its own URL and
`X-ESP-Double-Token`; real MailPace remains available through the independent
`mailpace` lane and its signed webhook. King uses
`https://kingmailer.org/api/v1/send/message` with `X-Server-API-Key` and its
native tag. Resend carries the correlation tag as base64url to satisfy its tag
alphabet and uses the job ID as its idempotency key. `MAILPACE_API_URL` is the
full
MailPace send endpoint and defaults to the real provider URL. Set it to the
esp-double endpoint only in the staging double profile, keeping the `mailpace`
lane and request contract unchanged. Set its weight to zero when routing real
mail while the double endpoint is configured. Cluster workloads reach the double through
the VM bridge IP rather than Tailscale MagicDNS. Startup emits
Each attempt uses an `http.send` span.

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
Provider envelopes, authorization headers, DSNs, and raw provider errors never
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
  `http.send` span, emits one event per failed attempt
  with retry facts, then rethrows so BullMQ retries normally.
- `worker.on("failed")` does not log the same failure again. Background
  worker and Valkey `error` events have separate recovery events.

Suppression during processing is a successful ack, not a failed job.

## Tracing and runtime lifecycle

`src/instrument.ts` preloads the SDK before application modules initialize
pino or ioredis. With `OTEL_ENABLED=true`, logs, metrics, and traces ship
over OTLP/HTTP. Resources include `service.name`,
`deployment.environment.name` from `NODE_ENV`, and `oo.stream=apps`.
Detectors run host, process, then env, so `OTEL_RESOURCE_ATTRIBUTES`
overrides detected values such as `host.name`.

Mail metrics are `mail.enqueue.accepted`, `mail.send.attempts`,
`mail.send.suppressed`, `mail.send.duration.ms`, `mail.queue.delay.ms`, and
`mail.queue.depth`. Send labels are bounded to lane, result, stage, and
allowlisted app/message-kind dimensions parsed from the correlation tag.
Correlation IDs and recipients never become metric labels. Queue depth is an
aggregate gauge by queue state. Counters and histograms use cumulative
temporality for PromQL rates and quantiles.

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
4. Close runtime config and Valkey.
5. Flush OTel last.

A bounded timeout prevents a stalled dependency from holding termination
indefinitely. Uncaught exceptions and unhandled rejections emit one fatal
event, flush telemetry, and exit nonzero.

## Tests

Tests are env-independent and require no Valkey or ESP service. Queue,
store, transport, and logger dependencies are injected as narrow structural
interfaces. `tests/tracing.ts` is the only global otel provider registration
site for the Bun test process. Real logger and process-fatal behavior runs
in isolated child processes.

Tests cover intake and worker outcomes, trace carriers and span status,
retry propagation, weighted lane boundaries and validation, masked env output,
and recipient/content exclusion from telemetry. CI runs frozen install,
isolated tests, and typecheck before building the image.

## Deployment

CI on `develop` builds and pushes an `<8-char-sha>` image, then commits the
chart tag back to `develop`; Argo CD syncs the stage environment. The image
exists before git can reference it, and deployment commits use `[skip ci]`.
The runtime image runs from source with the preload because a compiled binary
would bypass instrumentation. Deploy the weighted-capable producer before
applying an object-valued routing seed; older producers accept only lane
strings. Legacy strings remain valid, so the producer rollout itself does not
require a runtime change.

Only secret-bearing values live in `mail-queue-env` and `mail-producer-env`.
Plain config, including the runtime backend and namespace and the OTLP
endpoint, lives in chart values. Each secret key is injected by its own
`secretKeyRef`. The stage chart selects the Valkey runtime backend and injects
its DSN from `mail-producer-env`.

The Bull Board dashboard is co-located on the mail VM at
`10.10.0.150:3000`, read-only, basic auth, VPN-only.

## Comments

TSDoc documents exported contracts and present-tense invariants: queue
retry semantics, trace propagation, PII exclusions, and shutdown ordering.
Registries own detailed event and error payloads; the README describes the
conventions rather than duplicating every field.
