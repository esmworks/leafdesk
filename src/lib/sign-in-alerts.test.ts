import { describe, expect, it } from "vitest";
import { deviceKey, isNewDevice } from "./sign-in-alerts";

const MAC_CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAC_CHROME_NEWER = MAC_CHROME.replace("131.0.0.0", "132.0.0.0");
const WIN_FIREFOX = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";

describe("new sign-in alerts", () => {
  it("know a device by its browser, system and kind, not its version", () => {
    expect(deviceKey(MAC_CHROME)).toBe("Chrome|macOS|desktop");
    expect(deviceKey(MAC_CHROME_NEWER)).toBe(deviceKey(MAC_CHROME));
    expect(deviceKey(null)).toBe("?|?|desktop");
  });
  it("tell of a device none of the other sessions use, and only when there are others", () => {
    expect(isNewDevice(WIN_FIREFOX, [MAC_CHROME, IPHONE])).toBe(true);
    expect(isNewDevice(MAC_CHROME_NEWER, [MAC_CHROME])).toBe(false);
    expect(isNewDevice(IPHONE, [])).toBe(false);
    expect(isNewDevice(null, [MAC_CHROME])).toBe(true);
    expect(isNewDevice(null, [null])).toBe(false);
  });
});
