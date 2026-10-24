import type { Redis } from "ioredis";

// One global set across apps and lanes (ADR 0015 layer 11).
const KEY = "mail:suppression";

export async function isSuppressed(
  store: Pick<Redis, "sismember">,
  to: string,
): Promise<boolean> {
  return (await store.sismember(KEY, to)) === 1;
}

export async function suppress(
  store: Pick<Redis, "sadd">,
  to: string,
): Promise<void> {
  await store.sadd(KEY, to);
}
