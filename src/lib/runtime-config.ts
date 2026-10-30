import {
  createRuntimeConfigFromEnv,
  type RuntimeConfigLogger,
} from "@infra/runtime-config";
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
