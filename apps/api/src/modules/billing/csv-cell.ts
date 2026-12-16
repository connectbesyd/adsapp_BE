/**
 * A text cell for CSV exports. Quoted when it holds a comma, quote or line
 * break; text a spreadsheet would run as a formula (starting with `=`, `+`,
 * `-`, `@`, a tab or a carriage return) gets a leading `'`, so an admin-made
 * plan name or a district name can never become a formula when the export is
 * opened in Excel or Sheets (CSV injection). Amounts are written by the caller
 * as plain numbers and never pass through here (a refund total can be `-12.50`).
 */
export function csvText(value: string): string {
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
