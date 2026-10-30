import { describe, expect, test } from "bun:test";
import { errorClass, httpError, smtpError } from "../src/lib/errors";

describe("failure sanitization", () => {
  test("provider-controlled names and codes cannot carry recipient text", () => {
    const err = Object.assign(new Error("hidden"), {
      name: "smoke@example.invalid",
      code: "smoke@example.invalid",
      responseCode: 550,
    });
    const failure = smtpError(err);
    expect(failure.context).toEqual({
      cause: "Error",
      responseCode: 550,
    });
    expect(errorClass(err)).toBe("Error");
    expect(JSON.stringify(failure)).not.toContain("smoke@example.invalid");
  });

  test("smtpError is total over unknown input", () => {
    for (const value of [null, undefined, 42, "down"]) {
      const failure = smtpError(value);
      expect(failure.code).toBe("SMTP_SEND_FAILED");
      expect(failure.context.cause).toBe("NonError");
    }
  });

  test("httpError is total over unknown input", () => {
    for (const value of [null, undefined, 42, "down"]) {
      const failure = httpError(value);
      expect(failure.code).toBe("HTTP_SEND_FAILED");
      expect(failure.context.cause).toBe("NonError");
    }
  });

  test("only bounded provider codes and numeric response codes survive", () => {
    expect(
      smtpError(
        Object.assign(new Error("down"), {
          code: "EENVELOPE",
          responseCode: 550.5,
        }),
      ).context,
    ).toEqual({ cause: "Error", smtpCode: "EENVELOPE" });
  });
});
