import nodemailer, { type Transporter } from "nodemailer";
import { config } from "./config";
import { smtpError } from "./errors";
import { Logger } from "./log";
import type { LaneName } from "./schema";

export type Lane = {
  from: string;
  replyTo: string;
  transport: Transporter;
};

// The sending lanes, ready to send. Adding an ESP or app: an entry here, a
// literal in schema.ts laneSchema, credential keys in env.ts.
// Pooled so a connection's handshake and AUTH cost is paid once per 100
// messages, not once per send.
const pooled = (
  lane: LaneName,
  host: string,
  auth: { user: string; pass: string },
) => {
  const maxConnections = 5;
  const maxMessages = 100;
  const transport = nodemailer.createTransport({
    host,
    port: 587,
    pool: true,
    maxConnections,
    maxMessages,
    auth,
  });
  Logger.event("smtp.pool.configured", {
    lane,
    maxConnections,
    maxMessages,
  });
  return transport;
};

export const lanes: Record<LaneName, Lane> = {
  mailpace: {
    from: "2pm <auto@2pm.io>",
    replyTo: "jake@2pm.io",
    transport: pooled("mailpace", "smtp.mailpace.com", {
      user: config.MAILPACE_USERNAME,
      pass: config.MAILPACE_PASSWORD,
    }),
  },
  king: {
    from: "2pm <auto@2pm.io>",
    replyTo: "jake@2pm.io",
    transport: pooled("king", "kingmailer.org", {
      user: config.KING_SMTP_USERNAME,
      pass: config.KING_SMTP_PASSWORD,
    }),
  },
  maileroo: {
    from: "2pm <auto@2pm.io>",
    replyTo: "jake@2pm.io",
    transport: pooled("maileroo", "smtp.maileroo.com", {
      user: config.MAILEROO_SMTP_USERNAME,
      pass: config.MAILEROO_SMTP_PASSWORD,
    }),
  },
};

/** Translate provider failures without retaining envelopes or response text. */
export const sendLaneMail = async (
  lane: LaneName,
  message: Parameters<Transporter["sendMail"]>[0],
): Promise<{ messageId: string }> => {
  try {
    const info = await lanes[lane].transport.sendMail(message);
    return { messageId: String(info.messageId) };
  } catch (err) {
    throw smtpError(err);
  }
};

export const closeLanes = (): void => {
  for (const lane of Object.values(lanes)) lane.transport.close();
};
