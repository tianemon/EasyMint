// Shared by the desktop and mobile settings forms. Never infer a key from an unlabeled token.
export type ScanLine = { text: string; confidence: number; x: number; y: number; width: number; height: number };
type Field = { key: string; secret: boolean };
const pairs = new Map([
  ["qq", ["appId", "appSecret"]], ["feishu", ["appId", "appSecret"]], ["lark", ["appId", "appSecret"]],
  ["dingtalk", ["clientId", "clientSecret"]], ["wecom", ["botId", "secret"]],
]);
const aliases = new Map([
  ["appId", /^(?:app\s*id|应用\s*id|应用标识)/i],
  ["appSecret", /^(?:app\s*secret|应用密钥)/i],
  ["clientId", /^(?:client\s*id|app\s*key|客户端\s*id)/i],
  ["clientSecret", /^(?:client\s*secret|app\s*secret|客户端密钥)/i],
  ["botId", /^(?:bot\s*id|(?:智能)?机器人\s*id)/i],
  ["secret", /^(?:secret|bot\s*secret|机器人密钥)/i],
]);
export function screenshotFields(id: string, fields: Field[]) {
  const keys = pairs.get(id);
  return keys?.filter((key, index) => fields.some(field => field.key === key && field.secret === (index === 1))) ?? [];
}
const trusted = (line: ScanLine) => Number.isFinite(line.confidence) && line.confidence >= 70 && line.confidence <= 100;
function validToken(value: string, id: string, secret: boolean) {
  if (/x{4}|\*|•|…|·/i.test(value)) return false;
  if (secret) return /^[A-Za-z0-9_-]{12,128}$/.test(value);
  if (id === "qq") return /^\d{5,20}$/.test(value);
  if (id === "feishu" || id === "lark") return /^cli_[a-zA-Z0-9]{6,40}$/.test(value);
  return /^[a-zA-Z0-9_-]{6,80}$/.test(value);
}
export function screenshotDraft(id: string, fields: Field[], lines: ScanLine[], current: Record<string, string>, clearing: string[]) {
  const keys = screenshotFields(id, fields);
  const patch: Record<string, string> = {};
  if (lines.length > 500) return patch;
  const normalize = (value: string) => value.trim().replace(/[\s]+(?:复制|copy)$/i, "").replace(/([\u3400-\u9fff])\s+(?=[\u3400-\u9fff])/g, "$1");
  for (const key of keys) {
    const label = new RegExp(aliases.get(key)!.source + "(?:\\s*[:：=]\\s*|\\s+|$)(.*)$", "i");
    const matches = lines.filter(line => label.test(normalize(line.text)));
    if (matches.length > 1) return {};
    const line = matches[0];
    if (!line || !trusted(line)) continue;
    let value = label.exec(normalize(line.text))![1]!;
    const secret = fields.find(field => field.key === key)!.secret;
    if (!value) {
      // A label split from its value is only safe with one nearby, aligned candidate.
      const near = lines.filter(other => {
        if (other === line) return false;
        const right = other.x - (line.x + line.width), below = other.y - (line.y + line.height);
        const unit = Math.max(line.height, other.height);
        return (Math.abs(other.y - line.y) <= unit * .5 && right >= -2 && right < 14 * unit) ||
          (below >= -2 && below < 1.5 * unit && Math.abs(other.x - line.x) < 2 * unit);
      });
      if (near.length !== 1 || !trusted(near[0]!)) continue;
      value = normalize(near[0]!.text);
    }
    if (!validToken(value, id, secret)) continue;
    // Do not mix a new credential with a different saved ID, or clobber typed edits.
    if (current[key]?.trim() && current[key]!.trim() !== value) return {};
    if (!current[key]?.trim() && !clearing.includes(key)) patch[key] = value;
  }
  return patch;
}
