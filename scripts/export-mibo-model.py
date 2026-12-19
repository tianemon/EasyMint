# /// script
# requires-python = ">=3.13,<3.14"
# dependencies = ["bpy==5.3.1", "meshoptimizer==0.2.30a0", "numpy==2.3.5"]
# ///
"""Build a local MiBo avatar from the pinned Blender 5.3 source revision.
Usage: uv run scripts/export-mibo-model.py SOURCE_DIRECTORY NEW_OUTPUT.glb --avatar Maid [--mobile]
Never invoked by the desktop runtime, app build, or ordinary checkout.
"""

import argparse
import hashlib
import json
import struct
from pathlib import Path

import bpy
import meshoptimizer as mo
import numpy as np

# The geometry reduction, material selection and cloth correction depend on these revisions.
SOURCES = {
    "MiBo-Body.blend": "aeaa43c52136bd64837731697146f0ecd858d9880656613d51ab998fe26436bb",
    "MiBo-Builder.blend": "0d6449c876e588dcc1d04efde1ef30411fa1e97b7ecd716f62bf610cdefd66e6",
    "MiBo-Catgirl.blend": "fc5c7211a0de18407998eceadf6ea8509b7300e20edf03bb4ffdb85891391c3a",
    "MiBo-Energy.blend": "c3f4db3dea1f63c2044e2a5705f85c4f194b6aae233d85ce0fe22bcc4b6cde3a",
    "MiBo-Face.blend": "0c2902a5f92ef45e99ff28adf2a3c86e93e8fe7f5ab9e036e3ddea1ee5e396ce",
    "MiBo-Maid.blend": "1667f13e539daa657a3ac307d3e293101e072a4c6df13b1086527cc1e20b53bb",
    "MiBo-Overtime.blend": "9459af4490ee3ddbcf755a0bfdccb01ccaf4adccc397d630c6a233523e84ccd4",
    "MiBo-Teacher.blend": "07cb7b3a2e5df2f754a13f0734863802981eac1664ea0fae6b2a11309726945e",
}


def inspect_rig(source, avatar, mobile):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.preferences.filepaths.use_scripts_auto_execute = False
    bpy.ops.wm.open_mainfile(
        filepath=str(source / f"MiBo-{avatar}.blend"), load_ui=False, use_scripts=False
    )
    sc = bpy.context.scene
    rig = next(o for o in sc.objects if o.type == "ARMATURE")
    face = bpy.data.objects["MiBo · 表情控制"]
    meshes = [
        o
        for o in sc.objects
        if o.type == "MESH" and not o.hide_render and not o.hide_viewport
    ]
    A = np.array([[1, 0, 0], [0, 0, 1], [0, -1, 0]], dtype="f")

    def get(a, n, N, t="f"):
        r = np.empty(len(a) * N, dtype=t)
        a.foreach_get(n, r)
        return r.reshape(-1, N)

    for o in meshes:
        for m in o.modifiers:
            if m.type == "SUBSURF":
                m.show_viewport = False

    def now():
        bpy.context.view_layer.update()
        return bpy.context.evaluated_depsgraph_get()

    dg = now()

    def world(o):
        return np.array(o.matrix_world, dtype="f")[:3]

    def points(o, me):
        tr = world(o)
        return (get(me.vertices, "co", 3) @ tr[:, :3].T + tr[:, 3]) @ A.T

    bones = {
        b.name: {
            "parent": b.parent.name if b.parent else None,
            "pos": (A @ np.array(rig.matrix_world @ b.head)).tolist(),
        }
        for b in rig.pose.bones
    }
    assert len(bones) == 112 and all("原始动作 · 身体 · " + key in rig for key in ["招手", "点头致意"])
    blocks = []
    names = list(bones)
    for i, o in enumerate(meshes):
        e = o.evaluated_get(dg)
        me = e.data
        co = points(e, me)
        no = get(me.vertices, "normal", 3) @ np.linalg.inv(world(e)[:, :3]) @ A.T
        tri = get(me.loop_triangles, "vertices", 3, "I")
        gids = [names.index(v.name) if v.name in bones else -1 for v in o.vertex_groups]
        skin = np.zeros((len(co), 4), "B")
        wt = np.zeros((len(co), 4), "f")
        if len(gids) == 1 and gids[0] >= 0:
            skin[:, 0] = gids[0]
            wt[:, 0] = 1
        else:
            for j, v in enumerate(me.vertices):
                vg = sorted(
                    [(g.weight, gids[g.group]) for g in v.groups if gids[g.group] >= 0],
                    reverse=True,
                )
                for a, (w, k) in enumerate(vg[:4]):
                    skin[j, a] = k
                    wt[j, a] = w
        assert np.all(wt.sum(1) > 0), o.name
        wt /= wt.sum(1, keepdims=True)
        mat = o.material_slots[0].material
        res = {
            "name": o.name,
            "expression": mat.name.startswith("表情 · "),
            "hair": ("发" in mat.name or "丝绒" in mat.name or "发束衔接" in me.color_attributes),
            "cloth": any(g.name.startswith(("Hem", "Cloth.")) for g in o.vertex_groups),
            "co": co,
            "no": no,
            "tri": tri,
            "skin": skin,
            "wt": wt,
            "diffuse": list(mat.diffuse_color)[:3],
        }
        for a in me.color_attributes:
            col = get(a.data, "color", 4)[:, :3]
            if a.domain == "CORNER":
                cols = np.ones_like(co)
                cols[get(me.loops, "vertex_index", 1, "I")[:, 0]] = col
                col = cols
            if len(col) == len(co):
                res["c-" + a.name] = col
        if me.uv_layers.active:
            uv = np.zeros((len(co), 2), "f")
            uv[get(me.loops, "vertex_index", 1, "I")[:, 0]] = get(
                me.uv_layers.active.data, "uv", 2
            )
            res["uv"] = uv
        for nd in mat.node_tree.nodes:
            if (
                o.name == "鼻尖微光"
                and nd.type == "TEX_IMAGE"
                and nd.image is not None
                and nd.image.size[0]
                and "uv" in res
            ):
                im = nd.image
                w, h = im.size
                px = np.empty(w * h * 4, "f")
                im.pixels.foreach_get(px)
                col = px.reshape(h, w, 4)[
                    (uv[:, 1] * h).astype("i") % h, (uv[:, 0] * w).astype("i") % w, :3
                ]
                res["t-" + nd.image.name] = col
        blocks.append(res)
    for idx, name in [
        (4, "blink"),
        *([] if mobile else [(5, "winkL"), (6, "winkR")]),
        (1, "happy"),
        (2, "surprised"),
        (3, "sad"),
        (14, "open"),
        (10, "browL"),
        (11, "browR"),
        (8, "lookRight"),
        (9, "lookUp"),
    ]:
        key = next(k for k in face.keys() if k.startswith(f"{idx:02} · "))
        rest = face[key]
        face[key] = 1.0
        face.update_tag()
        dg = now()
        for i, o in enumerate(meshes):
            if not any(m.type == "NODES" for m in o.modifiers):
                continue
            e = o.evaluated_get(dg)
            co = points(e, e.data)
            old = blocks[i]["co"]
            assert co.shape == old.shape, f"Unexpected topology: {name} {i}"
            disp = co - old
            if np.max(np.abs(disp)) > 1e-6:
                blocks[i]["expr:" + name] = disp
        face[key] = rest
        face.update_tag()
    return bones, blocks


def encode(d, blocks, avatar, mobile):
    data = bytearray()
    V = []
    B = []
    M = []
    N = []

    def acc(x, typ, comp, norm=False, minmax=False, buf=True):
        x = np.asarray(
            x,
            dtype={5121: "u1", 5123: "<u2", 5125: "<u4", 5126: "<f4"}[comp],
            order="C",
        )
        assert np.isfinite(x).all()
        while len(data) % 4:
            data.append(0)
        b = {"buffer": 0, "byteOffset": len(data), "byteLength": x.nbytes}
        if buf:
            b["target"] = 34963 if typ == "SCALAR" else 34962
        a = {"bufferView": len(B), "componentType": comp, "count": len(x), "type": typ}
        if norm:
            a["normalized"] = True
        if minmax:
            a.update(min=x.min(0).tolist(), max=x.max(0).tolist())
        V.append(a)
        B.append(b)
        data.extend(x.tobytes())
        return len(V) - 1

    # World-aligned rest transforms; retain joint origins and hierarchy, not Blender axis rolls.
    bone = list(d)
    ip = []
    for i, (name, props) in enumerate(d.items()):
        parent = props["parent"]
        t = np.array(props["pos"])
        n = {
            "name": name,
            "translation": (t - (np.array(d[parent]["pos"]) if parent else 0)).tolist(),
        }
        ch = [bone.index(k) for k, v in d.items() if v["parent"] == name]
        if ch:
            n["children"] = ch
        N.append(n)
        m = np.eye(4)
        m[:3, 3] = -t
        ip.append(m.T)
    bind = acc(ip, "MAT4", 5126, buf=False)
    morph = [
        "blink",
        *([] if mobile else ["winkL", "winkR"]),
        "happy",
        "surprised",
        "sad",
        "open",
        "browL",
        "browR",
        "lookRight",
        "lookUp",
    ]
    groups = {avatar: [], "Expressions": []}
    original = 0

    for z in blocks:
        name = z["name"]
        # Keep glasses frames but omit transparent lens geometry in our single opaque material.
        if name.startswith("透明镜片"):
            continue
        co = np.ascontiguousarray(z["co"], dtype=np.float32)
        no = z["no"]
        no /= np.linalg.norm(no, axis=1)[:, None].clip(0.00001)
        assert np.isfinite(no).all()
        tri = z["tri"].flatten()
        orig = tri.shape[0] // 3
        original += orig
        grp = "Expressions" if z["expression"] else avatar
        ratio = 0.065 if z["expression"] else 0.09 if z["hair"] else 0.16
        if name == "颅骨与面颊":
            ratio = 0.70
        elif name.startswith("围裙 · 奶油棉布"):
            ratio = 0.34
        elif name.startswith(("虹膜玻璃体", "口型 ·")):
            ratio = 0.14
        elif name.startswith("共用 · 五指"):
            ratio = 0.66
        elif name.startswith(("发箍 · 玄色", "头冠 · 十二", "钟裙", "百褶裙")):
            ratio = 0.22
        if mobile:
            ratio *= 0.55 if z["expression"] else 0.34
        dst = np.zeros_like(tri)
        n = mo.simplify(
            dst,
            tri,
            co,
            target_index_count=max(120 if mobile else 240, int(orig * ratio) * 3),
            target_error=0.025,
        )
        ids, idx = np.unique(dst[:n], return_inverse=True)
        x, y, w = co.T
        diffuse = z["diffuse"]
        c = np.tile(np.array(diffuse), (len(co), 1))
        if grp == "Expressions":
            c = (
                z["c-调色_" + avatar.lower()]
                if "c-调色_" + avatar.lower() in z
                else z["c-曲面色"]
                if "c-曲面色" in z
                else z["c-口腔"]
            )
        if name == "颅骨与面颊":
            c = z["c-面部暖色"].copy() * 0.58 + np.array([0.99, 0.75, 0.56]) * 0.42
            flush = np.exp(
                -(
                    ((np.abs(x - 0.05) - 0.83) / 0.305) ** 2
                    + ((y - 6.505) / 0.19) ** 2
                    + ((w - 0.66) / 0.43) ** 2
                )
            )
            c = (
                c * (1 - flush[:, None] * 0.11)
                + np.array([1, 0.29, 0.22])[None, :] * flush[:, None] * 0.11
            )
        if name == "鼻尖微光":
            c = z["t-nose.png"]
        if z["hair"]:
            if "c-发束明暗" in z:
                c *= 0.65 + 0.35 * z["c-发束明暗"].clip(0.6, 1.35)
            if "uv" in z:
                u, v = z["uv"].T
                c *= (
                    1
                    + 0.045 * np.sin(9 * u + 1.5 * v)
                    + 0.042 * np.sin(44 * u + 0.85 * np.sin(7 * v))
                    + 0.026 * np.cos(63 * u + 3 * v)
                )[:, None]
            c *= (
                0.91
                + 0.09 * np.clip((y - 6.12) / 1.8, 0, 1)
                + 0.04 * np.sin(5.4 * x + 2 * w)
            )[:, None]
        if not z["expression"]:
            # geometric form and subtle contact darkening.
            shade = 0.96 + 0.035 * no[:, 1] + 0.025 * no[:, 2]
            if name == "颅骨与面颊":
                shade *= 1 - 0.11 * np.clip((y - 7.3) / 0.5, 0, 1)
            if name.startswith("腿部."):
                shade *= 1 - 0.23 * np.clip((y - 1.65) / 0.65, 0, 1)
            if name.startswith(("女仆裙", "双翻领")):
                shade *= 1 - 0.15 * np.clip((y - 5.28) / 0.6, 0, 1)
            if name.startswith(("钟裙", "百褶裙")):
                shade *= 1 - 0.22 * np.exp(-(((y - 4.1) / 0.24) ** 2))
            c *= shade[:, None]
        s = z["skin"][ids]
        wt = z["wt"][ids]
        w8 = np.rint(wt * 255).astype("i")
        w8[:, 0] += 255 - w8.sum(1)
        assert w8.min() >= 0 and w8.max() <= 255
        s[w8 == 0] = 0
        c4 = np.c_[np.rint(c[ids].clip(0, 1) * 65535), 65535 * np.ones(len(ids))]
        arr = {"co": co[ids], "no": no[ids], "c": c4, "s": s, "w": w8, "i": idx}
        # Hand-tuned for a 1.37 rad thigh pivot; skirt and apron need a shared corrective.
        if grp == avatar:
            seat = np.zeros_like(co)
            if z["cloth"]:
                f = np.clip((w + 0.25) / 0.74, 0, 1)
                f = f * f * (3.0 - 2.0 * f)
                drop = np.clip(4.24 - y, 0, None)
                tilt = np.clip(drop / 0.24, 0, 1)
                seat[:, 1] = drop * 0.36 * (1.0 - f) + f * (
                    drop * 0.77
                    - 1.15 * np.maximum(0, drop - 1.32) ** 1.6
                    + 0.38 * tilt * (w - (0.616 + 0.34 * drop))
                )
                seat[:, 2] = drop * 0.55 * f + drop * 0.15 * (1 - f)
                seat[:, 0] = -0.067 * drop * x
            arr["sit"] = seat[ids]
        if grp == "Expressions":
            for k in morph:
                dx = z["expr:" + k][ids] if "expr:" + k in z else np.zeros_like(co[ids])
                arr[k] = dx
        groups[grp].append(arr)
    print("original triangles", original)
    for part, arrs in groups.items():

        def v(k, arrs=arrs):
            return np.concatenate([x[k] for x in arrs])

        offset = 0
        for a in arrs:
            a["i"] += offset
            offset += len(a["co"])
        pts = v("co")
        ix = v("i")
        assert ix.max() < len(pts)
        print(
            part,
            "vertices",
            len(pts),
            "tris",
            len(ix) // 3,
            "bounds",
            pts.min(0),
            pts.max(0),
            "normal",
            np.min(np.linalg.norm(v("no"), axis=1)),
        )
        attrs = {
            "POSITION": acc(pts, "VEC3", 5126, minmax=True),
            "NORMAL": acc(v("no"), "VEC3", 5126),
            "COLOR_0": acc(v("c"), "VEC4", 5123, True),
            "JOINTS_0": acc(v("s"), "VEC4", 5121),
            "WEIGHTS_0": acc(v("w"), "VEC4", 5121, True),
        }
        prim = {
            "attributes": attrs,
            "indices": acc(ix, "SCALAR", 5123 if len(pts) < 65536 else 5125),
            "material": 0,
        }
        mesh = {"name": part, "primitives": [prim]}
        if part == "Expressions":
            prim["targets"] = [
                {"POSITION": acc(v(k), "VEC3", 5126, minmax=True)} for k in morph
            ]
            mesh["weights"] = [0] * len(morph)
            mesh["extras"] = {"targetNames": morph}
        if part == avatar and v("sit").any():
            prim["targets"] = [{"POSITION": acc(v("sit"), "VEC3", 5126, minmax=True)}]
            mesh["weights"] = [0]
            mesh["extras"] = {"targetNames": ["sit"]}
        N.append({"mesh": len(M), "skin": 0, "name": part})
        M.append(mesh)
        mat = {
            "name": "MiBo studio",
            "pbrMetallicRoughness": {"metallicFactor": 0.0, "roughnessFactor": 0.93},
            "doubleSided": True,
        }
    doc = {
        "asset": {"version": "2.0", "generator": "MiBo avatar rig 2026-12-13"},
        "scene": 0,
        "scenes": [{"nodes": [0, len(bone), len(bone) + 1]}],
        "nodes": N,
        "skins": [
            {
                "inverseBindMatrices": bind,
                "skeleton": 0,
                "joints": list(range(len(bone))),
            }
        ],
        "materials": [mat],
        "meshes": M,
        "accessors": V,
        "bufferViews": B,
        "buffers": [{"byteLength": len(data)}],
    }
    j = json.dumps(doc, separators=(",", ":"), allow_nan=False).encode()
    j += b" " * (-len(j) % 4)
    data += b"\0" * (-len(data) % 4)
    glb = (
        struct.pack("<4sIIII", b"glTF", 2, 28 + len(j) + len(data), len(j), 0x4E4F534A)
        + j
        + struct.pack("<II", len(data), 0x004E4942)
        + data
    )
    print("bytes", len(glb))
    return glb


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--avatar", choices=["Maid", "Energy", "Teacher", "Catgirl", "Overtime", "Builder"], default="Maid")
    parser.add_argument("--mobile", action="store_true", help="Compact geometry for low-resolution mobile surfaces")
    args = parser.parse_args()
    if args.output.exists() or args.output.suffix.lower() != ".glb":
        parser.error("Use a new .glb path. Existing files are never overwritten.")
    for name in ["MiBo-Body.blend", "MiBo-Face.blend", f"MiBo-{args.avatar}.blend"]:
        expected = SOURCES[name]
        if hashlib.sha256((args.source / name).read_bytes()).hexdigest() != expected:
            parser.error(
                f"Unexpected {name} revision; verify mesh order before adapting the exporter."
            )
    output = encode(*inspect_rig(args.source.resolve(), args.avatar, args.mobile), args.avatar, args.mobile)
    with args.output.open("xb") as f:
        f.write(output)
    print("SHA256", hashlib.sha256(output).hexdigest())


if __name__ == "__main__":
    main()
