# infra-mail-producer

Email send service (ADR 0015, layers 4, 5, and 7 in
core/packages/automation/docs/adr/0015-email-architecture.md). One bun
process: `POST /send` enqueues pre-rendered html to BullMQ, a worker sends
via the configured ESP lane. Templates live in @infra/email-templates,
rendered by consumers. Stateless - queue and suppression live in redis on
the mail VM.

```
bun install
bun run dev        # needs REDIS_URL, MAILER_TOKEN, MAILPACE_USERNAME/PASSWORD,
                   # KING_SMTP_USERNAME/PASSWORD, OTEL_EXPORTER_OTLP_ENDPOINT
bun test
```

- `POST /send` (bearer MAILER_TOKEN): `{ lane, to, subject, html }`
  -> 200 means queued, never sent inline; unknown fields are 400
- `GET /healthz` trivial liveness; `GET /readyz` proves redis
- `POST /webhooks/:esp` stub until layer 11 (bounce/complaint -> suppression)
- queue dashboard: bull-board co-located on the mail VM (10.10.0.150:3000),
  read-only, basic auth, VPN-only

Deploy: CI builds + pushes the image and bumps the chart tag; argo pulls
(deploy model: ADR 0011).
