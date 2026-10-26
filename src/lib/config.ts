import { cleanEnv } from "envalid";
import { buildEnvReport, renderEnvReport, VALIDATORS } from "./env";

const build = () => cleanEnv(process.env, VALIDATORS);
const validate = (): ReturnType<typeof build> => {
  try {
    return build();
  } catch {
    console.error(renderEnvReport(buildEnvReport()));
    process.exit(1);
  }
};

export const config = validate();
export type Config = typeof config;
