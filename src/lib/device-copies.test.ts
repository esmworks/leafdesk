import { describe, expect, it } from "vitest";
import { DEVICE_COPY_MAX_AGE_MS, entriesPastLimits, type DeviceCopyEntry } from "./device-copies";

const NOW = 1_800_000_000_000;
const entry = (key: string, usedAt = NOW): DeviceCopyEntry => ({ key, workspaceId: "w1", usedAt, bytes: 10 });

describe("copies kept on the device", () => {
  it("drops what wasn't used for long", () => {
    expect(entriesPastLimits([entry("old", NOW - DEVICE_COPY_MAX_AGE_MS - 1), entry("new")], NOW, { maxCount: 10 })).toEqual(["old"]);
  });

  it("keeps only the newest-used past the count", () => {
    const drop = entriesPastLimits([entry("a", NOW - 3), entry("b", NOW - 1), entry("c", NOW - 2)], NOW, { maxCount: 2 });
    expect(drop).toEqual(["a"]);
  });
});
