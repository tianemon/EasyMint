import { Check, ChevronDown, ChevronRight, CodeXml, Copy, Download, Ellipsis, Layers, Maximize2, X } from "lucide-react";
const shapes = {
  chevron: ChevronDown,
  close: X,
  collapse: ChevronRight,
  more: Ellipsis,
  expand: Maximize2,
  code: CodeXml,
  download: Download,
  copy: Copy,
  done: Check,
  collection: Layers,
};

export function AssetIcon({ name }: { name: keyof typeof shapes }) {
  const Glyph = shapes[name];
  return <Glyph size={16} aria-hidden="true" />;
}
