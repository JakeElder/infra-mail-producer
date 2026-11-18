import { Type, type Static } from "@sinclair/typebox";

export const laneSchema = Type.Union([
  Type.Literal("mailpace"),
  Type.Literal("esp-double"),
  Type.Literal("king"),
  Type.Literal("maileroo"),
  Type.Literal("resend"),
]);
export type LaneName = Static<typeof laneSchema>;
export const laneNames = laneSchema.anyOf.map((l) => l.const);

const weight = (minimum = 0) => Type.Integer({ minimum, maximum: 1_000_000 });
const weightsWith = (enabledLane: LaneName) =>
  Type.Object(
    {
      mailpace: weight(enabledLane === "mailpace" ? 1 : 0),
      "esp-double": weight(enabledLane === "esp-double" ? 1 : 0),
      king: weight(enabledLane === "king" ? 1 : 0),
      maileroo: weight(enabledLane === "maileroo" ? 1 : 0),
      resend: weight(enabledLane === "resend" ? 1 : 0),
    },
    { additionalProperties: false },
  );
const laneWeightsSchema = Type.Union([
  weightsWith("mailpace"),
  weightsWith("esp-double"),
  weightsWith("king"),
  weightsWith("maileroo"),
  weightsWith("resend"),
]);
export const laneConfigSchema = Type.Union([laneSchema, laneWeightsSchema]);
export type LaneWeights = Static<typeof laneWeightsSchema>;
export type LaneConfig = Static<typeof laneConfigSchema>;

// html rides in jobs on a noeviction Valkey, so intake bounds its size.
// Unknown fields are rejected. The producer stamps the selected lane and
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
