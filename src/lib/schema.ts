import { Type, type Static } from "@sinclair/typebox";

export const laneSchema = Type.Union([
  Type.Literal("mailpace"),
  Type.Literal("king"),
  Type.Literal("maileroo"),
]);
export type LaneName = Static<typeof laneSchema>;
export const laneNames = laneSchema.anyOf.map((l) => l.const);

// The /send body IS the queue job payload - one schema serves intake
// validation and the worker's job typing. html rides in jobs on a
// noeviction Valkey, so intake bounds its size. Unknown fields are
// rejected: anything accepted here lands in the queue verbatim.
export const sendBodySchema = Type.Object(
  {
    lane: laneSchema,
    to: Type.String(),
    subject: Type.String(),
    html: Type.String({ maxLength: 262_144 }),
    // Webhook correlation tag, forwarded to the ESP (MailPace reads it
    // from X-MailPace-Tags and echoes it on delivery events). Bounded
    // because it lands in the queue verbatim.
    tag: Type.Optional(Type.String({ maxLength: 128 })),
  },
  { additionalProperties: false },
);

export type SendBody = Static<typeof sendBodySchema>;

// The queued job payload: the client body plus a server-stamped trace
// carrier. _trace is written at enqueue time, never accepted from clients
// (sendBodySchema rejects unknown fields).
export type JobData = SendBody & { _trace?: Record<string, string> };
