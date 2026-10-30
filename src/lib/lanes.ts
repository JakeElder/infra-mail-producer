import nodemailer, { type Transporter } from "nodemailer";
import { config } from "./config";
import { AppError, ErrorCode, httpError, smtpError } from "./errors";
import { Logger } from "./log";
import type { LaneName } from "./schema";

export type LaneMessage = {
  jobId: string;
  to: string;
  subject: string;
  html: string;
  tag?: string;
};

type Lane = {
  transport: Transporter;
  sendHttp?: (message: LaneMessage) => Promise<{ messageId: string }>;
};

const FROM = "2pm <auto@2pm.io>";
const REPLY_TO = "jake+auto@2pm.io";

const post = async (
  url: string,
  headers: Record<string, string>,
  body: object,
): Promise<unknown> => {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new AppError(ErrorCode.HTTP_SEND_FAILED, {
      cause: "HTTPError",
      responseCode: response.status,
    });
  }
  return response.json();
};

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

const correlationHeader = (
  lane: LaneName,
  tag?: string,
): { headers?: Record<string, string> } => {
  if (!tag) return {};
  if (lane === "mailpace") return { headers: { "X-MailPace-Tags": tag } };
  if (lane === "maileroo") return { headers: { "X-Tag-correlation": tag } };
  return {};
};

export const lanes: Record<LaneName, Lane> = {
  mailpace: {
    transport: pooled("mailpace", "smtp.mailpace.com", {
      user: config.MAILPACE_USERNAME,
      pass: config.MAILPACE_PASSWORD,
    }),
    sendHttp: async (message) => {
      const result = (await post(
        "https://app.mailpace.com/api/v1/send",
        {
          "MailPace-Server-Token": config.MAILPACE_API_TOKEN,
          "Idempotency-Key": message.jobId,
        },
        {
          from: FROM,
          replyto: REPLY_TO,
          to: message.to,
          subject: message.subject,
          htmlbody: message.html,
          ...(message.tag ? { tags: [message.tag] } : {}),
        },
      )) as { id?: unknown };
      if (
        typeof result.id !== "number" ||
        !Number.isInteger(result.id) ||
        result.id <= 0
      ) {
        throw new Error("invalid provider response");
      }
      return { messageId: String(result.id) };
    },
  },
  king: {
    transport: pooled("king", "kingmailer.org", {
      user: config.KING_SMTP_USERNAME,
      pass: config.KING_SMTP_PASSWORD,
    }),
  },
  maileroo: {
    transport: pooled("maileroo", "smtp.maileroo.com", {
      user: config.MAILEROO_SMTP_USERNAME,
      pass: config.MAILEROO_SMTP_PASSWORD,
    }),
    sendHttp: async (message) => {
      const result = (await post(
        "https://smtp.maileroo.com/api/v2/emails",
        { authorization: `Bearer ${config.MAILEROO_API_KEY}` },
        {
          from: { address: "auto@2pm.io", display_name: "2pm" },
          reply_to: { address: REPLY_TO },
          to: [{ address: message.to }],
          subject: message.subject,
          html: message.html,
          ...(message.tag ? { tags: { correlation: message.tag } } : {}),
        },
      )) as { data?: { reference_id?: unknown } };
      const referenceId = result.data?.reference_id;
      if (typeof referenceId !== "string" || referenceId.trim() === "") {
        throw new Error("invalid provider response");
      }
      return { messageId: referenceId };
    },
  },
};

/** Translate provider failures without retaining envelopes or response text. */
export const sendLaneMail = async (
  lane: LaneName,
  message: LaneMessage,
): Promise<{ messageId: string }> => {
  const http = lane !== "king" && config.DELIVERY_METHOD === "http";
  try {
    if (http) return await lanes[lane].sendHttp!(message);
    const info = await lanes[lane].transport.sendMail({
      from: FROM,
      replyTo: REPLY_TO,
      to: message.to,
      subject: message.subject,
      html: message.html,
      ...correlationHeader(lane, message.tag),
    });
    return { messageId: String(info.messageId) };
  } catch (err) {
    throw http ? httpError(err) : smtpError(err);
  }
};

export const closeLanes = (): void => {
  for (const lane of Object.values(lanes)) lane.transport.close();
};
