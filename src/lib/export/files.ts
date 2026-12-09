/**
 * The bytes of an export that the browser's own encoders don't write: the
 * resolution inside a PNG or JPEG (so it opens at its physical size in print
 * software, not at 72 or 96 DPI), a PDF holding one picture per page, and a
 * zip of several files.
 */
import { crc32 } from "../selection/pixels";

type Part = Uint8Array | Blob;
const sizeOf = (part: Part) => (part instanceof Uint8Array ? part.byteLength : part.size);

const ascii = (text: string): Uint8Array => {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) out[i] = text.charCodeAt(i) & 0xff;
  return out;
};

const matches = (bytes: Uint8Array, at: number, text: string) => {
  if (at + text.length > bytes.length) return false;
  for (let i = 0; i < text.length; i += 1) if (bytes[at + i] !== text.charCodeAt(i)) return false;
  return true;
};

const concat = (parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

/* -------------------------------------------------------------------------
 * Resolution
 * ---------------------------------------------------------------------- */

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
/** Signature, then IHDR: length, type, 13 bytes, CRC. */
const AFTER_IHDR = 8 + 4 + 4 + 13 + 4;

/** A PNG with its resolution set (a pHYs chunk, in pixels per metre). Anything else comes back as it was. */
export const withPngDpi = (png: Uint8Array, dpi: number): Uint8Array => {
  if (png.length < AFTER_IHDR || PNG_SIGNATURE.some((b, i) => png[i] !== b) || !matches(png, 12, "IHDR")) return png;
  const perMetre = Math.max(1, Math.round(dpi / 0.0254));
  const chunk = new Uint8Array(4 + 4 + 9 + 4);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, 9);
  chunk.set(ascii("pHYs"), 4);
  view.setUint32(8, perMetre);
  view.setUint32(12, perMetre);
  chunk[16] = 1; // unit: metre
  view.setUint32(17, crc32(chunk, 4, 17));
  // One already there (always straight after IHDR when a browser writes it) is replaced.
  const existing = matches(png, AFTER_IHDR + 4, "pHYs") ? chunk.length : 0;
  return concat([png.subarray(0, AFTER_IHDR), chunk, png.subarray(AFTER_IHDR + existing)]);
};

/** A JPEG with its resolution set (the JFIF header's density, in dots per inch). */
export const withJpegDpi = (jpeg: Uint8Array, dpi: number): Uint8Array => {
  if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return jpeg;
  const density = Math.min(0xffff, Math.max(1, Math.round(dpi)));
  if (jpeg[2] === 0xff && jpeg[3] === 0xe0 && matches(jpeg, 6, "JFIF\0") && jpeg.length >= 18) {
    const out = new Uint8Array(jpeg);
    const view = new DataView(out.buffer);
    out[13] = 1; // unit: inch
    view.setUint16(14, density);
    view.setUint16(16, density);
    return out;
  }
  // No JFIF header: give it one.
  const app0 = new Uint8Array(18);
  const view = new DataView(app0.buffer);
  view.setUint16(0, 0xffe0);
  view.setUint16(2, 16);
  app0.set(ascii("JFIF\0"), 4);
  app0[9] = 1;
  app0[10] = 1; // version 1.1
  app0[11] = 1;
  view.setUint16(12, density);
  view.setUint16(14, density);
  return concat([jpeg.subarray(0, 2), app0, jpeg.subarray(2)]);
};

/* -------------------------------------------------------------------------
 * PDF
 * ---------------------------------------------------------------------- */

export interface PdfPage {
  /** A baseline RGB JPEG, as a canvas writes it. */
  jpeg: Part;
  /** The JPEG's pixels. */
  width: number;
  height: number;
  /** The page it fills, edge to edge. */
  widthMm: number;
  heightMm: number;
}

const pt = (mm: number) => String(Math.round(((mm * 72) / 25.4) * 1000) / 1000);

/**
 * A PDF with one page per picture, each page exactly the picture's physical
 * size — so printing at "actual size" puts every label where the sheet says.
 * Returned in pieces (ready for `new Blob(parts)`), so the pictures are never
 * copied.
 */
export const pdfParts = (pages: PdfPage[]): Part[] => {
  const parts: Part[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (part: Part | string) => {
    const p = typeof part === "string" ? ascii(part) : part;
    parts.push(p);
    length += sizeOf(p);
  };
  const object = (id: number, body: string, stream?: Part) => {
    offsets[id] = length;
    push(`${id} 0 obj\n${body}\n`);
    if (stream) {
      push("stream\n");
      push(stream);
      push("\nendstream\n");
    }
    push("endobj\n");
  };

  push("%PDF-1.4\n");
  // A comment of high bytes marks the file as binary for anything that sniffs it.
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
  // 1: catalog, 2: page tree, then page / contents / picture for each page.
  const pageId = (i: number) => 3 + i * 3;
  object(1, "<< /Type /Catalog /Pages 2 0 R >>");
  object(2, `<< /Type /Pages /Kids [${pages.map((_, i) => `${pageId(i)} 0 R`).join(" ")}] /Count ${pages.length} >>`);
  pages.forEach((page, i) => {
    const id = pageId(i);
    const w = pt(page.widthMm);
    const h = pt(page.heightMm);
    object(
      id,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 ${id + 2} 0 R >> >> /Contents ${id + 1} 0 R >>`
    );
    const draw = ascii(`q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`);
    object(id + 1, `<< /Length ${draw.length} >>`, draw);
    object(
      id + 2,
      `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${sizeOf(page.jpeg)} >>`,
      page.jpeg
    );
  });
  const count = 3 + pages.length * 3;
  const xref = length;
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let id = 1; id < count; id += 1) push(`${String(offsets[id]).padStart(10, "0")} 00000 n \n`);
  push(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return parts;
};

/* -------------------------------------------------------------------------
 * Zip
 * ---------------------------------------------------------------------- */

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

/**
 * A zip of files stored as they are — the pictures inside are compressed
 * already. Returned in pieces, ready for `new Blob(parts)`.
 */
export const zipParts = (entries: ZipEntry[], at = new Date()): Uint8Array[] => {
  const time = (at.getHours() << 11) | (at.getMinutes() << 5) | (at.getSeconds() >> 1);
  const date = ((Math.max(1980, at.getFullYear()) - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate();
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const directory: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const crc = crc32(entry.data, 0, entry.data.length);
    const size = entry.data.length;
    /** Version, flags (UTF-8 names), method (stored), time, date, CRC, sizes, name and extra lengths. */
    const common = new Uint8Array(26);
    const cv = new DataView(common.buffer);
    cv.setUint16(0, 20, true);
    cv.setUint16(2, 0x0800, true);
    cv.setUint16(4, 0, true);
    cv.setUint16(6, time, true);
    cv.setUint16(8, date, true);
    cv.setUint32(10, crc, true);
    cv.setUint32(14, size, true);
    cv.setUint32(18, size, true);
    cv.setUint16(22, name.length, true);
    cv.setUint16(24, 0, true);

    const local = new Uint8Array(4 + 26 + name.length);
    new DataView(local.buffer).setUint32(0, 0x04034b50, true);
    local.set(common, 4);
    local.set(name, 30);

    const central = new Uint8Array(46 + name.length);
    const dv = new DataView(central.buffer);
    dv.setUint32(0, 0x02014b50, true);
    dv.setUint16(4, 20, true); // made by
    central.set(common, 6);
    // Comment length, disk, internal and external attributes: all zero.
    dv.setUint32(42, offset, true);
    central.set(name, 46);

    parts.push(local, entry.data);
    directory.push(central);
    offset += local.length + size;
  }
  const directorySize = directory.reduce((n, d) => n + d.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, directorySize, true);
  ev.setUint32(16, offset, true);
  return [...parts, ...directory, end];
};
