import { inflateRawSync } from "node:zlib";

function entries(buffer: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>(); let offset = 0;
  while (offset + 30 <= buffer.length && buffer.readUInt32LE(offset) === 0x04034b50) {
    const method = buffer.readUInt16LE(offset + 8); const compressed = buffer.readUInt32LE(offset + 18); const nameLen = buffer.readUInt16LE(offset + 26); const extraLen = buffer.readUInt16LE(offset + 28);
    const name = buffer.subarray(offset + 30, offset + 30 + nameLen).toString("utf8"); const body = buffer.subarray(offset + 30 + nameLen + extraLen, offset + 30 + nameLen + extraLen + compressed);
    if (name === "vbaProject.bin") throw new Error("Macros are not allowed in MarginBrief imports");
    out.set(name, method === 8 ? inflateRawSync(body) : body); offset += 30 + nameLen + extraLen + compressed;
  }
  if (!out.size) throw new Error("Invalid or unsupported XLSX file");
  return out;
}

const xmlText = (value: string) => value.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;/g, "'").replace(/&quot;/g, '"');
const cellCol = (ref: string) => { const m = ref.match(/^([A-Z]+)/); return m ? [...m[1]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1 : 0; };

/** Read the first worksheet only, without executing formulas or macros. */
export function xlsxToCsv(buffer: Buffer): string {
  const files = entries(buffer); const sharedXml = files.get("xl/sharedStrings.xml")?.toString("utf8") ?? "";
  const shared = [...sharedXml.matchAll(/<si[\s\S]*?<\/si>/g)].map((m) => xmlText(m[0].replace(/<r>/g, "").replace(/<\/r>/g, "")));
  const sheet = files.get("xl/worksheets/sheet1.xml")?.toString("utf8"); if (!sheet) throw new Error("XLSX has no first worksheet");
  const csv: string[] = [];
  for (const row of sheet.matchAll(/<row[\s\S]*?<\/row>/g)) {
    const cells: string[] = []; let max = -1;
    for (const cell of row[0].matchAll(/<c\s+([^>]+)>([\s\S]*?)<\/c>/g)) {
      const attrs = cell[1]; const body = cell[2]; const ref = attrs.match(/r="([A-Z]+\d+)"/)?.[1] ?? "A1"; const col = cellCol(ref); max = Math.max(max, col);
      const raw = body.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? body.match(/<t[^>]*>([\s\S]*?)<\/t>/)?.[1] ?? "";
      const type = attrs.match(/t="([^"]+)"/)?.[1]; const value = type === "s" ? (shared[Number(raw)] ?? "") : xmlText(raw);
      cells[col] = value.includes(",") || value.includes('"') ? `"${value.replace(/"/g, '""')}"` : value;
    }
    csv.push(Array.from({ length: max + 1 }, (_, i) => cells[i] ?? "").join(","));
  }
  if (!csv.length) throw new Error("XLSX worksheet is empty"); return csv.join("\n");
}
