import { createRuntimeConfigFromEnv } from "@infra/runtime-config";
import type { Config } from "./config";
import { Logger } from "./log";
import { httpLaneSchema, laneSchema } from "./schema";

export const createLaneRuntimeConfig = (settings: Config) =>
  createRuntimeConfigFromEnv({
    env: settings,
    keys: {
      "mail-lane": {
        schema:
          settings.DELIVERY_METHOD === "http" ? httpLaneSchema : laneSchema,
        defaultValue: "mailpace",
      },
    },
    log: Logger,
  });
