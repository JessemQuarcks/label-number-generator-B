import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearDisplayUrls, displayUrl } from "./displayUrl";

/** jsdom can't make blob: URLs, which is also how the editor's other tests keep seeing data: URLs. */
const big = (seed: string) => `data:image/png;base64,${btoa(seed.repeat(60000))}`;

describe("display URLs for big embedded pictures", () => {
  it("leaves every picture as it is where blob URLs can't be made", () => {
    const src = big("a");
    expect(displayUrl(src)).toBe(src);
  });

  describe("where they can", () => {
    let made: Blob[] = [];
    let revoked: string[] = [];
    beforeEach(() => {
      made = [];
      revoked = [];
      vi.stubGlobal(
        "URL",
        Object.assign(function () {}, {
          createObjectURL: (blob: Blob) => {
            made.push(blob);
            return `blob:test/${made.length}`;
          },
          revokeObjectURL: (url: string) => void revoked.push(url),
        })
      );
    });
    afterEach(() => {
      clearDisplayUrls();
      vi.unstubAllGlobals();
    });

    it("gives a large data: URL a short blob: URL to the same bytes, once", () => {
      const src = big("ab");
      const url = displayUrl(src);
      expect(url).toBe("blob:test/1");
      expect(made[0].type).toBe("image/png");
      expect(made[0].size).toBe(120000);
      // Every <img> showing the picture shares it — and so does an equal string from a reloaded design.
      expect(displayUrl(src)).toBe(url);
      expect(displayUrl(`${src}`.slice(0))).toBe(url);
      expect(made).toHaveLength(1);
    });

    it("leaves small pictures, remote ones and anything it can't read alone", () => {
      const small = `data:image/png;base64,${btoa("tiny")}`;
      const remote = `https://example.com/${"x".repeat(60000)}.png`;
      const svg = `data:image/svg+xml;utf8,${"<svg/>".repeat(20000)}`;
      const broken = `data:image/png;base64,${"!".repeat(60000)}`;
      for (const src of [small, remote, svg, broken]) expect(displayUrl(src)).toBe(src);
      expect(made).toHaveLength(0);
    });

    it("lets the least recently shown go once there are too many, and makes a new one if it is shown again", () => {
      const first = big("0");
      const firstUrl = displayUrl(first);
      const kept = big("k");
      const keptUrl = displayUrl(kept);
      for (let i = 0; i < 240; i += 1) {
        displayUrl(big(`n${i}`));
        // Shown on every render: stays fresh.
        expect(displayUrl(kept)).toBe(keptUrl);
      }
      expect(revoked).toContain(firstUrl);
      expect(revoked).not.toContain(keptUrl);
      expect(displayUrl(first)).not.toBe(firstUrl);
    });
  });
});
