// Non-networked one-shot worker. All Tesseract filesystem writes target its in-memory WASM FS.
const { parentPort, workerData } = require("node:worker_threads");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { gunzipSync } = require("node:zlib");
const createCore = require("./tesseract-core-lstm.cjs");

async function recognize(png) {
  const read = name => readFileSync(join(__dirname, name));
  const core = await createCore({ wasmBinary: read("tesseract-core-lstm.wasm"), print() {}, printErr() {} });
  for (const name of ["eng", "chi_sim"]) {
    core.FS.writeFile("/" + name + ".traineddata", gunzipSync(read(name + ".traineddata.gz")));
  }
  const api = new core.TessBaseAPI();
  if (api.Init("/", "eng+chi_sim", 1) !== 0) throw new Error();
  core.FS.writeFile("/input", new Uint8Array(png));
  api.SetPageSegMode(6);
  if (api.SetImageFile() !== 0 || api.Recognize(null) !== 0) throw new Error();
  const rows = [];
  let row;
  for (const line of api.GetTSVText(0).split("\n")) {
    const cells = line.split("\t");
    if (cells[0] === "4") {
      row = { x: +cells[6], y: +cells[7], width: +cells[8], height: +cells[9], text: "", confidence: 100 };
      rows.push(row);
      if (rows.length > 500) throw new Error();
    } else if (row && cells[0] === "5") {
      row.text += (row.text ? " " : "") + cells[11];
      row.confidence = Math.min(row.confidence, +cells[10]);
    }
  }
  api.End();
  return rows;
}
recognize(workerData).then(rows => parentPort.postMessage(rows), () => parentPort.postMessage(null));
