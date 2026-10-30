import { createRequire } from "node:module";
import type { Logger as PinoLogger } from "pino";
import PinoPretty from "pino-pretty";
import { config } from "./config";
import { EVENTS, type EventName, type EventPayload } from "./events";

// Lazy require keeps pino behind the preload's instrumentation patch.
const create = (): PinoLogger => {
  const { pino } = createRequire(import.meta.url)(
    "pino",
  ) as typeof import("pino");
  const color = !!process.stdout.isTTY;
  return pino(
    { level: config.LOG_LEVEL, base: null },
    PinoPretty({
      colorize: color,
      translateTime: "SYS:HH:MM:ss",
      ignore: "pid,hostname",
      customPrettifiers: {
        diff: (value) => `\n${String(value).trimEnd()}`,
        env: (value) =>
          "\n" +
          Object.entries(
            value as Record<string, { value: string; source: string }>,
          )
            .map(([key, { value: display, source }]) => {
              const marker = source === "default" ? "□" : "■";
              if (!color) return `  ${marker} ${key}: ${display}`;
              const keyCode = source === "default" ? 34 : 37;
              return `  \x1b[90m${marker}\x1b[0m \x1b[${keyCode}m${key}\x1b[0m: \x1b[35m${display}\x1b[0m`;
            })
            .join("\n"),
      },
    }),
  );
};

let instance: PinoLogger | undefined;
const get = (): PinoLogger => (instance ??= create());
type LogFields = Record<string, unknown>;

export class Logger {
  static debug(fields: LogFields, message: string): void {
    get().debug(fields, message);
  }
  static info(fields: LogFields, message: string): void {
    get().info(fields, message);
  }
  static warn(fields: LogFields, message: string): void {
    get().warn(fields, message);
  }
  static error(fields: LogFields, message: string): void {
    get().error(fields, message);
  }
  static event<K extends EventName>(name: K, payload: EventPayload<K>): void {
    const definition = EVENTS[name];
    const fields: LogFields = { "event.name": name, ...payload };
    get()[definition.level](fields, definition.message);
  }

  static async flush(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      get().flush((err) => (err ? reject(err) : resolve()));
    });
  }
}
