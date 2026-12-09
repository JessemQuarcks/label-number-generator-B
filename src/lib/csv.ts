/**
 * Reading a spreadsheet saved as CSV: quoted cells (with the separator, line
 * breaks and doubled quotes inside them), any of the separators spreadsheets
 * write, and the encodings they save in.
 */

/** Larger than any sheet of labels; stops a stray export being read whole. */
export const MAX_CSV_BYTES = 5 * 1024 * 1024;

const DELIMITERS = [",", ";", "\t", "|"] as const;

/**
 * The separator a file uses: the candidate that splits its first lines into
 * the most cells, consistently. Excel writes ";" wherever "," is the decimal
 * mark, and a paste from a spreadsheet is tab-separated.
 */
export const detectDelimiter = (text: string): string => {
  const sample = text.slice(0, 20000);
  let best = ",";
  let bestScore = 0;
  for (const delimiter of DELIMITERS) {
    // Separators per line, outside quotes, for the first few lines.
    const counts: number[] = [];
    let quoted = false;
    let count = 0;
    for (let i = 0; i < sample.length && counts.length < 10; i += 1) {
      const ch = sample[i];
      if (ch === '"') quoted = !quoted;
      else if (!quoted && ch === delimiter) count += 1;
      else if (!quoted && ch === "\n") {
        counts.push(count);
        count = 0;
      }
    }
    if (counts.length < 10 && count > 0) counts.push(count);
    const filled = counts.filter((n) => n > 0);
    if (!filled.length) continue;
    // A real separator appears the same number of times on every line.
    const steady = filled.filter((n) => n === filled[0]).length / counts.length;
    const score = filled[0] * steady;
    if (score > bestScore) {
      best = delimiter;
      bestScore = score;
    }
  }
  return best;
};

/**
 * The rows of a CSV file, each a list of cells. Rows with nothing in them are
 * dropped (spreadsheets leave them at the end), and every row is padded to
 * the widest, so a column index is valid on all of them. Stops after
 * `maxRows` rows.
 */
export const parseCsv = (input: string, maxRows = Infinity, delimiter?: string): string[][] => {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const sep = delimiter ?? detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  /** The cell began with a quote: what follows the closing quote is kept as typed. */
  let wasQuoted = false;
  let width = 0;

  const endCell = () => {
    row.push(wasQuoted ? cell : cell.trim());
    cell = "";
    wasQuoted = false;
  };
  const endRow = () => {
    endCell();
    if (row.some((c) => c !== "")) {
      rows.push(row);
      width = Math.max(width, row.length);
    }
    row = [];
  };

  for (let i = 0; i < text.length && rows.length < maxRows; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else quoted = false;
    } else if (ch === '"' && cell.trim() === "" && !wasQuoted) {
      cell = "";
      quoted = true;
      wasQuoted = true;
    } else if (ch === sep) endCell();
    else if (ch === "\n") endRow();
    else if (ch === "\r") {
      if (text[i + 1] === "\n") i += 1;
      endRow();
    } else cell += ch;
  }
  if (rows.length < maxRows && (cell !== "" || row.length > 0)) endRow();

  for (const r of rows) while (r.length < width) r.push("");
  return rows;
};

/**
 * A file's text. Spreadsheets on Windows still save CSV in the local code
 * page, where reading as UTF-8 would turn every accented letter into "�":
 * bytes that are not valid UTF-8 are read as Windows-1252 instead.
 */
export const decodeText = (bytes: ArrayBuffer): string => {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder("windows-1252").decode(bytes);
    } catch {
      return new TextDecoder("utf-8").decode(bytes);
    }
  }
};

const readBytes = (file: Blob): Promise<ArrayBuffer> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(new Error("That file could not be read."));
    reader.readAsArrayBuffer(file);
  });

const SPREADSHEET = /\.(xlsx?|xlsm|ods|numbers)$/i;

/** Reads a dropped or chosen file. Rejects with a message fit to show as it is. */
export const readCsvFile = async (file: File, maxRows = Infinity): Promise<string[][]> => {
  if (SPREADSHEET.test(file.name)) {
    throw new Error("That is a spreadsheet workbook. Save it as CSV (File ▸ Save As ▸ CSV) and load that instead.");
  }
  if (file.size > MAX_CSV_BYTES) throw new Error("That file is larger than 5 MB — too big for a sheet of labels.");
  const rows = parseCsv(decodeText(await readBytes(file)), maxRows);
  if (!rows.length) throw new Error("That file has no rows in it.");
  return rows;
};
