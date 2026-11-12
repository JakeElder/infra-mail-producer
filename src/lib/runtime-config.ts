import {
  createRuntimeConfigFromEnv,
  type RuntimeConfigClient,
  type RuntimeConfigKeyDefinitions,
  type RuntimeConfigLogger,
} from "@infra/kv/runtime-config";
import { structuredPatch } from "diff";
import type { Config } from "./config";
import { httpLaneSchema, laneSchema } from "./schema";

export const createLaneRuntimeConfig = (
  settings: Config,
  log: RuntimeConfigLogger,
) =>
  createRuntimeConfigFromEnv({
    env: settings,
    keys: {
      "mail-lane": {
        schema:
          settings.DELIVERY_METHOD === "http" ? httpLaneSchema : laneSchema,
        defaultValue: "mailpace",
      },
    },
    log,
  });

const serialize = (value: unknown): string =>
  `${JSON.stringify(value, null, 2) ?? String(value)}\n`;

export const createRuntimeConfigDiff = (
  previousValue: unknown,
  value: unknown,
): string =>
  structuredPatch(
    "previous",
    "current",
    serialize(previousValue),
    serialize(value),
    "",
    "",
    { context: 3 },
  )
    .hunks.flatMap((hunk) => hunk.lines)
    .join("\n");

export const watchRuntimeConfigChanges = <
  Definitions extends RuntimeConfigKeyDefinitions,
>(
  runtime: RuntimeConfigClient<Definitions>,
  watcher: (change: {
    previousValue: unknown;
    value: unknown;
    diff: string;
  }) => void,
): void => {
  const keys = Object.keys(runtime.get()) as (keyof Definitions)[];
  for (const key of keys) {
    runtime.watch(key, ({ previousValue }) => {
      if (previousValue === undefined) return;
      const value = runtime.get();
      const previousSnapshot = { ...value, [key]: previousValue };
      watcher({
        previousValue: previousSnapshot,
        value,
        diff: createRuntimeConfigDiff(previousSnapshot, value),
      });
    });
  }
};
