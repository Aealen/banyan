/**
 * Excel（xlsx/xls/csv）近似预览：SheetJS 读单元格，前端渲染为只读表格。
 *
 * 不还原合并单元格的视觉合并、公式计算样式与图表；只保留单元格文本，
 * 并在单元格过多时截断，避免一次性塞入巨大 DOM。
 */
import { useEffect, useState } from "react";
import {
  base64ToBytes,
  previewErrorMessage,
  readFileBase64,
} from "@/lib/preview";
import { PreviewError, PreviewLoading } from "./PreviewStates";

const MAX_ROWS = 200;
const MAX_COLS = 40;

interface SheetTable {
  name: string;
  rows: string[][];
}

type State =
  | { status: "loading" }
  | {
      status: "ready";
      sheets: SheetTable[];
      truncated: boolean;
      clipped: boolean;
    }
  | { status: "error"; message: string };

function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value);
}

export function XlsxPreview({ path }: { path: string }) {
  const [state, setState] = useState<State>({ status: "loading" });

  useEffect(() => {
    let alive = true;
    setState({ status: "loading" });

    void (async () => {
      try {
        const payload = await readFileBase64(path);
        const bytes = base64ToBytes(payload.base64);
        const XLSX = await import("xlsx");
        const workbook = XLSX.read(bytes, { type: "array" });

        let clipped = false;
        const sheets: SheetTable[] = workbook.SheetNames.map((name) => {
          const sheet = workbook.Sheets[name];
          const raw = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
            header: 1,
            raw: false,
            defval: "",
          });
          const limitedRows = raw.slice(0, MAX_ROWS);
          if (raw.length > MAX_ROWS) clipped = true;
          const rows = limitedRows.map((row) => {
            const cells = Array.isArray(row) ? row : [];
            if (cells.length > MAX_COLS) clipped = true;
            return cells.slice(0, MAX_COLS).map(cellText);
          });
          return { name, rows };
        });

        if (!alive) return;
        setState({
          status: "ready",
          sheets,
          truncated: payload.truncated,
          clipped,
        });
      } catch (error) {
        if (alive) setState({ status: "error", message: previewErrorMessage(error) });
      }
    })();

    return () => {
      alive = false;
    };
  }, [path]);

  if (state.status === "loading") return <PreviewLoading label="正在解析表格…" />;
  if (state.status === "error") return <PreviewError detail={state.message} />;

  const hasContent = state.sheets.some((sheet) => sheet.rows.length > 0);

  return (
    <div className="pv-sheets">
      {(state.truncated || state.clipped) && (
        <p className="pv-warn" role="note">
          {state.truncated
            ? "文件超过 20 MB，仅载入了前 20 MB。"
            : `内容较多，每个工作表只显示前 ${MAX_ROWS} 行、${MAX_COLS} 列。`}
        </p>
      )}
      {!hasContent && <p className="pv-state">这个工作簿没有可显示的单元格。</p>}
      {state.sheets.map((sheet) => (
        <section key={sheet.name} className="pv-sheet-block">
          {state.sheets.length > 1 && <h3>{sheet.name}</h3>}
          {sheet.rows.length > 0 && (
            <div className="pv-sheet-scroll">
              <table className="pv-sheet">
                <tbody>
                  {sheet.rows.map((row, rowIndex) => (
                    <tr key={rowIndex}>
                      {row.length === 0 ? (
                        <td />
                      ) : (
                        row.map((cell, cellIndex) =>
                          rowIndex === 0 ? (
                            <th key={cellIndex} scope="col">
                              {cell}
                            </th>
                          ) : (
                            <td key={cellIndex}>{cell}</td>
                          ),
                        )
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ))}
    </div>
  );
}
