import type { LaneName } from "./schema";

const knownApps: ReadonlySet<string> = new Set(["2pm-web"]);
const knownMessageKinds: ReadonlySet<string> = new Set(["verification"]);

export type MailApp = "2pm-web" | "unknown";
export type MessageKind = "verification" | "unknown";
export type CorrelationDimensions = {
  app: MailApp;
  messageKind: MessageKind;
};
export type MailLabels = CorrelationDimensions & { lane: LaneName };

/** Reduce correlation tags to allowlisted telemetry dimensions, never IDs. */
export const correlationDimensions = (tag?: string): CorrelationDimensions => {
  if (!tag) return { app: "unknown", messageKind: "unknown" };
  const first = tag.indexOf(":");
  const last = tag.lastIndexOf(":");
  if (first <= 0 || last <= first + 1 || last === tag.length - 1) {
    return { app: "unknown", messageKind: "unknown" };
  }
  const origin = tag.slice(0, first);
  const kind = tag.slice(first + 1, last);
  const id = tag.slice(last + 1);
  if (!origin.trim() || !kind.trim() || !id.trim()) {
    return { app: "unknown", messageKind: "unknown" };
  }
  return {
    app: knownApps.has(origin) ? (origin as MailApp) : "unknown",
    messageKind: knownMessageKinds.has(kind)
      ? (kind as MessageKind)
      : "unknown",
  };
};

export const mailLabels = (lane: LaneName, tag?: string): MailLabels => ({
  lane,
  ...correlationDimensions(tag),
});
