import { describe, expect, test } from "bun:test";
import { Value } from "@sinclair/typebox/value";
import {
  laneConfigSchema,
  laneNames,
  type LaneWeights,
} from "../src/lib/schema";
import { selectLane } from "../src/lib/routing";

const weights = {
  mailpace: 2,
  "esp-double": 0,
  king: 0,
  maileroo: 0,
  resend: 1,
};

describe("lane routing", () => {
  test("accepts every legacy single-lane value", () => {
    for (const lane of laneNames) {
      expect(Value.Check(laneConfigSchema, lane)).toBe(true);
      expect(selectLane(lane)).toBe(lane);
    }
  });

  test("selects cumulative weight boundaries without statistical assertions", () => {
    expect(selectLane(weights, () => 0)).toBe("mailpace");
    expect(selectLane(weights, () => 0.5)).toBe("mailpace");
    expect(selectLane(weights, () => 2 / 3)).toBe("resend");
    expect(selectLane(weights, () => 0.999)).toBe("resend");
    expect(selectLane(weights, () => 1)).toBe("resend");
  });

  test("never selects a zero-weight lane", () => {
    for (const enabledLane of laneNames) {
      const config = Object.fromEntries(
        laneNames.map((lane) => [lane, lane === enabledLane ? 1 : 0]),
      ) as LaneWeights;
      for (const random of [0, 0.25, 0.5, 0.75, 0.999]) {
        expect(selectLane(config, () => random)).toBe(enabledLane);
      }
    }
  });

  test("restricts weighted selection to the application's lanes", () => {
    const kingOnly = {
      mailpace: 0,
      "esp-double": 0,
      king: 1,
      maileroo: 0,
      resend: 0,
    } as LaneWeights;
    expect(selectLane(kingOnly, () => 0, ["king", "mailpace"])).toBe("king");
    expect(() => selectLane(kingOnly, () => 0, ["mailpace"])).toThrow(
      "no enabled lanes",
    );
  });

  test("rejects disabled and malformed weight maps", () => {
    const invalid = [
      { mailpace: 0, "esp-double": 0, king: 0, maileroo: 0, resend: 0 },
      { mailpace: -1, "esp-double": 0, king: 0, maileroo: 0, resend: 1 },
      { mailpace: 0.5, "esp-double": 0, king: 0, maileroo: 0, resend: 1 },
      { mailpace: 1_000_001, "esp-double": 0, king: 0, maileroo: 0, resend: 0 },
      { mailpace: 1, king: 0, maileroo: 0 },
      { ...weights, other: 1 },
    ];
    for (const value of invalid) {
      expect(Value.Check(laneConfigSchema, value)).toBe(false);
    }
  });

  test("does not fall back to MailPace when every lane is disabled", () => {
    const disabled = {
      mailpace: 0,
      "esp-double": 0,
      king: 0,
      maileroo: 0,
      resend: 0,
    } as LaneWeights;
    expect(() => selectLane(disabled)).toThrow("no enabled lanes");
  });
});
