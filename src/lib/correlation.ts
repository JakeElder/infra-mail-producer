import type { LaneName } from "./schema";

const knownApps: ReadonlySet<string> = new Set(["2pm-web", "chaisot-web"]);
const knownMessageKinds: ReadonlySet<string> = new Set(["verification"]);

export type MailApp = "2pm-web" | "chaisot-web" | "unknown";
export type MessageKind = "verification" | "unknown";
export type CorrelationDimensions = {
  app: MailApp;
  messageKind: MessageKind;
};
export type MailLabels = CorrelationDimensions & { lane: LaneName };

type CorrelationTag = { origin: string; kind: string; id: string };

const parseCorrelationTag = (tag?: string): CorrelationTag | undefined => {
  if (!tag) return undefined;
  const first = tag.indexOf(":");
  const last = tag.lastIndexOf(":");
  if (first <= 0 || last <= first + 1 || last === tag.length - 1) {
    return undefined;
  }
  const origin = tag.slice(0, first);
  const kind = tag.slice(first + 1, last);
  const id = tag.slice(last + 1);
  if (!origin.trim() || !kind.trim() || !id.trim()) return undefined;
  return { origin, kind, id };
};

export const correlationID = (tag?: string): string | undefined =>
  parseCorrelationTag(tag)?.id;

export const correlationOrigin = (tag?: string): string | undefined =>
  parseCorrelationTag(tag)?.origin;

/** Reduce correlation tags to allowlisted telemetry dimensions, never IDs. */
export const correlationDimensions = (tag?: string): CorrelationDimensions => {
  const parsed = parseCorrelationTag(tag);
  return {
    app:
      parsed && knownApps.has(parsed.origin)
        ? (parsed.origin as MailApp)
        : "unknown",
    messageKind:
      parsed && knownMessageKinds.has(parsed.kind)
        ? (parsed.kind as MessageKind)
        : "unknown",
  };
};

export const mailLabels = (lane: LaneName, tag?: string): MailLabels => ({
  lane,
  ...correlationDimensions(tag),
});
