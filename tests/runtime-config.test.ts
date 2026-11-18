import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../src/lib/config";

import {
  createLaneRuntimeConfig,
  createRuntimeConfigDiff,
  watchRuntimeConfigChanges,
} from "../src/lib/runtime-config";

const log = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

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
    await writeFile(path, JSON.stringify({ "mail-lane": "resend" }));

    const runtime = createLaneRuntimeConfig(
      {
        RUNTIME_CONFIG_BACKEND: "file",
        RUNTIME_CONFIG_FILE: path,
      } as Config,
      log,
    );

    try {
      await runtime.start();
      expect(runtime.get("mail-lane")).toBe("resend");

      const changed = new Promise<void>((resolve, reject) => {
        watchRuntimeConfigChanges(runtime, (change) => {
          try {
            expect(change).toMatchObject({
              previousValue: { "mail-lane": "resend" },
              value: { "mail-lane": "mailpace" },
            });
            expect(change.diff).toContain('-  "mail-lane": "resend"');
            expect(change.diff).toContain('+  "mail-lane": "mailpace"');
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

  test("hydrates weights and retains the last good value after an invalid change", async () => {
    const directory = await mkdtemp(join(tmpdir(), "mail-producer-runtime-"));
    temporaryDirectories.push(directory);
    const path = join(directory, "runtime.json");
    const weighted = {
      mailpace: 0,
      "esp-double": 0,
      king: 0,
      maileroo: 1,
      resend: 3,
    };
    await writeFile(path, JSON.stringify({ "mail-lane": weighted }));

    let reportInvalid!: () => void;
    const invalid = new Promise<void>((resolve) => {
      reportInvalid = resolve;
    });
    const runtime = createLaneRuntimeConfig(
      {
        RUNTIME_CONFIG_BACKEND: "file",
        RUNTIME_CONFIG_FILE: path,
      } as Config,
      { ...log, warn: reportInvalid },
    );

    try {
      await runtime.start();
      expect(runtime.get("mail-lane")).toEqual(weighted);

      await writeFile(
        path,
        JSON.stringify({
          "mail-lane": {
            mailpace: 0,
            "esp-double": 0,
            king: 0,
            maileroo: 0,
            resend: 0,
          },
        }),
      );
      await invalid;
      expect(runtime.get("mail-lane")).toEqual(weighted);
    } finally {
      await runtime.close();
    }
  });

  test("formats structured values as a unified diff", () => {
    const diff = createRuntimeConfigDiff(
      { enabled: false, lanes: ["mailpace"] },
      { enabled: true, lanes: ["mailpace", "maileroo"] },
    );
    expect(diff).not.toContain("===");
    expect(diff).not.toContain("---");
    expect(diff).not.toContain("+++");
    expect(diff).not.toContain("@@");
    expect(diff).toContain('-  "enabled": false');
    expect(diff).toContain('+  "enabled": true');
    expect(diff).toContain('+    "maileroo"');
  });
});
