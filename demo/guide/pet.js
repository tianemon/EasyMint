// Read only the two demonstration avatars shipped by this build.
export async function petPreviewAsset(style) {
  const file = style === "energy" ? "energy" : "maid";
  const res = await fetch("./mibo-pet/" + file + ".glb");
  if (!res.ok) throw Error("Missing demo avatar");
  return res.arrayBuffer();
}
