import { config } from "./config";

const privateAddress = (host: string): boolean => {
  const match = host.match(/^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (!match) {
    return false;
  }
  const [first, second] = [Number(match[1]), Number(match[2])];
  return (
    first === 127 ||
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 169 && second === 254)
  );
};

const configuredHosts = (): Set<string> => {
  const hosts = new Set<string>();
  for (const host of config.OTEL_BAGGAGE_EGRESS_HOSTS.split(",")) {
    const trimmed = host.trim().toLowerCase();
    if (trimmed.length > 0) {
      hosts.add(trimmed);
    }
  }
  return hosts;
};

/**
 * Baggage leaves only for owned destinations: loopback and private
 * networks (the mail-test ESP double) and explicitly allowlisted hosts.
 * Public ESP and provider endpoints keep traceparent but never see the
 * e2e entries.
 */
export const baggageEgressAllowed = (url: URL): boolean => {
  const host = url.hostname.toLowerCase();
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    privateAddress(host) ||
    configuredHosts().has(host)
  );
};
