import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const file = (filename: string) => readFileSync(filename);
function icoFrames(buffer: Buffer) {
  expect(buffer.readUInt32LE(0)).toBe(0x00010000); // reserved + ICO type
  return Array.from({ length: buffer.readUInt16LE(4) }, (_, index) => {
    const entry = 6 + 16 * index;
    const width = buffer[entry] || 256;
    const height = buffer[entry + 1] || 256;
    const offset = buffer.readUInt32LE(entry + 12);
    const bytes = buffer.readUInt32LE(entry + 8);
    expect(buffer.readUInt32LE(offset)).toBe(40); // BITMAPINFOHEADER, not a PNG frame
    expect(buffer.readInt32LE(offset + 4)).toBe(width);
    expect(buffer.readInt32LE(offset + 8)).toBe(2 * height); // XOR + monochrome AND mask
    expect(bytes).toBe(40 + width * height * 4 + Math.ceil(width / 32) * 4 * height);
    return [width, height, buffer.readUInt16LE(entry + 6)];
  });
}

function platePixel(buffer: Buffer) {
  const size=256;
  const frames=buffer.readUInt16LE(4);
  const entry=Array.from({length:frames},(_,i)=>6+16*i).find(offset=>buffer[offset]===0&&buffer[offset+1]===0);
  if(entry===undefined)throw new Error("No 256px ICO frame");
  const offset=buffer.readUInt32LE(entry+12)+40;
  // A point inside the rounded plate and above the M glyph.
  return Array.from(buffer.subarray(offset+((size-1-24)*size+128)*4,offset+((size-1-24)*size+128)*4+4));
}
it("ships light defaults and independent dark/legacy variants in the native formats", () => {
  const legacy = "resources/legacy-app-icon/";
  for (const theme of ["dark", "light"]) {
    const head = (source: string) => Array.from(file(source).subarray(12, 29)); // IHDR, width/height, channel info
    expect(head(legacy + "legacy-" + theme + ".png")).toEqual(head("assets/appicon-" + theme + ".png"));
    expect(file(legacy + "legacy-" + theme + ".png")).not.toEqual(file("assets/appicon-" + theme + ".png"));
  }
  const frames=icoFrames(file("assets/icon.ico"));
  for(const variant of ["assets/icon-dark.ico",legacy+"EasyMint-icon-legacy.ico",legacy+"EasyMint-icon-legacy-light.ico"])
    expect(icoFrames(file(variant))).toEqual(frames);
  expect(platePixel(file("assets/icon.ico"))).toEqual([255,255,255,255]);
  expect(platePixel(file("assets/icon-dark.ico"))).toEqual([0,0,0,255]);
  const { build } = JSON.parse(file("package.json").toString());
  expect(build.win.icon).toBe("assets/icon.ico");
  expect(build.icon).toBe("assets/icon.icns");
  expect(build.win.extraResources).toContainEqual({ from: "assets/icon.ico", to: "EasyMint-icon-v3.ico" });
  expect(build.win.extraResources).toContainEqual({from:"assets/icon-dark.ico",to:"EasyMint-icon-v3-dark.ico"});
  for(const name of ["EasyMint-icon-legacy.ico","EasyMint-icon-legacy-light.ico"])
    expect(build.win.extraResources).toContainEqual({from:legacy+name,to:"legacy-app-icon/"+name});
  expect(build.linux.icon).toBe("assets/icon.png");
  expect(build.linux.extraResources).toContainEqual({from:"assets/icon-dark.png",to:"icon-dark.png"});
});
