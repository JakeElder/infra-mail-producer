import { describe, expect, test } from "bun:test";
import { correlationDimensions, mailLabels } from "../src/lib/correlation";

describe("mail correlation dimensions", () => {
  test("allowlists app and message kind without retaining the ID", () => {
    const result = mailLabels(
      "resend",
      "2pm-web:verification:019b8f10-6a7b-7c8d-9e0f-123456789abc",
    );
    expect(result).toEqual({
      lane: "resend",
      app: "2pm-web",
      messageKind: "verification",
    });
    expect(JSON.stringify(result)).not.toContain(
      "019b8f10-6a7b-7c8d-9e0f-123456789abc",
    );
  });

  test("bounds unknown and malformed tags to unknown", () => {
    const cases = [
      [undefined, { app: "unknown", messageKind: "unknown" }],
      ["invalid", { app: "unknown", messageKind: "unknown" }],
      [
        "other-app:verification:id",
        { app: "unknown", messageKind: "verification" },
      ],
      ["2pm-web:other-kind:id", { app: "2pm-web", messageKind: "unknown" }],
      ["2pm-web:verification:", { app: "unknown", messageKind: "unknown" }],
    ] as const;
    for (const [tag, expected] of cases) {
      expect(correlationDimensions(tag)).toEqual(expected);
    }
  });
});
