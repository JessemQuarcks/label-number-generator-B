/**
 * Vanishing Point ▸ Export DXF / Export 3DS: the planes as they stand in
 * space, for a 3D program. Each plane is a rectangle (two triangles in
 * 3DS), with texture coordinates running 0–1 across it. Units are the
 * picture's pixels at the depth of the first plane's first corner; y points
 * up and z towards the viewer, as 3D programs expect.
 */
import type { Plane3, Vec3, VpScene } from "./vpGeometry";
import { planeCorners3 } from "./vpGeometry";

const usable = (scene: VpScene) => scene.planes.filter((p) => p.status !== "invalid");
const out3 = (v: Vec3): Vec3 => [v[0], -v[1], -v[2]];
const name = (_p: Plane3, i: number) => `Plane${i + 1}`;
const num = (v: number) => (Math.round(v * 1e4) / 1e4).toString();

/** An ASCII DXF with one 3DFACE to a plane. */
export const exportDxf = (scene: VpScene): string => {
  const lines: string[] = ["0", "SECTION", "2", "ENTITIES"];
  usable(scene).forEach((p, i) => {
    lines.push("0", "3DFACE", "8", name(p, i));
    planeCorners3(p).forEach((c, k) => {
      const v = out3(c);
      lines.push(String(10 + k), num(v[0]), String(20 + k), num(v[1]), String(30 + k), num(v[2]));
    });
  });
  lines.push("0", "ENDSEC", "0", "EOF");
  return `${lines.join("\n")}\n`;
};

/** A 3DS chunk: id, length, then its data and sub-chunks. */
const chunk = (id: number, ...parts: Uint8Array[]): Uint8Array => {
  const size = 6 + parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  view.setUint16(0, id, true);
  view.setUint32(2, size, true);
  let at = 6;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

const u16 = (...v: number[]) => new Uint8Array(new Uint16Array(v).buffer);
const u32 = (v: number) => new Uint8Array(new Uint32Array([v]).buffer);
const f32 = (v: number[]) => new Uint8Array(new Float32Array(v).buffer);
const cstr = (text: string) => Uint8Array.from([...text.slice(0, 10)].map((c) => c.charCodeAt(0) & 127).concat(0));

/** A binary 3DS file: one mesh to a plane, with texture coordinates. */
export const export3ds = (scene: VpScene): Uint8Array => {
  const objects = usable(scene).map((p, i) => {
    const corners = planeCorners3(p).map(out3);
    const vertices = chunk(0x4110, u16(4), f32(corners.flat()));
    // Top-left, top-right, bottom-right, bottom-left; v runs upwards.
    const uv = chunk(0x4140, u16(4), f32([0, 1, 1, 1, 1, 0, 0, 0]));
    // Two triangles, every edge visible.
    const faces = chunk(0x4120, u16(2), u16(0, 3, 2, 7, 0, 2, 1, 7));
    return chunk(0x4000, cstr(name(p, i)), chunk(0x4100, vertices, uv, faces));
  });
  return chunk(0x4d4d, chunk(0x0002, u32(3)), chunk(0x3d3d, chunk(0x3d3e, u32(3)), ...objects));
};
