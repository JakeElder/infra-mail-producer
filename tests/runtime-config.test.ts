import { afterEach, describe, expect, mock, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../src/lib/config";

mock.module("../src/lib/config", () => ({
  config: { LOG_LEVEL: "info" },
}));

const { createLaneRuntimeConfig } = await import("../src/lib/runtime-config");

const temporaryDirectories: string[] = [];
afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("lane runtime config", () => {
  test("hydrates and follows validated lane changes", async () => {
    const directory = await mkdtemp(join(tmpdir(), "mail-producer-runtime-"));
    temporaryDirectories.push(directory);
    const path = join(directory, "runtime.json");
    await writeFile(path, JSON.stringify({ "mail-lane": "maileroo" }));

    const runtime = createLaneRuntimeConfig({
      DELIVERY_METHOD: "http",
      RUNTIME_CONFIG_BACKEND: "file",
      RUNTIME_CONFIG_FILE: path,
    } as Config);

    try {
      await runtime.start();
      expect(runtime.get("mail-lane")).toBe("maileroo");

      const changed = new Promise<void>((resolve, reject) => {
        runtime.watch("mail-lane", ({ value, previousValue }) => {
          if (previousValue === undefined) return;
          try {
            expect(previousValue).toBe("maileroo");
            expect(value).toBe("mailpace");
            resolve();
          } catch (error) {
            reject(error);
          }
        });
      });
      await writeFile(path, JSON.stringify({ "mail-lane": "mailpace" }));
      await changed;
      expect(runtime.get("mail-lane")).toBe("mailpace");
    } finally {
      await runtime.close();
    }
  });
});
