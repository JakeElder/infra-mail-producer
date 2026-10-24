import { cleanEnv, port, str } from "envalid";

// The only process.env read site. Every var is required in every
// environment except PORT; boot fails loudly naming what's missing.
export const config = cleanEnv(process.env, {
  REDIS_URL: str(),
  MAILER_TOKEN: str(),
  MAILPACE_USERNAME: str(),
  MAILPACE_PASSWORD: str(),
  KING_SMTP_USERNAME: str(),
  KING_SMTP_PASSWORD: str(),
  PORT: port({ default: 8080 }),
});

export type Config = typeof config;
