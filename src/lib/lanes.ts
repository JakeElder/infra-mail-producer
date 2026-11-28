import {
  applicationCredential,
  applicationForTag,
  applicationFrom,
} from "./applications";
import { config } from "./config";
import { AppError, ErrorCode, httpError } from "./errors";
import type { LaneName } from "./schema";

export type LaneMessage = {
  jobId: string;
  to: string;
  subject: string;
  html: string;
  tag?: string;
};

type Lane = {
  sendHttp: (message: LaneMessage) => Promise<{ messageId: string }>;
};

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

const resendTags = (
  tag?: string,
): { tags?: { name: string; value: string }[] } =>
  tag
    ? {
        tags: [
          {
            name: "correlation",
            value: Buffer.from(tag).toString("base64url"),
          },
        ],
      }
    : {};

const espDoubleLane = (url: string, token: string): Lane => ({
  sendHttp: async (message) => {
    const application = applicationForTag(message.tag);
    if (!url || !token) {
      throw new AppError(ErrorCode.HTTP_SEND_FAILED, {
        cause: "MISSING_LANE_CONFIG",
      });
    }
    const result = (await post(
      url,
      {
        "X-ESP-Double-Token": token,
        "Idempotency-Key": message.jobId,
      },
      {
        from: applicationFrom(application),
        replyto: application.replyTo,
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
});

export const lanes: Record<LaneName, Lane> = {
  mailpace: {
    sendHttp: async (message) => {
      const application = applicationForTag(message.tag);
      const result = (await post(
        config.MAILPACE_API_URL,
        {
          "MailPace-Server-Token": applicationCredential(
            application,
            "mailpace",
          ),
          "Idempotency-Key": message.jobId,
        },
        {
          from: applicationFrom(application),
          replyto: application.replyTo,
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
  "esp-double": espDoubleLane(
    config.ESP_DOUBLE_API_URL,
    config.ESP_DOUBLE_API_TOKEN,
  ),
  king: {
    sendHttp: async (message) => {
      const application = applicationForTag(message.tag);
      const result = (await post(
        "https://kingmailer.org/api/v1/send/message",
        {
          "X-Server-API-Key": applicationCredential(application, "king"),
        },
        {
          from: applicationFrom(application),
          reply_to: application.replyTo,
          to: [message.to],
          subject: message.subject,
          html_body: message.html,
          ...(message.tag ? { tag: message.tag } : {}),
        },
      )) as { status?: unknown; data?: { message_id?: unknown } };
      const messageId = result.data?.message_id;
      if (
        result.status !== "success" ||
        typeof messageId !== "number" ||
        !Number.isInteger(messageId) ||
        messageId <= 0
      ) {
        throw new Error("invalid provider response");
      }
      return { messageId: String(messageId) };
    },
  },
  maileroo: {
    sendHttp: async (message) => {
      const application = applicationForTag(message.tag);
      const result = (await post(
        "https://smtp.maileroo.com/api/v2/emails",
        {
          authorization: `Bearer ${applicationCredential(application, "maileroo")}`,
        },
        {
          from: {
            address: application.fromAddress,
            display_name: application.fromName,
          },
          reply_to: { address: application.replyTo },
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
  resend: {
    sendHttp: async (message) => {
      const application = applicationForTag(message.tag);
      const result = (await post(
        "https://api.resend.com/emails",
        {
          authorization: `Bearer ${applicationCredential(application, "resend")}`,
          "Idempotency-Key": message.jobId,
        },
        {
          from: applicationFrom(application),
          reply_to: application.replyTo,
          to: [message.to],
          subject: message.subject,
          html: message.html,
          ...resendTags(message.tag),
        },
      )) as { id?: unknown };
      if (typeof result.id !== "string" || result.id.trim() === "") {
        throw new Error("invalid provider response");
      }
      return { messageId: result.id };
    },
  },
};

/** Translate provider failures without retaining envelopes or response text. */
export const sendLaneMail = async (
  lane: LaneName,
  message: LaneMessage,
): Promise<{ messageId: string }> => {
  try {
    return await lanes[lane].sendHttp(message);
  } catch (err) {
    throw httpError(err);
  }
};
