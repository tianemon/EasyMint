import { petAvatar } from "@shared/mibo-pet";

// Match the selected character using the same mapping as the renderer.
export async function petPreviewAsset(style) {
  const file = petAvatar(style);
  const res = await fetch("./mibo-pet/" + file + ".glb");
  if (!res.ok) throw Error("Missing demo avatar");
  return res.arrayBuffer();
}
