import { randomUUID } from "node:crypto";
import { z } from "zod";
import { motifs, same, type DrawAction, type Job, type Proof, type Sheet } from "../../shared/paper/model";
import type { ToolDefinition } from "../../main/services/pi-sdk";
import { layer } from "../../main/services/paper/schema";

const receipt = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value) }],
  details: {},
});

const proposedPart = z
  .object({
    kind: z.enum(motifs).exclude(["group", "photo"]),
    label: z.string().optional(),
    x: z.number().nonnegative(),
    y: z.number().nonnegative(),
    w: z.number().positive(),
    h: z.number().positive(),
    angle: z.number().optional(),
    alpha: z.number().min(0).max(1).optional(),
    color: z.string().optional(),
    ink: z.string().optional(),
    accent: z.string().optional(),
    text: z.string().optional(),
    size: z.number().positive().optional(),
    weight: z.number().nonnegative().optional(),
    amount: z.number().min(0).max(1).optional(),
    path: z.string().optional(),
  })
  .strict()
  .refine((p) => p.x + p.w <= 1000 && p.y + p.h <= 1000, "部件边界超出 0–1000 的局部坐标。");
const draw = z
  .object({
    index: z.number().int().nonnegative(),
    parts: z.array(proposedPart).min(1),
  })
  .strict();

/** Only the geometry and explicitly selected writing are sent to the creative
 * session. Coordinates are unit-square values, clipped to the approved frame. */
export function journalTools(sheet: Sheet, data: DrawAction, previous: Job | undefined, guard: () => void) {
  const proofs = new Map<number, Proof>();
  const marks = data.marks.map((mark, index) => {
    const original = sheet.layers.find((item) => item.id === mark.target);
    if (
      !sheet.annotations.some((a) => same(a, mark)) ||
      !mark.message.trim() ||
      (mark.target && (!original || original.locked))
    )
      throw new Error("手账留言或目标已变化，请重新选择。");
    const last = previous?.proofs?.find((p) => p.mark.id === mark.id);
    return {
      index,
      message: mark.message,
      rect: [mark.x, mark.y, mark.w, mark.h],
      aspect: mark.w / mark.h,
      sketch: mark.trace,
      previous: last?.layers.map(({ id: _id, seed: _seed, size, ...part }) => ({
        ...part,
        size: size === undefined ? undefined : (size * 1000) / part.h,
      })),
      original: original && {
        kind: original.kind,
        color: original.color,
        ink: original.ink,
        angle: original.angle,
        text: data.shareWords ? original.text : undefined,
      },
    };
  });
  const prompt = JSON.stringify({
    page: { width: sheet.width, height: sheet.height, paper: sheet.paper, color: sheet.color },
    objects: sheet.layers.map(({ x, y, w, h, angle, kind, color, text }) => ({
      x,
      y,
      w,
      h,
      angle,
      kind,
      color,
      text: data.shareWords ? text : undefined,
    })),
    requests: marks,
  });
  const tool: ToolDefinition = {
    name: "journal_propose",
    label: "绘制手账候选",
    executionMode: "sequential",
    description:
      "给一条留言提交一组可单独编辑的画面部件。index 用 requests 的编号。parts 从后向前叠放，整组以留言框为局部画布，左上为 (0,0)，右下为 (1000,1000)。每个部件的 x,y 是左上角，w,h 是宽高。path 部件在自己的 0–1000 坐标中用 SVG 路径，weight 为留言框 0–1000 坐标中的线宽，通常 1–4，纯填色用 0。color、ink、accent 是六位十六进制填充、线条、点缀色，alpha 和 amount（如雨量）取 0 到 1。文字颜色用 ink。text 用于文字、车票、便条、日期章。size 为部件高度的千分比，previous 与提交同单位。angle 是角度。label 是部件的简短名称。提交仅生成试贴候选；再次提交同一编号会更新这组候选。返回已收到的编号。",
    parameters: z.toJSONSchema(draw, { target: "draft-7" }) as ToolDefinition["parameters"],
    async execute(_id, raw, signal) {
      signal?.throwIfAborted();
      guard();
      const { index, parts } = draw.parse(raw);
      const mark = data.marks[index];
      if (!mark) throw new Error("没有对应的留言编号。");
      const original = sheet.layers.find((item) => item.id === mark.target);
      const prior = previous?.proofs?.find((p) => p.mark.id === mark.id)?.layers;
      const layers = parts.map((item, position) =>
        layer.parse({
          ...item,
          ink: item.kind === "text" ? item.ink ?? item.color : item.ink,
          id: randomUUID(),
          seed: prior?.[position]?.kind === item.kind && prior[position].label === item.label
            ? prior[position].seed : Math.floor(Math.random() * 1e6),
          size: item.size === undefined ? undefined : (item.size * item.h) / 1000,
        }),
      );
      proofs.set(index, { mark, layers, original });
      const thick = parts.flatMap((p, i) =>
        (p.weight ?? 0) >= Math.min(p.w, p.h) ? [p.label ?? i] : [],
      );
      return receipt({
        received: [...proofs.keys()],
        ...(thick.length ? { warning: "下列部件描边不小于短边，可能遮住内部细节。weight 使用整幅留言框坐标。", parts: thick } : {}),
      });
    },
  };
  return { tool, prompt, proofs };
}
