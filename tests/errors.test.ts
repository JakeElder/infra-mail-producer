import { describe, expect, test } from "bun:test";
import { errorClass, httpError } from "../src/lib/errors";

describe("failure sanitization", () => {
  test("provider-controlled names cannot carry recipient text", () => {
    const err = Object.assign(new Error("hidden"), {
      name: "smoke@example.invalid",
    });
    const failure = httpError(err);
    expect(failure.context).toEqual({ cause: "Error" });
    expect(errorClass(err)).toBe("Error");
    expect(JSON.stringify(failure)).not.toContain("smoke@example.invalid");
  });

  test("httpError is total over unknown input", () => {
    for (const value of [null, undefined, 42, "down"]) {
      const failure = httpError(value);
      expect(failure.code).toBe("HTTP_SEND_FAILED");
      expect(failure.context.cause).toBe("NonError");
    }
  });
});
