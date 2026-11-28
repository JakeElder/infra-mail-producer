import { config } from "./config";
import { correlationOrigin } from "./correlation";
import { laneNames, type LaneName } from "./schema";

export const DEFAULT_APPLICATION = "2pm-web";

type HttpCredential = "mailpace" | "king" | "maileroo" | "resend";
type CredentialKey = keyof typeof config;

export type ApplicationProfile = {
  id: string;
  fromName: string;
  fromAddress: string;
  replyTo: string;
  lanes: readonly LaneName[];
  credentials: Record<HttpCredential, readonly CredentialKey[]>;
};

const applications: Record<string, ApplicationProfile> = {
  "2pm-web": {
    id: "2pm-web",
    fromName: "2pm",
    fromAddress: "auto@2pm.io",
    replyTo: "jake+auto@2pm.io",
    lanes: laneNames,
    credentials: {
      mailpace: ["X_2PM_WEB_MAILPACE_API_TOKEN", "MAILPACE_API_TOKEN"],
      king: ["X_2PM_WEB_KING_SMTP_API_KEY", "KING_SMTP_API_KEY"],
      maileroo: ["X_2PM_WEB_MAILEROO_API_KEY", "MAILEROO_API_KEY"],
      resend: ["X_2PM_WEB_RESEND_API_KEY", "RESEND_API_KEY"],
    },
  },
  "chaisot-web": {
    id: "chaisot-web",
    fromName: "Chaisot",
    fromAddress: "auto@chaisot.com",
    replyTo: "jake+auto@chaisot.com",
    lanes: laneNames,
    credentials: {
      mailpace: ["CHAISOT_WEB_MAILPACE_API_TOKEN"],
      king: ["CHAISOT_WEB_KING_SMTP_API_KEY", "KING_SMTP_API_KEY"],
      maileroo: ["CHAISOT_WEB_MAILEROO_API_KEY"],
      resend: ["CHAISOT_WEB_RESEND_API_KEY"],
    },
  },
};

export const applicationForTag = (tag?: string): ApplicationProfile =>
  applications[correlationOrigin(tag) ?? ""] ??
  applications[DEFAULT_APPLICATION];

export const applicationCredential = (
  application: ApplicationProfile,
  lane: HttpCredential,
): string => {
  for (const key of application.credentials[lane]) {
    const value = config[key];
    if (typeof value === "string" && value) return value;
  }
  return "";
};

export const applicationFrom = (application: ApplicationProfile): string =>
  `${application.fromName} <${application.fromAddress}>`;
