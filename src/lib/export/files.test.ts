import { describe, expect, it } from "vitest";
import { crc32, encodePngFallback } from "../selection/pixels";
import { pdfParts, withJpegDpi, withPngDpi, zipParts } from "./files";

const fromDataUrl = (url: string) => Uint8Array.from(atob(url.slice(url.indexOf(",") + 1)), (c) => c.charCodeAt(0));
const text = (bytes: Uint8Array) => Array.from(bytes, (b) => String.fromCharCode(b)).join("");
const join = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

/** A PNG's chunks, in order. */
const chunks = (png: Uint8Array) => {
  const view = new DataView(png.buffer, png.byteOffset);
  const out: { type: string; at: number; length: number; crcOk: boolean }[] = [];
  for (let at = 8; at < png.length; ) {
    const length = view.getUint32(at);
    out.push({
      type: text(png.subarray(at + 4, at + 8)),
      at,
      length,
      crcOk: view.getUint32(at + 8 + length) === crc32(png, at + 4, at + 8 + length),
    });
    at += 12 + length;
  }
  return out;
};

describe("withPngDpi", () => {
  const png = fromDataUrl(encodePngFallback(new Uint8ClampedArray(2 * 2 * 4).fill(200), 2, 2, 4));

  it("writes the resolution straight after the header, in pixels per metre", () => {
    const out = withPngDpi(png, 300);
    const list = chunks(out);
    expect(list.map((c) => c.type)).toEqual(["IHDR", "pHYs", "IDAT", "IEND"]);
    expect(list.every((c) => c.crcOk)).toBe(true);
    const view = new DataView(out.buffer);
    const at = list[1].at + 8;
    expect(view.getUint32(at)).toBe(11811);
    expect(view.getUint32(at + 4)).toBe(11811);
    expect(out[at + 8]).toBe(1);
    // The picture itself is untouched.
    expect(text(out.subarray(list[2].at))).toBe(text(png.subarray(33)));
  });

  it("replaces a resolution already there, and leaves anything that is not a PNG alone", () => {
    const twice = withPngDpi(withPngDpi(png, 300), 600);
    expect(chunks(twice).map((c) => c.type)).toEqual(["IHDR", "pHYs", "IDAT", "IEND"]);
    expect(new DataView(twice.buffer).getUint32(chunks(twice)[1].at + 8)).toBe(23622);
    const other = new Uint8Array([1, 2, 3]);
    expect(withPngDpi(other, 300)).toBe(other);
  });
});

describe("withJpegDpi", () => {
  const jfif = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xdb, 9, 9]);

  it("sets the density of the JFIF header to dots per inch", () => {
    const out = withJpegDpi(jfif, 300);
    expect(out).toHaveLength(jfif.length);
    expect(out[13]).toBe(1);
    expect([out[14], out[15], out[16], out[17]]).toEqual([1, 44, 1, 44]); // 300, twice
    expect(Array.from(out.subarray(18))).toEqual(Array.from(jfif.subarray(18)));
    expect(jfif[13]).toBe(0); // the original is not changed
  });

  it("adds a JFIF header where there is none", () => {
    const bare = new Uint8Array([0xff, 0xd8, 0xff, 0xdb, 9, 9]);
    const out = withJpegDpi(bare, 150);
    expect(Array.from(out.subarray(0, 4))).toEqual([0xff, 0xd8, 0xff, 0xe0]);
    expect(text(out.subarray(6, 10))).toBe("JFIF");
    expect([out[13], out[14], out[15], out[16], out[17]]).toEqual([1, 0, 150, 0, 150]);
    expect(Array.from(out.subarray(20))).toEqual([0xff, 0xdb, 9, 9]);
    const other = new Uint8Array([1, 2, 3, 4]);
    expect(withJpegDpi(other, 150)).toBe(other);
  });
});

describe("pdfParts", () => {
  const jpeg = (n: number) => new Uint8Array(n).fill(0x41);
  const pdf = join(
    pdfParts([
      { jpeg: jpeg(100), width: 2480, height: 3508, widthMm: 210, heightMm: 297 },
      { jpeg: jpeg(57), width: 2480, height: 3508, widthMm: 210, heightMm: 297 },
    ]) as Uint8Array[]
  );
  const body = text(pdf);

  it("has a page per picture at the paper's size in points", () => {
    expect(body.startsWith("%PDF-1.4\n")).toBe(true);
    expect(body.trimEnd().endsWith("%%EOF")).toBe(true);
    expect(body).toContain("/Count 2");
    expect(body.match(/\/MediaBox \[0 0 595\.276 841\.89\]/g)).toHaveLength(2);
    expect(body).toContain("q 595.276 0 0 841.89 0 0 cm /Im0 Do Q");
    expect(body).toContain("/Width 2480 /Height 3508 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length 100 >>");
    expect(body).toContain("/Length 57 >>");
  });

  it("points its cross-reference table at every object", () => {
    const xref = Number(/startxref\n(\d+)\n%%EOF/.exec(body)![1]);
    expect(body.slice(xref, xref + 5)).toBe("xref\n");
    const table = body.slice(xref).split("\n");
    expect(table[1]).toBe("0 9");
    expect(table[2]).toBe("0000000000 65535 f ");
    for (let id = 1; id < 9; id += 1) {
      const entry = table[2 + id];
      expect(entry).toMatch(/^\d{10} 00000 n $/);
      const at = Number(entry.slice(0, 10));
      expect(body.slice(at, at + `${id} 0 obj`.length)).toBe(`${id} 0 obj`);
    }
    // Each picture's bytes sit whole between `stream` and `endstream`.
    expect(body).toContain(`stream\n${"A".repeat(100)}\nendstream`);
  });
});

describe("zipParts", () => {
  it("stores each file whole, with a directory that finds it", () => {
    const a = new TextEncoder().encode("first page");
    const b = new TextEncoder().encode("second");
    const zip = join(zipParts([{ name: "Jar-sheet-01.png", data: a }, { name: "Jär-02.png", data: b }], new Date(2026, 11, 9, 10, 30, 0)));
    const view = new DataView(zip.buffer);
    const end = zip.length - 22;
    expect(view.getUint32(end, true)).toBe(0x06054b50);
    expect(view.getUint16(end + 10, true)).toBe(2);
    let at = view.getUint32(end + 16, true);
    expect(at + view.getUint32(end + 12, true)).toBe(end);

    const decoder = new TextDecoder();
    const found: Record<string, string> = {};
    for (let i = 0; i < 2; i += 1) {
      expect(view.getUint32(at, true)).toBe(0x02014b50);
      const crc = view.getUint32(at + 16, true);
      const size = view.getUint32(at + 24, true);
      const nameLength = view.getUint16(at + 28, true);
      const local = view.getUint32(at + 42, true);
      const name = decoder.decode(zip.subarray(at + 46, at + 46 + nameLength));
      // The local header repeats the entry, and the data follows it.
      expect(view.getUint32(local, true)).toBe(0x04034b50);
      expect(view.getUint16(local + 8, true)).toBe(0); // stored
      expect(view.getUint32(local + 14, true)).toBe(crc);
      const dataAt = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const data = zip.subarray(dataAt, dataAt + size);
      expect(crc32(data, 0, data.length)).toBe(crc);
      found[name] = decoder.decode(data);
      at += 46 + nameLength;
    }
    expect(found).toEqual({ "Jar-sheet-01.png": "first page", "Jär-02.png": "second" });
  });
});
