import { context, propagation } from "@opentelemetry/api";
import { describe, expect, test } from "bun:test";

import "./tracing";

import { isE2EBaggageKey, withE2EBaggage } from "../src/lib/e2e-baggage";

const RUN_ID = "01234567-89ab-cdef-0123-456789abcdef";

const extract = (header: string) =>
  propagation.extract(context.active(), { baggage: header });

describe("withE2EBaggage", () => {
  test("keeps validated e2e entries and drops everything else", () => {
    const ctx = withE2EBaggage(
      extract(
        `e2e.suite=2pm-web-mail-flow,e2e.run_id=${RUN_ID},session=hunter2`,
      ),
    );
    expect(propagation.getBaggage(ctx)?.getAllEntries()).toEqual([
      ["e2e.suite", { value: "2pm-web-mail-flow" }],
      ["e2e.run_id", { value: RUN_ID }],
    ]);
  });

  test("drops entries whose values fail validation", () => {
    const ctx = withE2EBaggage(
      extract("e2e.suite=Not_A_Suite,e2e.run_id=not-a-uuid"),
    );
    expect(propagation.getBaggage(ctx)).toBeUndefined();
  });

  test("clears baggage when no validated entries remain", () => {
    expect(
      propagation.getBaggage(withE2EBaggage(extract("anything=else"))),
    ).toBeUndefined();
  });
});

describe("isE2EBaggageKey", () => {
  test("selects only the two e2e keys", () => {
    expect(isE2EBaggageKey("e2e.suite")).toBe(true);
    expect(isE2EBaggageKey("e2e.run_id")).toBe(true);
    expect(isE2EBaggageKey("recipient")).toBe(false);
  });
});
