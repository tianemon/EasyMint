#!/usr/bin/env python3
"""Generate opt-in native application icon assets from the finalized Mint avatar stills."""
from io import BytesIO
from pathlib import Path
import runpy
import subprocess
import xml.etree.ElementTree as ET
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
toolchain = runpy.run_path(str(ROOT / "scripts/gen-appicon.py"))
target = ROOT / "resources/legacy-app-icon"
target.mkdir(parents=True, exist_ok=True)
ns = toolchain["SVG_NS"]
for theme in ("dark", "light"):
    svg = ET.parse(ROOT / f"assets/avatar/avatar-{theme}-blink.svg").getroot()
    for parent in svg.iter():
        for element in parent.findall(f"{{{ns}}}animate"):
            parent.remove(element)
    raster = subprocess.run(["rsvg-convert", "-w", "1024", "-h", "1024"],
                            input=ET.tostring(svg), capture_output=True, check=True).stdout
    with Image.open(BytesIO(raster)) as source:
        art = source.convert("RGBA")
    toolchain["inset_art"](art, toolchain["DOCK_INSET"]).save(target / f"legacy-{theme}.png", optimize=True)
    desktop = toolchain["inset_art"](art, toolchain["DESKTOP_INSET"])
    desktop.save(target / f"legacy-desktop-{theme}.png", optimize=True)
    # Preserve the previous dark ICO filename so installed shortcuts remain recognizable.
    name = "EasyMint-icon-legacy.ico" if theme == "dark" else "EasyMint-icon-legacy-light.ico"
    toolchain["write_ico"](desktop, toolchain["ICO_SIZES"], target / name)
