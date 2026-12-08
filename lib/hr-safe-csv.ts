import { csvFile } from "./csv";

/**
 * HR files are opened in spreadsheet apps. Treat user-controlled cells as text
 * even when an app would otherwise interpret their prefix as a formula.
 */
export function hrCsvFile(headers: string[], rows: unknown[][]): string {
  return csvFile(headers, rows.map(row => row.map(value =>
    typeof value === "string" && /^(?:[\t\r\n]|\s*[=+@-])/u.test(value)
      ? "'" + value : value)));
}
