"use client";
import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { STATUS, type Status } from "../../lib/format";

interface Cell { id: string; text: string; row: number | null; col: number | null }

/** Spreadsheets and Word files have no page image: show their cells, with extracted values marked. */
export function SheetPane({ docId, pages, cellStatus, selectedCells, onSelectCell, onPickCell }: {
  docId: string;
  pages: { number: number }[];
  cellStatus: Map<string, { ref: string; status: Status }>;
  selectedCells: Set<string>;
  onSelectCell: (ref: string) => void;
  /** Map mode: any cell can be picked as a label. */
  onPickCell?: (cell: { id: string; text: string }) => void;
}) {
  const [cells, setCells] = useState<Record<number, Cell[]>>({});
  useEffect(() => {
    (async () => {
      const out: Record<number, Cell[]> = {};
      for (const p of pages) out[p.number] = await api<Cell[]>(`/documents/${docId}/pages/${p.number}/elements`);
      setCells(out);
    })().catch(() => {});
  }, [docId, pages]);

  return (
    <div className="pdf">
      {pages.map((p) => {
        const list = (cells[p.number] ?? []).filter((c) => c.row != null && c.col != null);
        const maxRow = Math.max(0, ...list.map((c) => c.row!));
        const maxCol = Math.max(0, ...list.map((c) => c.col!));
        const at = new Map(list.map((c) => [`${c.row}:${c.col}`, c]));
        return (
          <div key={p.number} className="sheet">
            <div className="muted small">Sheet {p.number}</div>
            <table>
              <tbody>
                {Array.from({ length: maxRow }, (_, r) => (
                  <tr key={r}>
                    <th>{r + 1}</th>
                    {Array.from({ length: maxCol }, (_, c) => {
                      const cell = at.get(`${r + 1}:${c + 1}`);
                      const v = cell ? cellStatus.get(cell.id) : undefined;
                      return (
                        <td key={c} data-ref={v?.ref}
                            className={`${v ? `cellv ${STATUS[v.status].cls}` : ""} ${cell && selectedCells.has(cell.id) ? "sel" : ""}`}
                            onClick={() => (onPickCell ? cell && onPickCell(cell) : v && onSelectCell(v.ref))}>
                          {cell?.text}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}
    </div>
  );
}
