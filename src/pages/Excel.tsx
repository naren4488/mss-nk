import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { Plan } from "../types";
import { colName, inRange, type Workbook, type XSheet, type XStyle } from "../excel";
import "./excel.css";

const ROW_HEAD_W = 46; // the row-number column
const COL_HEAD_H = 22; // the A, B, C … row
const NUMBER = /^-?[\d,]+(\.\d+)?%?$/;

type Sel = { r: number; c: number };

function prefGet(k: string): string | null {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function prefSet(k: string, v: string) {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* private window: fine */
  }
}

/**
 * Excel files (owner 30 Nov 2026): a workbook shown the way Excel shows it — sheet tabs at the bottom,
 * column letters and row numbers, the file's column widths, row heights, colours, bold, wrap, merged
 * cells, frozen panes, notes (red corner), dropdown lists and the filter buttons, a name box and
 * formula bar for the picked cell, and zoom. Read only: the file itself is changed in Excel.
 */
export default function Excel({ plan }: { plan: Plan }) {
  const books = plan.workbooks ?? [];
  const [bookIdx, setBookIdx] = useState(() => Math.min(Number(prefGet("nk.excel.book") ?? 0) || 0, Math.max(books.length - 1, 0)));
  const book = books[bookIdx];
  if (!book) {
    return (
      <div className="page">
        <h1>Excel files</h1>
        <p className="muted">No Excel files yet. List them in docs/mss-nk/workbooks.json and run the content build.</p>
      </div>
    );
  }
  return (
    <div className="page xl-page">
      <div className="xl-top">
        <div>
          <h1>Excel files</h1>
          <p className="muted">
            {book.file} · updated {new Date(book.updated).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })} · read only
          </p>
        </div>
        {books.length > 1 ? (
          <select
            className="xl-book"
            value={bookIdx}
            onChange={(e) => {
              setBookIdx(Number(e.target.value));
              prefSet("nk.excel.book", e.target.value);
            }}
            aria-label="Excel file"
          >
            {books.map((b, i) => (
              <option key={b.file} value={i}>
                {b.title}
              </option>
            ))}
          </select>
        ) : null}
      </div>
      <WorkbookView key={book.file} book={book} />
    </div>
  );
}

function WorkbookView({ book }: { book: Workbook }) {
  const [sheetIdx, setSheetIdx] = useState(0);
  const sheet = book.sheets[sheetIdx];
  return (
    <div className="xl-app" data-testid="excel-app">
      <SheetView key={sheet.name} book={book} sheet={sheet} tabs={
      <div className="xl-tabs" role="tablist" aria-label="Sheets">
        {book.sheets.map((s, i) => (
          <button
            key={s.name}
            role="tab"
            aria-selected={i === sheetIdx}
            className={i === sheetIdx ? "xl-tab active" : "xl-tab"}
            style={s.tab ? ({ "--tab": s.tab } as CSSProperties) : undefined}
            onClick={() => setSheetIdx(i)}
          >
            {s.name}
          </button>
        ))}
      </div>} />
    </div>
  );
}

function cellCss(st: XStyle | undefined, text: string, zoomed: number): CSSProperties {
  const css: CSSProperties = {};
  if (!st) {
    if (NUMBER.test(text)) css.textAlign = "right";
    return css;
  }
  if (st.b) css.fontWeight = 700;
  if (st.i) css.fontStyle = "italic";
  if (st.u) css.textDecoration = "underline";
  if (st.sz) css.fontSize = `${st.sz * zoomed}pt`;
  if (st.fc) css.color = st.fc;
  if (st.bg) css.background = st.bg;
  css.textAlign = (st.ha === "centerContinuous" ? "center" : st.ha) as CSSProperties["textAlign"] ?? (NUMBER.test(text) ? "right" : undefined);
  if (st.va) css.verticalAlign = st.va === "center" ? "middle" : (st.va as CSSProperties["verticalAlign"]);
  const line = "1px solid #000";
  if (st.bt) css.borderTop = line;
  if (st.br) css.borderRight = line;
  if (st.bb) css.borderBottom = line;
  if (st.bl) css.borderLeft = line;
  return css;
}

function SheetView({ book, sheet, tabs }: { book: Workbook; sheet: XSheet; tabs: ReactNode }) {
  const [sel, setSel] = useState<Sel>({ r: Math.max(sheet.frozen.r + 1, 1), c: 1 });
  const [zoom, setZoom] = useState(100);
  const [filterOpen, setFilterOpen] = useState<number | null>(null); // column whose filter menu is open
  const [filters, setFilters] = useState<Record<number, Set<string>>>({}); // column → values shown
  const [listOpen, setListOpen] = useState(false);
  const gridRef = useRef<HTMLDivElement>(null);
  const z = zoom / 100;
  // On a narrow screen frozen columns wider than ~60% of the view are let go, so the rest can scroll in.
  const [gridW, setGridW] = useState(1200);
  useEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setGridW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  let fcW = 0;
  for (let c = 1; c <= sheet.frozen.c; c++) fcW += Math.round((sheet.colW[c - 1] ?? 64) * z);
  const fc = fcW + ROW_HEAD_W > gridW * 0.6 ? 0 : sheet.frozen.c;

  // Lookups
  const { text, style, note, covered, span } = useMemo(() => {
    const text = new Map<string, string>();
    const style = new Map<string, number>();
    for (const [r, c, t, s] of sheet.cells) {
      text.set(`${r}:${c}`, t);
      if (s >= 0) style.set(`${r}:${c}`, s);
    }
    const note = new Map(sheet.notes.map(([r, c, t]) => [`${r}:${c}`, t]));
    const covered = new Set<string>();
    const span = new Map<string, { rs: number; cs: number }>();
    for (const [r1, c1, r2, c2] of sheet.merges) {
      span.set(`${r1}:${c1}`, { rs: r2 - r1 + 1, cs: c2 - c1 + 1 });
      for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) if (r !== r1 || c !== c1) covered.add(`${r}:${c}`);
    }
    return { text, style, note, covered, span };
  }, [sheet]);

  const rowHeight = (r: number) => Math.round((sheet.rowH[r] ?? sheet.defH) * z);
  const colWidth = (c: number) => Math.round((sheet.colW[c - 1] ?? 64) * z);

  // Rows hidden by a filter (Excel hides the rows under the filter header that don't match).
  const hidden = useMemo(() => {
    const out = new Set<number>();
    const f = sheet.filter;
    if (!f) return out;
    for (let r = f[0] + 1; r <= f[2]; r++) {
      for (const [col, keep] of Object.entries(filters)) {
        if (!keep.has(text.get(`${r}:${col}`) ?? "")) {
          out.add(r);
          break;
        }
      }
    }
    return out;
  }, [filters, sheet.filter, text]);

  // Frozen panes: sticky offsets for the top rows and left columns.
  const top: number[] = [];
  {
    let y = COL_HEAD_H;
    for (let r = 1; r <= sheet.frozen.r; r++) {
      top[r] = y;
      y += sheet.rowH[r] === 0 ? 0 : rowHeight(r);
    }
  }
  const left: number[] = [];
  {
    let x = ROW_HEAD_W;
    for (let c = 1; c <= fc; c++) {
      left[c] = x;
      x += colWidth(c);
    }
  }

  // Space taken by the headers and the frozen panes: a cell scrolled into view stays clear of them.
  let frozenH = COL_HEAD_H;
  for (let r = 1; r <= sheet.frozen.r; r++) frozenH += sheet.rowH[r] === 0 ? 0 : rowHeight(r);
  let frozenW = ROW_HEAD_W;
  for (let c = 1; c <= fc; c++) frozenW += colWidth(c);
  const list = sheet.lists.find(([g]) => inRange(sel.r, sel.c, g));
  const selText = text.get(`${sel.r}:${sel.c}`) ?? "";
  const selNote = note.get(`${sel.r}:${sel.c}`);

  // Keyboard: arrows move the picked cell, like Excel.
  useEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    const onKey = (e: KeyboardEvent) => {
      const d: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1], Enter: [1, 0], Tab: [0, 1] };
      const m = d[e.key];
      if (!m) return;
      e.preventDefault();
      setListOpen(false);
      setSel((s) => {
        let r = s.r + m[0];
        while (hidden.has(r) && r > 1 && r < sheet.rows) r += m[0] || 1;
        return { r: Math.min(Math.max(r, 1), Math.max(sheet.rows, 1)), c: Math.min(Math.max(s.c + m[1], 1), sheet.cols) };
      });
    };
    el.addEventListener("keydown", onKey);
    return () => el.removeEventListener("keydown", onKey);
  }, [hidden, sheet.rows, sheet.cols]);

  // Keep the picked cell in view — scrolling the grid only (never the page), clear of the frozen panes.
  useEffect(() => {
    const grid = gridRef.current;
    const cell = grid?.querySelector<HTMLElement>(`[data-cell="${sel.r}:${sel.c}"]`);
    if (!grid || !cell || cell.classList.contains("frz")) return;
    const g = grid.getBoundingClientRect();
    const b = cell.getBoundingClientRect();
    const padT = parseFloat(grid.style.scrollPaddingTop) || 0;
    const padL = parseFloat(grid.style.scrollPaddingLeft) || 0;
    if (b.top < g.top + padT) grid.scrollTop -= g.top + padT - b.top;
    else if (b.bottom > g.top + grid.clientHeight) grid.scrollTop += b.bottom - (g.top + grid.clientHeight);
    if (b.left < g.left + padL) grid.scrollLeft -= g.left + padL - b.left;
    else if (b.right > g.left + grid.clientWidth) grid.scrollLeft += b.right - (g.left + grid.clientWidth);
  }, [sel]);

  const rows: number[] = [];
  for (let r = 1; r <= Math.max(sheet.rows, 1); r++) if (sheet.rowH[r] !== 0) rows.push(r);
  const cols: number[] = [];
  for (let c = 1; c <= sheet.cols; c++) cols.push(c);

  const filterValues = (c: number) => {
    const f = sheet.filter!;
    const seen = new Set<string>();
    for (let r = f[0] + 1; r <= f[2]; r++) seen.add(text.get(`${r}:${c}`) ?? "");
    return [...seen].sort((a, b) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b, "en", { numeric: true })));
  };
  const shownCount = sheet.filter ? sheet.filter[2] - sheet.filter[0] - hidden.size : 0;

  return (
    <>
      <div className="xl-formula">
        <div className="xl-namebox" data-testid="excel-namebox">
          {colName(sel.c)}
          {sel.r}
        </div>
        <div className="xl-fx">fx</div>
        <div className="xl-fbar" data-testid="excel-formula" title={selText}>
          {selText}
        </div>
      </div>
      {selNote ? (
        <div className="xl-notebar" data-testid="excel-note">
          <b>Note:</b> {selNote}
        </div>
      ) : null}
      <div
        className="xl-grid"
        ref={gridRef}
        tabIndex={0}
        data-testid="excel-grid"
        onClick={() => setFilterOpen(null)}
        style={{ scrollPaddingTop: frozenH, scrollPaddingLeft: frozenW }}
      >
        <table className="xl-table" style={{ fontSize: `${11 * z}pt`, width: ROW_HEAD_W + cols.reduce((n, c) => n + colWidth(c), 0) }}>
          <colgroup>
            <col style={{ width: ROW_HEAD_W }} />
            {cols.map((c) => (
              <col key={c} style={{ width: colWidth(c) }} />
            ))}
          </colgroup>
          <thead>
            <tr style={{ height: COL_HEAD_H }}>
              <th className="xl-corner" />
              {cols.map((c) => (
                <th
                  key={c}
                  className={`xl-colhead${c === sel.c ? " on" : ""}${c <= fc ? " frz" : ""}${c === fc ? " frz-edge" : ""}`}
                  style={c <= fc ? { left: left[c] } : undefined}
                >
                  {colWidth(c) > 0 ? colName(c) : ""}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              if (hidden.has(r)) return null;
              const frozenRow = r <= sheet.frozen.r;
              return (
                <tr key={r} style={{ height: rowHeight(r) }}>
                  <th
                    className={`xl-rowhead${r === sel.r ? " on" : ""}${frozenRow ? " frz" : ""}${r === sheet.frozen.r ? " frz-edge-b" : ""}`}
                    style={frozenRow ? { top: top[r] } : undefined}
                  >
                    {r}
                  </th>
                  {cols.map((c) => {
                    const k = `${r}:${c}`;
                    if (covered.has(k)) return null;
                    const t = text.get(k) ?? "";
                    const si = style.get(k);
                    const st = si != null ? book.styles[si] : undefined;
                    const sp = span.get(k);
                    const frozenCol = c <= fc;
                    const css = cellCss(st, t, z);
                    if (frozenRow) css.top = top[r];
                    if (frozenCol) css.left = left[c];
                    const wrap = Boolean(st?.wr);
                    // Like Excel: plain text runs on into the next cells while they are empty.
                    const spill = !wrap && !sp && t !== "" && css.textAlign !== "right" && css.textAlign !== "center" && !text.get(`${r}:${c + 1}`);
                    const isSel = r === sel.r && c === sel.c;
                    const isFilterHead = sheet.filter && r === sheet.filter[0] && c >= sheet.filter[1] && c <= sheet.filter[3];
                    const filtered = isFilterHead && filters[c] != null;
                    const n = note.get(k);
                    const cls = [
                      "xl-cell",
                      frozenRow || frozenCol ? "frz" : "",
                      frozenRow && frozenCol ? "frz2" : "",
                      r === sheet.frozen.r ? "frz-edge-b" : "",
                      c === fc ? "frz-edge" : "",
                      wrap ? "wrap" : "",
                      spill ? "spill" : "",
                      isSel ? "sel" : "",
                      n ? "has-note" : "",
                      isFilterHead ? "fhead" : "",
                    ]
                      .filter(Boolean)
                      .join(" ");
                    return (
                      <td
                        key={c}
                        data-cell={k}
                        className={cls}
                        style={css}
                        rowSpan={sp?.rs}
                        colSpan={sp?.cs}
                        onClick={(e) => {
                          e.stopPropagation();
                          setFilterOpen(null);
                          setListOpen(false);
                          setSel({ r, c });
                        }}
                      >
                        <div className="xl-in" style={!wrap && sheet.rowH[r] ? { maxHeight: rowHeight(r) } : undefined}>
                          {t}
                        </div>
                        {n ? <div className="xl-note-pop">{n}</div> : null}
                        {isFilterHead ? (
                          <button
                            type="button"
                            className={`xl-filter-btn${filtered ? " on" : ""}`}
                            aria-label={`Filter ${colName(c)}`}
                            data-testid={`excel-filter-${colName(c)}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setListOpen(false);
                              setFilterOpen(filterOpen === c ? null : c);
                            }}
                          >
                            {filtered ? "⧩" : "▾"}
                          </button>
                        ) : null}
                        {isSel && list && !isFilterHead ? (
                          <button
                            type="button"
                            className="xl-list-btn"
                            aria-label="Show the list"
                            data-testid="excel-list-btn"
                            onClick={(e) => {
                              e.stopPropagation();
                              setListOpen((v) => !v);
                            }}
                          >
                            ▾
                          </button>
                        ) : null}
                        {isSel && list && listOpen ? (
                          <ul className="xl-menu" data-testid="excel-list" onClick={(e) => e.stopPropagation()}>
                            {list[1].map((o) => (
                              <li key={o} className={o === t ? "on" : ""}>
                                {o}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                        {filterOpen === c && isFilterHead ? (
                          <FilterMenu
                            values={filterValues(c)}
                            keep={filters[c]}
                            onApply={(keep) => {
                              setFilters((f) => {
                                const next = { ...f };
                                if (keep) next[c] = keep;
                                else delete next[c];
                                return next;
                              });
                              setFilterOpen(null);
                            }}
                          />
                        ) : null}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {tabs}
      <div className="xl-status">
        <span>Ready</span>
        {sheet.filter ? (
          <span data-testid="excel-shown">
            {Object.keys(filters).length ? `${shownCount} of ${sheet.filter[2] - sheet.filter[0]} records found` : `${sheet.filter[2] - sheet.filter[0]} rows`}
          </span>
        ) : null}
        {Object.keys(filters).length ? (
          <button type="button" className="xl-link" onClick={() => setFilters({})}>
            Clear filters
          </button>
        ) : null}
        <span className="xl-zoom">
          <button type="button" onClick={() => setZoom((v) => Math.max(50, v - 10))} aria-label="Zoom out">
            −
          </button>
          <input type="range" min={50} max={200} step={10} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} aria-label="Zoom" />
          <button type="button" onClick={() => setZoom((v) => Math.min(200, v + 10))} aria-label="Zoom in">
            +
          </button>
          <span className="xl-zoom-v">{zoom}%</span>
        </span>
      </div>
    </>
  );
}

function FilterMenu({ values, keep, onApply }: { values: string[]; keep?: Set<string>; onApply: (keep: Set<string> | null) => void }) {
  const [on, setOn] = useState<Set<string>>(() => new Set(keep ?? values));
  const [q, setQ] = useState("");
  const shown = values.filter((v) => v.toLowerCase().includes(q.toLowerCase()));
  const all = values.every((v) => on.has(v));
  return (
    <div className="xl-filter" data-testid="excel-filter-menu" onClick={(e) => e.stopPropagation()}>
      <input className="xl-filter-q" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="xl-filter-list">
        <label>
          <input type="checkbox" checked={all} onChange={() => setOn(all ? new Set() : new Set(values))} /> (Select all)
        </label>
        {shown.map((v) => (
          <label key={v || "(blank)"}>
            <input
              type="checkbox"
              checked={on.has(v)}
              onChange={() =>
                setOn((s) => {
                  const n = new Set(s);
                  if (n.has(v)) n.delete(v);
                  else n.add(v);
                  return n;
                })
              }
            />{" "}
            {v === "" ? "(Blanks)" : v}
          </label>
        ))}
      </div>
      <div className="xl-filter-act">
        <button type="button" onClick={() => onApply(all ? null : on)} data-testid="excel-filter-ok">
          OK
        </button>
        <button type="button" onClick={() => onApply(keep ?? null)}>
          Cancel
        </button>
      </div>
    </div>
  );
}
