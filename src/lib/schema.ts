import { Type, type Static } from "@sinclair/typebox";

export const laneSchema = Type.Union([
  Type.Literal("mailpace"),
  Type.Literal("king"),
  Type.Literal("maileroo"),
]);
export const httpLaneSchema = Type.Union([
  Type.Literal("mailpace"),
  Type.Literal("maileroo"),
]);
export type LaneName = Static<typeof laneSchema>;
export const laneNames = laneSchema.anyOf.map((l) => l.const);

// html rides in jobs on a noeviction Valkey, so intake bounds its size.
// Unknown fields are rejected. The producer stamps the configured lane and
// trace carrier after validation.
export const sendBodySchema = Type.Object(
  {
    to: Type.String(),
    subject: Type.String(),
    html: Type.String({ maxLength: 262_144 }),
    // Webhook correlation tag, forwarded through provider-native tagging
    // and echoed on delivery events. Bounded because it lands in the queue
    // verbatim.
    tag: Type.Optional(Type.String({ maxLength: 128 })),
  },
  { additionalProperties: false },
);

export type SendBody = Static<typeof sendBodySchema>;

// The queued job payload adds producer-owned routing and tracing fields.
export type JobData = SendBody & {
  lane: LaneName;
  _trace?: Record<string, string>;
};
