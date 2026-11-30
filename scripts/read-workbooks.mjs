// Reads the Excel files listed in docs/mss-nk/workbooks.json into a compact JSON the Excel page draws
// like Excel itself: tabs, column widths, row heights, cell text as Excel shows it, bold / italic /
// colours / fills / alignment / wrap / borders, merged cells, frozen panes and the filter row.
// Paths in the list are relative to the workspace root (the folder that holds mss-nk and docs).
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, resolve } from "node:path";
import ExcelJS from "exceljs";
import JSZip from "jszip";

const colPx = (w) => Math.round((w ?? 8.43) * 7 + 5); // Excel column width (characters) → pixels
const rowPx = (h) => Math.round((h ?? 15) * (4 / 3)); // points → pixels
const rgb = (c) => {
  const a = c?.argb;
  return typeof a === "string" && a.length >= 6 ? `#${a.slice(-6)}` : undefined;
};

function cellRef(ref) {
  const m = /^([A-Z]+)(\d+)$/.exec(ref.replace(/\$/g, ""));
  if (!m) return null;
  let c = 0;
  for (const ch of m[1]) c = c * 26 + (ch.charCodeAt(0) - 64);
  return [Number(m[2]), c];
}
function range(ref) {
  if (!ref) return null;
  const [a, b] = String(ref).split(":");
  const p = cellRef(a);
  const q = cellRef(b ?? a);
  return p && q ? [p[0], p[1], q[0], q[1]] : null;
}

// Some writers keep a sheet's notes at xl/comments/commentN.xml with absolute links ("/xl/…"); exceljs
// reads notes only from xl/commentsN.xml and xl/drawings/<name>.vml with relative links. Move and
// relink them first. Also returns each sheet's dropdown rules (dataValidation type list).
async function prepare(path) {
  const zip = await JSZip.loadAsync(readFileSync(path));
  const notes = await readNotes(zip);
  const moved = {};
  let n = 0;
  for (const name of Object.keys(zip.files)) {
    const cm = /^xl\/comments\/(.+)\.xml$/.exec(name);
    if (cm) {
      n++;
      const to = `xl/comments${n}.xml`;
      zip.file(to, await zip.file(name).async("uint8array"));
      zip.remove(name);
      moved[`/${name}`] = `../comments${n}.xml`;
      moved[`../comments/${cm[1]}.xml`] = `../comments${n}.xml`;
    }
  }
  let v = 0;
  for (const name of Object.keys(zip.files)) {
    const vm = /^xl\/drawings\/(.+)\.vml$/.exec(name);
    if (vm && !/^vmlDrawing\d+$/.test(vm[1])) {
      v++;
      const to = `xl/drawings/vmlDrawing${100 + v}.vml`;
      zip.file(to, await zip.file(name).async("uint8array"));
      zip.remove(name);
      moved[`/${name}`] = `../drawings/vmlDrawing${100 + v}.vml`;
      moved[`../drawings/${vm[1]}.vml`] = `../drawings/vmlDrawing${100 + v}.vml`;
    }
  }
  for (const name of Object.keys(zip.files)) {
    if (/^xl\/worksheets\/_rels\/.*\.rels$/.test(name)) {
      let xml = await zip.file(name).async("string");
      xml = xml.replace(/Target="([^"]+)"/g, (all, t) => `Target="${moved[t] ?? t.replace(/^\/xl\//, "../")}"`);
      zip.file(name, xml);
    }
  }
  const ct = zip.file("[Content_Types].xml");
  if (ct) {
    let xml = await ct.async("string");
    for (const [from, to] of Object.entries(moved)) if (from.startsWith("/")) xml = xml.split(`PartName="${from}"`).join(`PartName="/xl/${to.replace("../", "")}"`);
    zip.file("[Content_Types].xml", xml);
  }
  const wbXml = await zip.file("xl/workbook.xml").async("string");
  const relXml = await zip.file("xl/_rels/workbook.xml.rels").async("string");
  const target = {};
  for (const m of relXml.matchAll(/<Relationship [^>]*>/g)) {
    const id = /Id="([^"]+)"/.exec(m[0])?.[1];
    const t = /Target="([^"]+)"/.exec(m[0])?.[1];
    if (id && t) target[id] = t.replace(/^\/?xl\//, "");
  }
  const rules = {};
  for (const m of wbXml.matchAll(/<sheet [^>]*>/g)) {
    const name = /name="([^"]+)"/.exec(m[0])?.[1];
    const rid = /r:id="([^"]+)"/.exec(m[0])?.[1];
    const file = zip.file(`xl/${target[rid]}`);
    if (!name || !file) continue;
    const xml = await file.async("string");
    rules[name.replace(/&amp;/g, "&")] = [...xml.matchAll(/<dataValidation ([^>]*)>([\s\S]*?)<\/dataValidation>/g)]
      .filter((v) => /type="list"/.test(v[1]))
      .map((v) => ({ sqref: /sqref="([^"]+)"/.exec(v[1])?.[1] ?? "", f: (/<formula1>([\s\S]*?)<\/formula1>/.exec(v[2])?.[1] ?? "").replace(/^=/, "") }));
  }
  return { buffer: await zip.generateAsync({ type: "nodebuffer" }), rules, notes };
}

const unxml = (t) => t.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#10;/g, "\n").replace(/&amp;/g, "&");

// Each sheet's notes (Excel "comments") straight from the file: { sheetName: [[row, col, text]] }.
async function readNotes(zip) {
  const wbXml = await zip.file("xl/workbook.xml").async("string");
  const relXml = await zip.file("xl/_rels/workbook.xml.rels").async("string");
  const target = {};
  for (const m of relXml.matchAll(/<Relationship [^>]*>/g)) {
    const id = /Id="([^"]+)"/.exec(m[0])?.[1];
    const t = /Target="([^"]+)"/.exec(m[0])?.[1];
    if (id && t) target[id] = t.replace(/^\/?xl\//, "");
  }
  const out = {};
  for (const m of wbXml.matchAll(/<sheet [^>]*>/g)) {
    const name = unxml(/name="([^"]+)"/.exec(m[0])?.[1] ?? "");
    const file = target[/r:id="([^"]+)"/.exec(m[0])?.[1]];
    if (!file) continue;
    const rels = zip.file(`xl/${file.replace(/([^/]+)$/, "_rels/$1.rels")}`);
    if (!rels) continue;
    const relsXml = await rels.async("string");
    const rel = [...relsXml.matchAll(/<Relationship [^>]*>/g)].map((x) => x[0]).find((x) => /relationships\/comments"/.test(x));
    const t = rel && /Target="([^"]+)"/.exec(rel)?.[1];
    if (!t) continue;
    const at = t.startsWith("/") ? t.slice(1) : `xl/${file.replace(/[^/]+$/, "")}${t}`.replace(/[^/]+\/\.\.\//g, "");
    const cx = zip.file(at);
    if (!cx) continue;
    const xml = await cx.async("string");
    out[name] = [...xml.matchAll(/<comment ref="([A-Z]+\d+)"[^>]*>([\s\S]*?)<\/comment>/g)]
      .map((c) => {
        const rc = cellRef(c[1]);
        const text = [...c[2].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((x) => unxml(x[1])).join("").trim();
        return rc && text ? [rc[0], rc[1], text] : null;
      })
      .filter(Boolean);
  }
  return out;
}

async function readOne(path, title) {
  const wb = new ExcelJS.Workbook();
  const { buffer, rules, notes: fileNotes } = await prepare(path);
  await wb.xlsx.load(buffer);
  // A dropdown's options: a literal list "a,b,c" or a range like Lists!$A$2:$A$13 (blank cells left out).
  const options = (f, here) => {
    const lit = /^"(.*)"$/.exec(f);
    if (lit) return lit[1].split(",").map((x) => x.trim()).filter(Boolean);
    const m = /^(?:'?([^'!]+)'?!)?(.+)$/.exec(f);
    const ws = m?.[1] ? wb.getWorksheet(m[1]) : here;
    const rg = range(m?.[2] ?? "");
    if (!ws || !rg) return [];
    const out = [];
    for (let r = rg[0]; r <= rg[2]; r++) for (let c = rg[1]; c <= rg[3]; c++) {
      const t = ws.getCell(r, c).text;
      if (t !== "" && t != null) out.push(String(t));
    }
    return out;
  };
  const styles = [];
  const styleKey = new Map();
  const styleOf = (cell) => {
    const f = cell.font ?? {};
    const al = cell.alignment ?? {};
    const fill = cell.fill?.type === "pattern" && cell.fill.pattern === "solid" ? rgb(cell.fill.fgColor) : undefined;
    const bd = cell.border ?? {};
    const s = {
      b: f.bold ? 1 : undefined,
      i: f.italic ? 1 : undefined,
      u: f.underline ? 1 : undefined,
      sz: f.size && f.size !== 11 ? f.size : undefined,
      fc: rgb(f.color),
      bg: fill,
      ha: al.horizontal,
      va: al.vertical,
      wr: al.wrapText ? 1 : undefined,
      bt: bd.top?.style ? 1 : undefined,
      br: bd.right?.style ? 1 : undefined,
      bb: bd.bottom?.style ? 1 : undefined,
      bl: bd.left?.style ? 1 : undefined,
    };
    Object.keys(s).forEach((k) => s[k] === undefined && delete s[k]);
    const key = JSON.stringify(s);
    if (key === "{}") return -1;
    if (!styleKey.has(key)) {
      styleKey.set(key, styles.length);
      styles.push(s);
    }
    return styleKey.get(key);
  };

  const sheets = [];
  wb.eachSheet((ws) => {
    const rows = ws.rowCount;
    const cols = Math.max(ws.columnCount, 1);
    const colW = [];
    for (let c = 1; c <= cols; c++) {
      const col = ws.getColumn(c);
      colW.push(col.hidden ? 0 : colPx(col.width ?? ws.properties.defaultColWidth));
    }
    const defH = rowPx(ws.properties.defaultRowHeight);
    const rowH = {};
    const cells = [];
    const notes = [...(fileNotes[ws.name] ?? [])];
    const noted = new Set(notes.map((n) => `${n[0]}:${n[1]}`));
    ws.eachRow({ includeEmpty: true }, (row, r) => {
      if (row.hidden) rowH[r] = 0;
      else if (row.height) rowH[r] = rowPx(row.height);
      row.eachCell({ includeEmpty: true }, (cell, c) => {
        if (cell.isMerged && cell.master && cell.master.address !== cell.address) return;
        let text = "";
        try {
          text = cell.text ?? "";
        } catch {
          text = cell.value == null ? "" : String(cell.value);
        }
        const st = styleOf(cell);
        if (cell.note) {
          const n = typeof cell.note === "string" ? cell.note : (cell.note.texts ?? []).map((t) => t.text).join("");
          if (n.trim() && !noted.has(`${r}:${c}`)) notes.push([r, c, n.trim()]);
        }
        if (text !== "" || st >= 0) cells.push([r, c, text, st]);
      });
    });
    const merges = (ws.model.merges ?? []).map(range).filter(Boolean);
    const view = (ws.views ?? [])[0] ?? {};
    const frozen = view.state === "frozen" ? { r: view.ySplit ?? 0, c: view.xSplit ?? 0 } : { r: 0, c: 0 };
    const af = ws.autoFilter;
    const filter = af ? range(typeof af === "string" ? af : `${af.from?.address ?? af.from}:${af.to?.address ?? af.to}`) : null;
    const lists = (rules[ws.name] ?? []).flatMap((v) =>
      v.sqref.split(/\s+/).map(range).filter(Boolean).map((rg) => [rg, options(v.f, ws)]));
    sheets.push({ name: ws.name, tab: rgb(ws.properties.tabColor), rows, cols, colW, defH, rowH, cells, notes, merges, frozen, filter, lists });
  });
  return { title: title || basename(path, ".xlsx"), file: basename(path), updated: statSync(path).mtime.toISOString(), styles, sheets };
}

/** listPath: JSON array of { file, title }; file relative to workspaceRoot. Missing files are skipped. */
export async function readWorkbooks(listPath, workspaceRoot) {
  if (!existsSync(listPath)) return [];
  const list = JSON.parse(readFileSync(listPath, "utf8"));
  const out = [];
  for (const item of list) {
    const p = resolve(workspaceRoot, item.file);
    if (!existsSync(p)) {
      console.warn(`Excel file not found, skipped: ${p}`);
      continue;
    }
    out.push(await readOne(p, item.title));
  }
  return out;
}
