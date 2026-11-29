// `pnpm --filter @fledge/desktop icons`: draws the app icon from the feather mark in
// apps/web/src/components/ui/Logo.tsx and writes resources/icon.png (Linux and the window icon),
// icon.ico (Windows) and icon.icns (macOS). The results are committed; run this again only when
// the mark changes.
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { Resvg } from "@resvg/resvg-js";

const OUT = resolve(import.meta.dirname, "../resources");

/** The mark's strokes in its own 16 x 16 box, exactly as in Logo.tsx. */
const MARK = `
  <path d="M2.5 13.5 13.5 2.5"/>
  <path d="M5 11c-.6-4.4 2.6-7.8 8.5-8.5"/>
  <path d="M5 11c4.4.6 7.8-2.6 8.5-8.5"/>`;
const PANEL = "#151515";
const INK = "#ecebe8";

/**
 * A rounded tile with the mark centred. `inset` is the empty border (macOS icons leave about
 * 10%), `mark` the share of the tile the 16-unit mark box takes.
 */
function tile(inset: number, radius: number, mark: number): string {
  const size = 1024 - 2 * inset;
  const box = size * mark;
  const offset = inset + (size - box) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <rect x="${inset}" y="${inset}" width="${size}" height="${size}" rx="${radius}" fill="${PANEL}"/>
  <g transform="translate(${offset} ${offset}) scale(${box / 16})" fill="none" stroke="${INK}" stroke-width="1.5" stroke-linecap="round">${MARK}
  </g>
</svg>`;
}

/** Windows and Linux: a tile that nearly fills the square. Small sizes use a tighter mark. */
const LARGE = tile(48, 200, 0.62);
const SMALL = tile(0, 160, 0.9);
/** macOS: the system's icon grid (an 824 px tile in 1024). */
const MAC = tile(100, 185, 0.62);

function png(svg: string, size: number): Buffer {
  return Buffer.from(new Resvg(svg, { fitTo: { mode: "width", value: size } }).render().asPng());
}

/** An .ico holding PNG images, which Windows has read since Vista. */
function ico(images: ReadonlyArray<{ size: number; data: Buffer }>): Buffer {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, data }, index) => {
    const entry = 6 + 16 * index;
    header.writeUInt8(size >= 256 ? 0 : size, entry);
    header.writeUInt8(size >= 256 ? 0 : size, entry + 1);
    header.writeUInt8(0, entry + 2);
    header.writeUInt8(0, entry + 3);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(data.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...images.map((image) => image.data)]);
}

/** An .icns with PNG payloads for every size macOS asks for. */
function icns(entries: ReadonlyArray<{ type: string; data: Buffer }>): Buffer {
  const chunks = entries.map(({ type, data }) => {
    const head = Buffer.alloc(8);
    head.write(type, 0, "ascii");
    head.writeUInt32BE(data.length + 8, 4);
    return Buffer.concat([head, data]);
  });
  const body = Buffer.concat(chunks);
  const head = Buffer.alloc(8);
  head.write("icns", 0, "ascii");
  head.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([head, body]);
}

writeFileSync(join(OUT, "icon.svg"), `${LARGE}\n`);
writeFileSync(join(OUT, "icon.png"), png(LARGE, 1024));
writeFileSync(
  join(OUT, "icon.ico"),
  ico([16, 20, 24, 32, 40, 48, 64, 128, 256].map((size) => ({ size, data: png(size <= 48 ? SMALL : LARGE, size) }))),
);
const macTypes: ReadonlyArray<[string, number]> = [
  ["icp4", 16],
  ["icp5", 32],
  ["icp6", 64],
  ["ic07", 128],
  ["ic08", 256],
  ["ic09", 512],
  ["ic10", 1024],
  ["ic11", 32],
  ["ic12", 64],
  ["ic13", 256],
  ["ic14", 512],
];
writeFileSync(join(OUT, "icon.icns"), icns(macTypes.map(([type, size]) => ({ type, data: png(MAC, size) }))));
console.log(`Wrote icon.svg, icon.png, icon.ico and icon.icns to ${OUT}`);
