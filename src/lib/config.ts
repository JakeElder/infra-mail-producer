import { cleanEnv } from "envalid";
import {
  buildEnvReport,
  deliveryConfigErrors,
  renderEnvReport,
  VALIDATORS,
} from "./env";

const build = () => cleanEnv(process.env, VALIDATORS);
const validate = (): ReturnType<typeof build> => {
  try {
    const settings = build();
    const errors = deliveryConfigErrors(settings, {
      TELEMETRY_TRACE_DOMAIN_PREFIX: process.env.TELEMETRY_TRACE_DOMAIN_PREFIX,
    });
    if (errors.length > 0) throw new Error(errors.join("; "));
    return settings;
  } catch {
    console.error(renderEnvReport(buildEnvReport()));
    process.exit(1);
  }
};

export const config = validate();
export type Config = typeof config;
