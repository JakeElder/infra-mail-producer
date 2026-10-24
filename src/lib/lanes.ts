import nodemailer, { type Transporter } from "nodemailer";
import { config } from "./config";
import type { LaneName } from "./schema";

export type Lane = {
  from: string;
  replyTo: string;
  transport: Transporter;
};

// The two lanes, ready to send. Adding an ESP or app: an entry here, a
// literal in schema.ts laneSchema, two credential keys in config.ts.
export const lanes: Record<LaneName, Lane> = {
  mailpace: {
    from: "2pm <auto@2pm.io>",
    replyTo: "jake@2pm.io",
    transport: nodemailer.createTransport({
      host: "smtp.mailpace.com",
      port: 587,
      auth: {
        user: config.MAILPACE_USERNAME,
        pass: config.MAILPACE_PASSWORD,
      },
    }),
  },
  king: {
    from: "2pm <auto@2pm.io>",
    replyTo: "jake@2pm.io",
    transport: nodemailer.createTransport({
      host: "kingmailer.org",
      port: 587,
      auth: {
        user: config.KING_SMTP_USERNAME,
        pass: config.KING_SMTP_PASSWORD,
      },
    }),
  },
};
