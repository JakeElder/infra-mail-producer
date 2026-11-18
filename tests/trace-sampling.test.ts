import { describe, expect, test } from "bun:test";
import { traceSampleBucket } from "../src/lib/trace-sampling";

const SESSION_ID = "018f2f6c-8f8d-7b4e-9f4a-3e7a1f4d2c10";

describe("traceSampleBucket", () => {
  test("matches the cross-language 2pm-web domain fixtures", () => {
    const fixtures = [
      ["", 5665],
      [SESSION_ID, 4876],
      ["6f1c77a4-32a2-4f0b-bf51-4b8a2e5f9d00", 4724],
      ["correlation-tag", 9614],
      ["4bf92f3577b34da6a225529e5d0ee3b0", 2533],
    ] as const;

    for (const [stableID, expected] of fixtures) {
      expect(traceSampleBucket(stableID, "2pm-web-trace")).toBe(expected);
    }
  });

  test("matches the custom-domain fixtures", () => {
    expect(traceSampleBucket("", "teller-trace")).toBe(4443);
    expect(traceSampleBucket(SESSION_ID, "teller-trace")).toBe(7654);
  });

  test("is deterministic and bounded", () => {
    for (let index = 0; index < 1_000; index += 1) {
      const stableID = `correlation-${index}`;
      const bucket = traceSampleBucket(stableID);
      expect(bucket).toBe(traceSampleBucket(stableID));
      expect(Number.isInteger(bucket)).toBe(true);
      expect(bucket).toBeGreaterThanOrEqual(0);
      expect(bucket).toBeLessThanOrEqual(9_999);
    }
  });
});
