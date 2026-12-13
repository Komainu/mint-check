/**
 * EDINET の書類 ZIP（type=5、XBRL を CSV にしたもの）から CSV を取り出す最小限の部品。
 * 外部の部品を足さないため、ZIP の中央ディレクトリを自分で読み、展開は DecompressionStream("deflate-raw") を使う
 * （Cloudflare Workers と Node 18 以降の両方にある）。
 * CSV は UTF-16LE・タブ区切り・各値を "" で囲んだ形（EDINET API 仕様書 v2 の CSV 説明）。
 */

export type ZipEntry = { name: string; method: number; compressedSize: number; offset: number };

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

/** 中央ディレクトリの一覧（ZIP64 と暗号化は扱わない。EDINET の書類は小さいので要らない） */
export function listZip(buf: Uint8Array): ZipEntry[] {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (u32(buf, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a zip file");
  const count = u16(buf, eocd + 10);
  let p = u32(buf, eocd + 16);
  const out: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (u32(buf, p) !== 0x02014b50) throw new Error("broken zip directory");
    const flags = u16(buf, p + 8);
    const method = u16(buf, p + 10);
    const compressedSize = u32(buf, p + 20);
    const nameLen = u16(buf, p + 28);
    const extraLen = u16(buf, p + 30);
    const commentLen = u16(buf, p + 32);
    const offset = u32(buf, p + 42);
    const nameBytes = buf.subarray(p + 46, p + 46 + nameLen);
    // bit 11 = UTF-8。そうでなければ ASCII として読む（EDINET のファイル名は英数字）
    const name = new TextDecoder(flags & 0x800 ? "utf-8" : "latin1").decode(nameBytes);
    out.push({ name, method, compressedSize, offset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** 1ファイル分を取り出す（無圧縮 0 と deflate 8 のみ） */
export async function readZipEntry(buf: Uint8Array, e: ZipEntry): Promise<Uint8Array> {
  if (u32(buf, e.offset) !== 0x04034b50) throw new Error("broken zip entry");
  const start = e.offset + 30 + u16(buf, e.offset + 26) + u16(buf, e.offset + 28);
  const data = buf.subarray(start, start + e.compressedSize);
  if (e.method === 0) return data;
  if (e.method !== 8) throw new Error(`unsupported zip method ${e.method}`);
  const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** UTF-16LE（BOM あり・なし）または UTF-8 の文字列にする */
export function decodeCsvText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder("utf-8").decode(bytes.subarray(3));
  // BOM なし: 2バイト目に 0 が多ければ UTF-16LE とみなす
  let zeros = 0;
  for (let i = 1; i < Math.min(bytes.length, 200); i += 2) if (bytes[i] === 0) zeros++;
  return new TextDecoder(zeros > 20 ? "utf-16le" : "utf-8").decode(bytes);
}

/** タブ区切り・"" 囲みの表を行の配列にする（値の中の "" は " 1つ） */
export function parseTsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
      } else cell += ch;
      i++;
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === "\t") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
    i++;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/** 書類 ZIP の中の主な CSV（大量保有報告書は jplvh で始まる）を表にして返す。なければ null */
export async function csvRowsFromZip(buf: Uint8Array): Promise<string[][] | null> {
  const entries = listZip(buf).filter(e => /\.csv$/i.test(e.name));
  const main =
    entries.find(e => /(^|\/)jplvh[^/]*\.csv$/i.test(e.name)) ??
    entries.find(e => /XBRL_TO_CSV\/[^/]*\.csv$/i.test(e.name) && !/(^|\/)jpaud/i.test(e.name)) ??
    null;
  if (!main) return null;
  return parseTsv(decodeCsvText(await readZipEntry(buf, main)));
}
