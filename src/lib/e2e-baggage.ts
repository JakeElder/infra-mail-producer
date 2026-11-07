import { propagation, type Context } from "@opentelemetry/api";

export const SUITE_KEY = "e2e.suite";
export const RUN_ID_KEY = "e2e.run_id";

const SUITE_VALUE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const RUN_ID_VALUE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Telemetry may carry only these baggage keys. */
export const isE2EBaggageKey = (key: string): boolean =>
  key === SUITE_KEY || key === RUN_ID_KEY;

const validValue = (key: string, value: string): boolean =>
  key === SUITE_KEY ? SUITE_VALUE.test(value) : RUN_ID_VALUE.test(value);

/**
 * Replaces extracted baggage with its validated e2e entries only, so
 * arbitrary inbound baggage never enters telemetry or onward requests.
 */
export const withE2EBaggage = (parent: Context): Context => {
  const entries: Record<string, { value: string }> = {};
  for (const [key, entry] of propagation.getBaggage(parent)?.getAllEntries() ??
    []) {
    if (isE2EBaggageKey(key) && validValue(key, entry.value)) {
      entries[key] = { value: entry.value };
    }
  }
  return Object.keys(entries).length > 0
    ? propagation.setBaggage(parent, propagation.createBaggage(entries))
    : propagation.deleteBaggage(parent);
};
