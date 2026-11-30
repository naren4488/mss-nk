// Excel files shown on the "Excel files" page (owner 30 Nov 2026). Built from the .xlsx files listed in
// docs/mss-nk/workbooks.json by scripts/read-workbooks.mjs; shipped encrypted with the plan.

/** Cell style: bold, italic, underline, size (pt), font colour, fill, horizontal / vertical align, wrap, borders. */
export type XStyle = {
  b?: 1; i?: 1; u?: 1; sz?: number; fc?: string; bg?: string;
  ha?: string; va?: string; wr?: 1; bt?: 1; br?: 1; bb?: 1; bl?: 1;
};
/** [row, col, text as Excel shows it, style index or -1] — 1-based like Excel. */
export type XCell = [number, number, string, number];
/** [row1, col1, row2, col2] */
export type XRange = [number, number, number, number];

export type XSheet = {
  name: string;
  tab?: string;
  rows: number;
  cols: number;
  /** column widths in px (0 = hidden) */
  colW: number[];
  defH: number;
  /** row heights in px where not the default (0 = hidden) */
  rowH: Record<string, number>;
  cells: XCell[];
  notes: [number, number, string][];
  merges: XRange[];
  frozen: { r: number; c: number };
  filter: XRange | null;
  /** dropdown lists: the cells they cover and their options */
  lists: [XRange, string[]][];
};

export type Workbook = { title: string; file: string; updated: string; styles: XStyle[]; sheets: XSheet[] };

/** 1 → A, 27 → AA */
export function colName(c: number): string {
  let s = "";
  while (c > 0) {
    const m = (c - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    c = Math.floor((c - 1) / 26);
  }
  return s;
}

export const inRange = (r: number, c: number, g: XRange) => r >= g[0] && r <= g[2] && c >= g[1] && c <= g[3];
