import * as icons from "lucide-react";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import scenes from "./scenes.json" with { type: "json" };
import film from "./film/gufa.cjs";
export function catalog(html) {
  const ids = new Set();
  const groups = ["可互动", "静态展示"];
  const rows = groups.map((group, i) => {
    const id = i ? "reel-static" : "reel-interactive";
    const buttons = scenes
      .filter((s) => s.group === group)
      .map((s) => {
        if (
          ids.has(s.id) ||
          !/^[a-z]+$/.test(s.id) ||
          !icons[s.icon] ||
          !(s.duration > 0)
        )
          throw Error("Invalid scene " + s.id);
        ids.add(s.id);
        return renderToStaticMarkup(
          React.createElement(
            "button",
            {
              type: "button",
              "data-demo": s.id,
              "aria-controls": "demo-player",
              "aria-current": s.id === "window" ? "true" : undefined,
              "data-hint": s.hint,
              "data-duration": s.duration,
            },
            React.createElement(icons[s.icon], {
              size: 18,
              "aria-hidden": "true",
            }),
            React.createElement("span", null, s.label),
          ),
        );
      });
    return (
      '          <div class="reel-group" role="group" aria-labelledby="' +
      id +
      '">\n            <p id="' +
      id +
      '">' +
      group +
      "</p>\n            " +
      buttons.join("\n            ") +
      "\n          </div>"
    );
  });
  if (ids.size !== scenes.length) throw Error("Unknown demo group");
  const buttons = film.tracks.map(([start, , label]) => {
    const stamp = new Date(Math.round(start) * 1000)
      .toISOString()
      .slice(14, 19);
    return (
      "          " +
      renderToStaticMarkup(
        React.createElement(
          "button",
          { type: "button", "data-seek": start },
          React.createElement("time", { dateTime: "PT" + start + "S" }, stamp),
          label,
        ),
      )
    );
  });
  for (const [name, lines] of [
    ["catalog", rows],
    ["chapters", buttons],
  ]) {
    const open = "<!-- demo:" + name + " -->";
    const close = "<!-- /demo:" + name + " -->";
    const start = html.indexOf(open);
    const end = html.indexOf(close, start + open.length);
    if (start < 0 || end < 0) throw Error("Missing website block " + name);
    html =
      html.slice(0, start + open.length) +
      "\n" +
      lines.join("\n") +
      "\n          " +
      html.slice(end);
  }
  return html;
}
export { scenes };
