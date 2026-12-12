"use strict";
// A fresh worker per operation; dependencies are resolved by the host, not user input.
// No external commands, paths, temporary XML, linked workbooks or formula evaluation.
const { parentPort, workerData: { deps, job, encoded, limits } } = require("node:worker_threads");
const Excel = require(deps.excel);
const Zip = require(deps.zip);
const { SaxesParser } = require(deps.sax);
class InputError extends Error {}
function assert(ok, message) { if (!ok) throw new InputError(message); }

// ExcelJS's streaming reader can spool an entire XML sheet to disk. Instead count
// actual inflated bytes here, then give its in-memory reader only validated parts.
async function checkedPackage(bytes) {
  const zip = await Zip.loadAsync(bytes);
  const parts = Object.values(zip.files);
  assert(parts.length <= 256, "工作簿组件过多");
  const safe = new Zip();
  let expanded = 0, cells = 0, sheets = 0, nodes = 0;
  for (const part of parts) {
    if (part.dir) continue;
    const key = part.name;
    assert(!/vbaProject|externalLinks|embeddings|\.bin$/i.test(key), "不支持宏、外部工作簿或嵌入对象");
    if (!/^(?:\[Content_Types\]\.xml|_rels\/\.rels|xl\/(?:workbook|styles|sharedStrings|worksheets\/sheet\d+)\.xml|xl\/_rels\/workbook\.xml\.rels)$/.test(key)) continue;
    assert(!part.unsafeOriginalName || part.unsafeOriginalName === key, "工作簿组件名称异常");
    if (key.startsWith("xl/worksheets/")) assert(++sheets <= 12, "工作表超过 12 张");
    const chunks = [];
    await new Promise((resolve, reject) => {
      const stream = part.nodeStream("nodebuffer");
      stream.on("error", reject).on("end", resolve).on("data", chunk => {
        expanded += chunk.length;
        if (expanded > limits.xmlBytes) {
          stream.pause();
          reject(new InputError("工作簿解压后超出处理上限"));
        } else chunks.push(chunk);
      });
    });
    const xml = Buffer.concat(chunks);
    const parser = new SaxesParser();
    parser.on("doctype", () => { throw new InputError("工作簿包含不支持的文档类型声明"); });
    parser.on("opentag", ({ name, attributes: a }) => {
      assert(++nodes < 350000, "工作簿结构过于复杂");
      if (name === "row") assert(+a.r <= limits.rows, "工作表超出行数上限");
      if (name === "c") {
        assert(++cells <= limits.cells, "工作簿单元格过多");
        const ref = /^([A-Z]{1,3})([1-9]\d*)$/.exec(a.r);
        assert(ref && +ref[2] <= limits.rows && [...ref[1]].reduce((n, letter) => n * 26 + letter.charCodeAt(0) - 64, 0) <= limits.columns, "超出工作表范围");
      }
      if (name === "sheet") assert(+a.sheetId > 0 && +a.sheetId <= 1024, "工作表编号异常");
      if (name === "Relationship") assert(a.TargetMode !== "External", "不支持外部工作簿");
      if (name === "mergeCell") throw new InputError("请先取消合并单元格，或提供明细表");
    });
    parser.write(new TextDecoder("utf-8", {fatal:true}).decode(xml)).close();
    safe.file(key, xml);
  }
  assert(sheets && safe.file("xl/workbook.xml") && safe.file("xl/_rels/workbook.xml.rels"), "没有可用的 XLSX 工作表");
  return safe.generateAsync({ type: "nodebuffer", compression: "STORE" });
}

function transform(rows, columns) {
  assert(rows.length > 0, "当前工作表没有数据");
  let [header, ...data] = rows;
  function index(col) {
    assert(col >= 1 && col <= columns, "请使用工作表内的列编号");
    return col - 1;
  }
  for (const filter of job.filters || []) {
    const i = index(filter.column), val = filter.value;
    data = data.filter(row => {
      const x = row[i];
      if (filter.op === "eq") return x === val;
      if (filter.op === "ne") return x !== val;
      if (filter.op === "contains") return typeof x === "string" && x.includes(val);
      if (x === null) return false;
      assert(typeof x === typeof val, "比较列的值类型不一致");
      return filter.op === "gt" ? x > val : filter.op === "gte" ? x >= val : filter.op === "lt" ? x < val : x <= val;
    });
  }
  if (job.sort) {
    const i = index(job.sort.column);
    data.sort((a, b) => {
      const x = a[i], y = b[i];
      if (x === y) return 0;
      if (x === null) return 1;
      if (y === null) return -1;
      assert(typeof x === typeof y, "排序列的值类型不一致");
      return (x < y ? -1 : 1) * (job.sort.descending ? -1 : 1);
    });
  }
  if (job.aggregate) {
    const keys = job.aggregate.by.map(index), groups = new Map();
    const i = job.aggregate.op === "sum" ? index(job.aggregate.column) : -1;
    for (const row of data) {
      const values = keys.map(k => row[k]), key = JSON.stringify(values);
      const group = groups.get(key) || { values, total: 0, correction: 0 };
      if (i < 0) group.total += 1;
      else if (row[i] !== null) {
        assert(typeof row[i] === "number", "求和列包含非数字，请检查原始数据");
        const delta = row[i] - group.correction, sum = group.total + delta;
        assert(Number.isFinite(sum), "求和结果超出范围");
        group.correction = sum - group.total - delta;
        group.total = sum;
      }
      groups.set(key, group);
    }
    return [[...keys.map(k => header[k]), job.aggregate.label], ...Array.from(groups.values(), g => [...g.values, g.total])];
  }
  if (job.select) {
    const ids = job.select.map(index);
    assert(new Set(ids).size === ids.length, "输出列不能重复");
    return [header, ...data].map(row => ids.map(i => row[i]));
  }
  return [header, ...data];
}

async function main() {
  if (job.action === "capabilities") return { available: true, engine:"exceljs", limits };
  const source = new Excel.Workbook();
  await source.xlsx.load(await checkedPackage(Buffer.from(encoded, "base64")), {ignoreNodes:["cols","conditionalFormatting","dataValidations","mergeCells","hyperlinks"]});
  const sheets = source.worksheets.map(ws => ({ name: ws.name, rows: ws.rowCount, columns: ws.columnCount }));
  const sheet = job.sheet ? source.getWorksheet(job.sheet) : source.worksheets[0];
  assert(sheet, "找不到这个工作表");
  const width = sheet.columnCount;
  assert(sheet.rowCount <= limits.rows && width <= limits.columns && sheet.rowCount * width <= limits.cells, "工作表范围过大");
  // A small shared-string table can represent gigabytes of repeated text.
  // Charge the expanded values before building previews, group keys or outputs.
  let cachedFormulas = 0, textBytes = 0;
  function scalar(cell) {
    let value = cell.value;
    if (cell.type === Excel.ValueType.Formula) {
      cachedFormulas++;
      value = cell.result;
      assert(value !== undefined && value !== null, "公式缺少缓存结果，请用表格软件重新计算并保存");
    }
    if (value === null || value === undefined) return null;
    if (value instanceof Date) return value.toISOString();
    if (typeof value === "object" && value.richText) value = value.richText.map(t => t.text).join("");
    if (typeof value === "string") {
      textBytes += Buffer.byteLength(value);
      assert(value.length <= 32767 && textBytes <= limits.textBytes, "工作表文本量超出处理上限");
    }
    assert(typeof value === "string" || typeof value === "boolean" || Number.isFinite(value), "存在错误值或不支持的单元格");
    return value;
  }
  const read = job.action === "read";
  const offset = read ? job.offset : 0, end = read ? Math.min(sheet.rowCount, offset + job.limit) : sheet.rowCount;
  const rows = [];
  for (let n = offset + 1; n <= end; n++) {
    const row = sheet.getRow(n);
    rows.push(Array.from({length:width}, (_, i) => scalar(row.getCell(i+1))));
  }
  if (read) {
    const page = {sheets, sheet:sheet.name, offset, rows, cachedFormulas, more: end < sheet.rowCount};
    while (Buffer.byteLength(JSON.stringify(page)) > 24576) {
      assert(rows.length > 1, "单行内容过长，无法安全预览");
      rows.pop(); page.more = true;
    }
    return page;
  }
  const result = transform(rows, width);
  const out = new Excel.Workbook(), ws = out.addWorksheet("结果");
  ws.addRows(result);
  ws.getRow(1).font = {bold:true};
  ws.views = [{state:"frozen", ySplit:1}];
  const bytes = await out.xlsx.writeBuffer();
  assert(bytes.length <= limits.fileBytes, "结果超出大小上限，请缩小数据范围");
  const verify = new Excel.Workbook();
  await verify.xlsx.load(await checkedPackage(bytes));
  const output = verify.worksheets[0];
  assert(output && output.rowCount === result.length && result.every((r,i) => r.every((v,j) => output.getRow(i+1).getCell(j+1).value === v)), "导出文件复核未通过");
  return {bytes, rows:result.length, columns:result[0].length, cachedFormulas};
}
main().then(value => parentPort.postMessage({value}), err => parentPort.postMessage({error:err instanceof InputError ? err.message : "无法解析或写入工作簿，请检查 XLSX 格式"}));
