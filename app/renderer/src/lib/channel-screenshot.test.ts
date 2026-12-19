import { it, expect } from "vitest";
import { screenshotDraft, screenshotFields } from "./channel-screenshot";

const fields = [{ key: "appId", secret: false }, { key: "appSecret", secret: true }];
const line = (text: string, confidence = 90, y = 0) => ({ text, x: 1, y, width: 130, height: 20, confidence });

it("accepts known fields with a clear label and a single same-line or adjacent value", () => {
  expect(screenshotDraft("qq", fields, [
    line("App ID: 123456789"), line("App Secret", 92, 74), line("Demo9Abc5678Xyz", 94, 103),
  ], {}, [])).toEqual({ appId: "123456789", appSecret: "Demo9Abc5678Xyz" });
  expect(screenshotDraft("feishu", fields, [line("应用 ID：cli_demo1234")], {}, [])).toEqual({ appId: "cli_demo1234" });
});

it("never guesses through a mask, duplicate label, low confidence, unsupported schema or conflicting draft", () => {
  expect(screenshotFields("weixin", fields)).toEqual([]);
  expect(screenshotFields("qq", [{ key: "appSecret", secret: false }])).toEqual([]);
  for (const rows of [[line("App ID 123456789", 53)], [line("App Secret: ******someMore")],
    [line("App Secret xxXXXXXXXXXX"), line("App ID: 1234567"), line("App ID: 123456789")],
    [line("App Secret"), line("Demo9Abc5678Xyz", 85, 130)], [line("Demo9Abc5678Xyz")]]) {
    expect(screenshotDraft("qq", fields, rows, {}, [])).toEqual({});
  }
  const lines = [line("App ID: 1234567"), line("App Secret: Demo9Abc5678Xyz")];
  expect(screenshotDraft("qq", fields, lines, { appId: "7654321" }, [])).toEqual({});
  expect(screenshotDraft("qq", fields, lines, { appSecret: "editing" }, [])).toEqual({});
  expect(screenshotDraft("qq", fields, lines, {}, ["appSecret"])).toEqual({ appId: "1234567" });
});
