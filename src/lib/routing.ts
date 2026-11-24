import {
  laneNames,
  type LaneConfig,
  type LaneName,
  type LaneWeights,
} from "./schema";

const weightsFor = (config: LaneConfig): LaneWeights =>
  typeof config === "string"
    ? {
        mailpace: config === "mailpace" ? 1 : 0,
        "esp-double": config === "esp-double" ? 1 : 0,
        king: config === "king" ? 1 : 0,
        maileroo: config === "maileroo" ? 1 : 0,
        resend: config === "resend" ? 1 : 0,
      }
    : config;

/** Select a new job's lane; zero-weight lanes are never eligible. */
export const selectLane = (
  config: LaneConfig,
  random: () => number = Math.random,
  enabledLanes: readonly LaneName[] = laneNames,
): LaneName => {
  const weights = weightsFor(config);
  const total = enabledLanes.reduce((sum, lane) => sum + weights[lane], 0);
  if (total <= 0) throw new Error("mail lane routing has no enabled lanes");

  let target = random() * total;
  let lastEnabled: LaneName | undefined;
  for (const lane of enabledLanes) {
    const weight = weights[lane];
    if (weight === 0) continue;
    lastEnabled = lane;
    if (target < weight) return lane;
    target -= weight;
  }

  if (lastEnabled === undefined) {
    throw new Error("mail lane routing has no enabled lanes");
  }
  return lastEnabled;
};
