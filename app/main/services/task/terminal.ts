/** 判定所需的终态信号（全部由 executor 从会话事件里采集，本模块保持纯函数） */
export interface TerminalSignals {
  /** 主动停止（signal.aborted）——不是失败，上层另有中止通知 */
  aborted: boolean;
  /** 最后一条 assistant 消息的 stopReason（pi 语义：stop/toolUse/length/error/aborted） */
  lastStopReason?: string;
  /** stopReason === "error" 时模型/供应商给的原文 */
  lastErrorMessage?: string;
  /** 最后一条 assistant 是否带非空 text 块（= 终局总结） */
  hasFinalText: boolean;
  /** 委派时是否声明了 outputSchema */
  outputSchemaRequested: boolean;
  /** 子 Agent 实际调用 yield 的次数 */
  yieldCount: number;
}

export interface TerminalVerdict {
  /** 有值 ⇒ 判失败（formatDelegationResult 会渲染成「失败」而不是「完成」） */
  error?: string;
  /** 不判失败、但必须让上层看见的降级项（避免静默） */
  warning?: string;
}

export function judgeSubagentTerminal(s: TerminalSignals): TerminalVerdict {
  // 主动停止优先：用户/Mint 停的不算失败（否则会把「已中止」误报成「失败」）
  if (s.aborted || s.lastStopReason === "aborted") return {};

  if (s.lastStopReason === "error") {
    return { error: s.lastErrorMessage || "API 请求失败（可能额度用完或供应商不可用）" };
  }

  if (s.lastStopReason === "length") {
    return {
      error: "最后一轮因达到 max_tokens 而截断（stopReason=length）；已收到的内容仍保留。"
        + "请调高该模型的「最大输出」（设置 → 模型管理），或降低主会话的思考等级",
    };
  }

  if (s.lastStopReason === "toolUse") {
    return { error: "子 Agent 在工具调用后未收到模型终态（stopReason=toolUse）；已保存的工具结果仍可查阅。" };
  }

  // SDK 的正常 stop 不要求最后再写一段总结。
  if (s.lastStopReason !== "stop" && !s.hasFinalText && s.yieldCount === 0) {
    return { error: "未观察到子 Agent 的终态，请查看执行记录。" };
  }

  if (s.outputSchemaRequested && s.yieldCount === 0) {
    return { warning: "未按 outputSchema 调用 yield，结构化结果缺失" };
  }

  return s.hasFinalText || s.yieldCount > 0 ? {} : { warning: "子 Agent 已结束，没有单独的文字总结；如需核实产出，请查看工具执行记录。" };
}
