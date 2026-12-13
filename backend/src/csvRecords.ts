/** Split logical CSV records without splitting quoted multiline fields.
 * Keep each record's original text for evidence and the existing field parsers.
 */
export function csvRecords(input: string): string[] {
  const records: string[] = [];
  const text = input.replace(/^\uFEFF/, '');
  let start = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') {
      if (quoted && text[i + 1] === '"') { i++; continue; }
      quoted = !quoted;
    } else if (!quoted && (text[i] === '\r' || text[i] === '\n')) {
      const record = text.slice(start, i);
      if (record.trim()) records.push(record);
      if (text[i] === '\r' && text[i + 1] === '\n') i++;
      start = i + 1;
    }
  }
  const last = text.slice(start);
  if (last.trim()) records.push(last);
  return records;
}
