import { describe, expect, it } from "vitest";
import { maskSecrets } from "./secret-mask";

describe("maskSecrets", () => {
  it("保留普通授权链接和上游已遮盖的文本", () => {
    const url = "https://www.npmjs.com/login?next=/login/cli/9f3c2b";
    expect(maskSecrets(url)).toBe(url);
    const npmOut = "npm notice Log in on https://registry.npmjs.org/ ***";
    expect(maskSecrets(npmOut)).toBe(npmOut);
  });

  it("遮盖键值和连接串中的示例凭据", () => {
    expect(maskSecrets("api_key=abcd1234")).toBe("api_key=***");
    expect(maskSecrets("https://user:pass@registry.example.com/")).toBe("https://user:***@registry.example.com/");
  });
});
