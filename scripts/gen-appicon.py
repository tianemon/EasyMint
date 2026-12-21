#!/usr/bin/env python3
"""从白底和黑底 M 标志生成 EasyMint 应用图标，不处理 Mint 头像。

默认生成桌面 PNG/ICO 与 PWA 母图；--icns 同时生成 macOS 包内和 DMG 卷图标。
--mobile 指定同级 EasyMintMobile 仓库，额外同步手机桌面图标素材。
依赖：rsvg-convert、Pillow；--icns 还需要 sips、iconutil。
"""
import argparse
import shutil
import struct
import subprocess
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SIZE = 1024
DOCK_INSET = 0.805
DESKTOP_INSET = 0.98
BRAND = ROOT / "assets/icon"
DARK_SOURCE = BRAND / "M-图标-黑底.svg"
LIGHT_SOURCE = BRAND / "M-图标-白底.svg"
SVG_NS = "http://www.w3.org/2000/svg"
# Windows 图标尺寸档位：含系统常用档 16/20/24/32/40/48/64/96/128/256——缺失的档位由系统从最近档缩放，
# 小档缩放出来的圆角会被抹平（桌面快捷方式在某几档看着是直角）；256 是 Explorer「大图标」与任务栏的必需档
ICO_SIZES = [(16, 16), (20, 20), (24, 24), (32, 32), (40, 40), (48, 48), (64, 64), (96, 96), (128, 128), (256, 256)]
# icns 里各表示尺寸 → iconset 文件名（iconutil 要求固定命名）
ICNS_REPS = [
    (16, "icon_16x16.png"), (32, "icon_16x16@2x.png"),
    (32, "icon_32x32.png"), (64, "icon_32x32@2x.png"),
    (128, "icon_128x128.png"), (256, "icon_128x128@2x.png"),
    (256, "icon_256x256.png"), (512, "icon_256x256@2x.png"),
    (512, "icon_512x512.png"), (1024, "icon_512x512@2x.png"),
]

def render(svg: Path, out: Path) -> Image.Image:
    subprocess.run(
        ["rsvg-convert", "-w", str(SIZE), "-h", str(SIZE), "-o", str(out), str(svg)],
        check=True,
    )
    with Image.open(out) as source:
        return source.convert("RGBA")


def inset_art(image: Image.Image, ratio: float) -> Image.Image:
    width = round(SIZE * ratio)
    resized = image.resize((width, width), Image.Resampling.LANCZOS)
    canvas = Image.new("RGBA", (SIZE, SIZE))
    offset = (SIZE - width) // 2
    canvas.paste(resized, (offset, offset))
    return canvas


def read_artwork(source: Path) -> ET.ElementTree:
    ET.register_namespace("", SVG_NS)
    tree = ET.parse(source)
    svg = tree.getroot()
    # 白底定稿的黑色满版矩形是预览衬底，保留源文件，生成透明图标时排除。
    if source == LIGHT_SOURCE and svg[0].tag == f"{{{SVG_NS}}}rect":
        x, y, width, height = svg.attrib["viewBox"].split()
        rect = svg[0].attrib
        if (rect.get("x", "0"), rect.get("y", "0"), rect.get("width"),
            rect.get("height"), rect.get("fill")) != (x, y, width, height, "#000"):
            raise ValueError("未识别的白底预览衬底")
        svg.remove(svg[0])
    return tree


def square_master(source: Path, work: Path) -> Image.Image:
    # 包内 macOS、iOS 和 PWA 由系统裁圆角；只替换 SVG 的底板，不动 M 的路径。
    tree = read_artwork(source)
    svg = tree.getroot()
    base = svg[0]
    if base.tag != f"{{{SVG_NS}}}path" or base.get("fill") not in ("#000", "#000000", "#fff", "#ffffff"):
        raise ValueError("源图标首层不是白色或黑色底板")
    x, y, width, height = svg.attrib["viewBox"].split()
    svg.remove(base)
    svg.insert(0, ET.Element(f"{{{SVG_NS}}}rect", x=x, y=y, width=width, height=height, fill=base.attrib["fill"]))
    flat_svg = work / "square.svg"
    tree.write(flat_svg, encoding="utf-8")
    return render(flat_svg, work / "square.png")


def write_ico(im: Image.Image, sizes: list[tuple[int, int]], out: Path) -> None:
    """写标准 ICO：每帧 32bpp BMP（BITMAPINFOHEADER 高字段 = 2×H）+ AND 掩码（1 = 透明）。

    不用 Pillow 的 ICO 保存：它默认写 PNG 帧，`bitmap_format="bmp"` 时又省略 AND 掩码——
    这两种"半标准"结构会让 electron-builder 给 exe 注入图标资源那一步出问题，表现为
    「程序本体图标异常（方角）、而 NSIS 编译的卸载程序图标正常」（用户实测分叉）。
    """
    frames: list[bytes] = []
    for w, _h in sizes:
        px = im.resize((w, w), Image.LANCZOS)
        xor = bytearray()
        row_bytes = ((w + 31) // 32) * 4
        mask = bytearray(row_bytes * w)
        for y in range(w - 1, -1, -1):          # BMP 自下而上
            for x in range(w):
                r, g, b, a = px.getpixel((x, y))
                xor += bytes((b, g, r, a))
                if a <= 127:                     # 透明 → AND 掩码该位置 1
                    mask[(w - 1 - y) * row_bytes + (x >> 3)] |= 0x80 >> (x & 7)
        hdr = struct.pack("<IiiHHIIiiII", 40, w, w * 2, 1, 32, 0, len(xor), 0, 0, 0, 0)
        frames.append(bytes(hdr) + bytes(xor) + bytes(mask))

    offset = 6 + 16 * len(frames)
    dirs, blobs = bytearray(), bytearray()
    for (w, _h), blob in zip(sizes, frames):
        dirs += struct.pack("<BBBBHHII", 0 if w >= 256 else w, 0 if w >= 256 else w, 0, 0, 1, 32, len(blob), offset)
        blobs += blob
        offset += len(blob)
    out.write_bytes(struct.pack("<HHH", 0, 1, len(frames)) + bytes(dirs) + bytes(blobs))


def build_icns(master: Path, dest: Path, work: Path) -> Path:
    """1024 母图 → icns（sips 出 iconset → iconutil 打包）。母图由调用方按目标口径先落盘。"""
    iconset = work / f"{dest.stem}.iconset"
    shutil.rmtree(iconset, ignore_errors=True)
    iconset.mkdir(parents=True)
    for size, name in ICNS_REPS:
        subprocess.run(
            ["sips", "-z", str(size), str(size), str(master), "--out", str(iconset / name)],
            check=True, stdout=subprocess.DEVNULL,
        )
    subprocess.run(["iconutil", "-c", "icns", str(iconset), "-o", str(dest)], check=True)
    return dest


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--icns", action="store_true")
    parser.add_argument("--mobile", type=Path, metavar="EASYMINT_MOBILE")
    args = parser.parse_args()

    with tempfile.TemporaryDirectory(prefix="easymint-appicon-") as tmp:
        work = Path(tmp)
        artwork = render(DARK_SOURCE, work / "artwork.png")
        flat = square_master(DARK_SOURCE, work)
        light_svg = work / "light.svg"
        read_artwork(LIGHT_SOURCE).write(light_svg, encoding="utf-8")
        light_artwork = render(light_svg, work / "light-artwork.png")
        light_dock = inset_art(light_artwork, DOCK_INSET)
        light_dock.save(ROOT / "assets/appicon-light.png", optimize=True)
        inset_art(artwork, DOCK_INSET).save(ROOT / "assets/appicon-dark.png", optimize=True)
        desktop = inset_art(light_artwork, DESKTOP_INSET)
        dark_desktop = inset_art(artwork, DESKTOP_INSET)
        desktop.save(ROOT / "assets/icon.png", optimize=True)
        dark_desktop.save(ROOT / "assets/icon-dark.png", optimize=True)
        write_ico(desktop, ICO_SIZES, ROOT / "assets/icon.ico")
        write_ico(dark_desktop, ICO_SIZES, ROOT / "assets/icon-dark.ico")
        flat.save(ROOT / "resources/em-mobile-web/assets/appicon.png", optimize=True)

        if args.icns:
            flat_path, dock_path = work / "mac.png", work / "volume.png"
            square_master(LIGHT_SOURCE, work).save(flat_path)
            light_dock.save(dock_path)
            build_icns(flat_path, ROOT / "assets/icon.icns", work)
            build_icns(dock_path, ROOT / "assets/icon-volume.icns", work)

        dark_desktop.resize((256, 256), Image.Resampling.LANCZOS).save(ROOT / "docs/assets/icon.png", optimize=True)

        if args.mobile:
            mobile = args.mobile
            inset_art(artwork, DOCK_INSET).save(mobile / "assets/brand/splash-logo.png", optimize=True)
            square_master(LIGHT_SOURCE, work).convert("RGB").save(mobile / "assets/brand/appicon.png", optimize=True)
            flat.convert("RGB").save(mobile / "assets/brand/appicon-dark.png", optimize=True)
            # 两种 Android 前景使用同一 M 的透明度。单色层同时供系统主题图标使用。
            mark = Image.new("RGBA", flat.size, "white")
            mark.putalpha(flat.convert("L"))
            inset_art(mark, 0.72).save(mobile / "assets/brand/appicon-adaptive-monochrome.png", optimize=True)
            black_mark = Image.new("RGBA", flat.size, "black")
            black_mark.putalpha(mark.getchannel("A"))
            inset_art(black_mark, 0.72).save(mobile / "assets/brand/appicon-adaptive-foreground.png", optimize=True)
            artwork.resize((64, 64), Image.Resampling.LANCZOS).save(mobile / "assets/favicon.png", optimize=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
