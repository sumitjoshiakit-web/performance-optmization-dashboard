const FORMULA_TRIGGER_PATTERN = /^[=+\-@\t\r]/;

/**
 * Neutralizes spreadsheet formula injection (CSV Injection / DDE) by prefixing
 * values starting with =, +, -, @, TAB, or CR with a leading single quote,
 * then applies RFC 4180 CSV quoting.
 */
export function sanitizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }

  let str = String(value);

  // Also neutralize leading whitespace followed by a formula trigger character
  const trimmedLeading = str.replace(/^ +/, '');
  if (FORMULA_TRIGGER_PATTERN.test(str) || FORMULA_TRIGGER_PATTERN.test(trimmedLeading)) {
    str = `'${str}`;
  }

  const needsQuoting =
    str.includes(',') ||
    str.includes('"') ||
    str.includes('\n') ||
    str.includes('\r');

  if (needsQuoting) {
    return `"${str.replace(/"/g, '""')}"`;
  }

  return str;
}

export function buildSafeCsv(headers: string[], rows: unknown[][]): string {
  const headerLine = headers.map((h) => sanitizeCsvCell(h)).join(',');
  const dataLines = rows.map((row) => row.map((cell) => sanitizeCsvCell(cell)).join(','));
  return [headerLine, ...dataLines].join('\r\n');
}

export function triggerCsvDownload(filename: string, csvContent: string): void {
  const safeFilename = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
  const blob = new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', safeFilename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
