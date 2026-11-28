import { describe, expect, mock, test } from "bun:test";

const settings = {
  MAILPACE_API_TOKEN: "shared-mailpace",
  KING_SMTP_API_KEY: "shared-king",
  MAILEROO_API_KEY: "shared-maileroo",
  RESEND_API_KEY: "shared-resend",
  X_2PM_WEB_MAILPACE_API_TOKEN: "2pm-mailpace",
  X_2PM_WEB_KING_SMTP_API_KEY: "2pm-king",
  X_2PM_WEB_MAILEROO_API_KEY: "2pm-maileroo",
  X_2PM_WEB_RESEND_API_KEY: "2pm-resend",
  CHAISOT_WEB_MAILPACE_API_TOKEN: "chaisot-mailpace",
  CHAISOT_WEB_KING_SMTP_API_KEY: "chaisot-king",
  CHAISOT_WEB_MAILEROO_API_KEY: "chaisot-maileroo",
  CHAISOT_WEB_RESEND_API_KEY: "chaisot-resend",
};
mock.module("../src/lib/config", () => ({ config: settings }));

const { applicationCredential, applicationForTag, applicationFrom } =
  await import("../src/lib/applications");

describe("application profiles", () => {
  test("2pm owns its sender and scoped credentials", () => {
    const application = applicationForTag("2pm-web:verification:abc");
    expect(application.id).toBe("2pm-web");
    expect(applicationFrom(application)).toBe("2pm <auto@2pm.io>");
    expect(application.replyTo).toBe("jake+auto@2pm.io");
    for (const [lane, credential] of [
      ["mailpace", "2pm-mailpace"],
      ["king", "2pm-king"],
      ["maileroo", "2pm-maileroo"],
      ["resend", "2pm-resend"],
    ] as const) {
      expect(applicationCredential(application, lane)).toBe(credential);
    }
  });

  test("chaisot owns its sender, scoped credentials, and all lanes", () => {
    const application = applicationForTag("chaisot-web:verification:abc");
    expect(application.id).toBe("chaisot-web");
    expect(applicationFrom(application)).toBe("Chaisot <auto@chaisot.com>");
    expect(application.replyTo).toBe("jake+auto@chaisot.com");
    expect(application.lanes).toEqual([
      "mailpace",
      "esp-double",
      "king",
      "maileroo",
      "resend",
    ]);
    for (const [lane, credential] of [
      ["mailpace", "chaisot-mailpace"],
      ["king", "chaisot-king"],
      ["maileroo", "chaisot-maileroo"],
      ["resend", "chaisot-resend"],
    ] as const) {
      expect(applicationCredential(application, lane)).toBe(credential);
    }
    settings.CHAISOT_WEB_KING_SMTP_API_KEY = "";
    expect(applicationCredential(application, "king")).toBe("shared-king");
    settings.CHAISOT_WEB_KING_SMTP_API_KEY = "chaisot-king";
  });

  test("legacy and unknown messages retain 2pm compatibility", () => {
    for (const tag of [undefined, "invalid", "other:verification:abc"]) {
      const application = applicationForTag(tag);
      expect(application.id).toBe("2pm-web");
      expect(applicationFrom(application)).toBe("2pm <auto@2pm.io>");
    }
  });

  test("shared credentials remain fallbacks", () => {
    settings.X_2PM_WEB_MAILPACE_API_TOKEN = "";
    const application = applicationForTag("2pm-web:verification:abc");
    expect(applicationCredential(application, "mailpace")).toBe(
      "shared-mailpace",
    );
    settings.X_2PM_WEB_MAILPACE_API_TOKEN = "2pm-mailpace";
  });
});
