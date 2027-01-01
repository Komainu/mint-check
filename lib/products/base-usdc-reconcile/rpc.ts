/** 公開ログの読み取りだけを許す。時刻の食い違いや取得不足を「該当なし」にしない。 */
import { parse, USDC, TRANSFER, type Query } from "./input";
import { bounds, reconcile, seconds, fail, type Hit } from "./reconcile";
import type { ProductInput, ProductResult } from "../../shop/types";

const hash = /^0x[0-9a-f]{64}$/i;
const addr = /^0x0{24}[0-9a-f]{40}$/i;
const hex = (n: number) => "0x" + n.toString(16);
const topic = (s: string) => "0x" + s.slice(2).padStart(64, "0");
type Call = [string, unknown[]];
type Row = { id: number; error?: unknown; result?: unknown; jsonrpc: string };
class TooBroad extends Error {}
// 外部の応答本文や接続先をエラーに混ぜない。
class ReadError extends Error {
  constructor(readonly kind: string) {
    super(kind);
  }
}
class RangeLimit extends ReadError {}

function qty(v: unknown) {
  if (typeof v !== "string" || !/^0x(0|[1-9a-f][a-f0-9]*)$/i.test(v) || !Number.isSafeInteger(Number(v))) throw Error();
  return Number(v);
}
function block(v: unknown, expected?: number) {
  const data = v as Record<string, unknown>;
  const number = qty(data.number),
    time = qty(data.timestamp);
  if (typeof data.hash !== "string" || !hash.test(data.hash) || (expected !== undefined && number !== expected))
    throw Error();
  return { number, time, hash: data.hash.toLowerCase() };
}

async function limitedJson(res: Response) {
  if ((!res.ok && res.status !== 400) || !res.body) throw new ReadError("HTTP_" + res.status);
  const reader = res.body.getReader(),
    decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0,
    text = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 1_500_000) {
      void reader.cancel().catch(() => {});
      throw new TooBroad();
    }
    text += decoder.decode(value, { stream: true });
  }
  try {
    return JSON.parse(text + decoder.decode());
  } catch {
    throw new ReadError("JSON");
  }
}

function rpc(url: string) {
  const signal = AbortSignal.timeout(18_000);
  return async (calls: Call[]) => {
    const requests = calls.map(([method, params], id) => ({ method, params, jsonrpc: "2.0", id: id + 1 }));
    const res = await fetch(url, {
      method: "POST",
      // 互換日2026-11-01のWorkersでも転送を追わず、3xxはlimitedJsonのok検査で拒否。
      redirect: "manual",
      headers: { "content-type": "application/json", accept: "application/json" },
      signal,
      body: JSON.stringify(calls.length === 1 ? requests[0] : requests),
    }).catch(() => {
      throw new ReadError(signal.aborted ? "TIMEOUT" : "NETWORK");
    });
    const obj = await limitedJson(res);
    const replies: Row[] = calls.length === 1 ? [obj] : obj;
    if (!Array.isArray(replies) || replies.length !== calls.length) throw new ReadError("BATCH");
    return requests.map(({ id }) => {
      const row = replies.find((r) => r.id === id);
      if (!row || row.jsonrpc !== "2.0") throw new ReadError("ENVELOPE");
      if ("error" in row) {
        const err = row.error as { code?: number; message?: string } | null;
        if (
          calls[0][0] === "eth_getLogs" &&
          /block range|range of blocks|blocks? range|10 blocks/i.test(err?.message ?? "")
        )
          throw new RangeLimit("RANGE");
        throw new ReadError(Number.isInteger(err?.code) ? "RPC_" + err?.code : "RPC_ERROR");
      }
      if (!res.ok) throw new ReadError("HTTP_" + res.status);
      if (!("result" in row) || row.result == null) throw new ReadError("MISSING_RESULT");
      return row.result;
    });
  };
}
export function decodeLogs(q: Query, logs: unknown): Hit[] {
  if (!Array.isArray(logs)) throw Error();
  if (logs.length >= 1000) throw new TooBroad();
  const window = bounds(q);
  const seen = new Set<string>(),
    blockHashes = new Map<number, string>();
  const hits: Hit[] = [];
  for (const log of logs) {
    const topics = log.topics;
    const n = qty(log.blockNumber),
      i = qty(log.logIndex);
    if (
      log.removed !== false ||
      log.address?.toLowerCase() !== USDC ||
      !Array.isArray(topics) ||
      topics.length !== 3 ||
      topics[0]?.toLowerCase() !== TRANSFER ||
      typeof topics[1] !== "string" ||
      !addr.test(topics[1]) ||
      topics[2]?.toLowerCase() !== topic(q.recipient) ||
      typeof log.data !== "string" ||
      !hash.test(log.data) ||
      n < window.firstBlock ||
      n > window.lastBlock ||
      typeof log.transactionHash !== "string" ||
      !hash.test(log.transactionHash) ||
      typeof log.blockHash !== "string" ||
      !hash.test(log.blockHash) ||
      (log.blockTimestamp !== undefined && qty(log.blockTimestamp) !== seconds(n))
    )
      throw Error();
    const sender = "0x" + topics[1].slice(-40).toLowerCase();
    if (q.sender && sender !== q.sender) throw Error();
    const id = n + ":" + i,
      bh = log.blockHash.toLowerCase();
    if (seen.has(id) || (blockHashes.has(n) && blockHashes.get(n) !== bh)) throw Error();
    seen.add(id);
    blockHashes.set(n, bh);
    if (BigInt(log.data).toString() !== q.amountAtomic || /^0x0{40}$/.test(sender) || sender === q.recipient) continue;
    hits.push({ block: n, logIndex: i, sender, txHash: log.transactionHash.toLowerCase() });
  }
  return hits;
}
// 同一プロバイダの転送索引を使う場合も6桁の最小単位・ログ番号を検証する。
// 分割された応答は途中までを候補として返さない。
function indexedHits(q: Query, data: unknown): Hit[] {
  const response = data as {
    pageKey?: unknown;
    transfers: Array<{
      category: string;
      rawContract: { address: string; value: string; decimal?: string };
      blockNum: string;
      from: string;
      to: string;
      hash: string;
      uniqueId: string;
    }>;
  };
  if (!Array.isArray(response?.transfers)) throw new ReadError("INDEX_RESPONSE");
  if (response.pageKey || response.transfers.length >= 1000) throw new TooBroad();
  const window = bounds(q);
  const seen = new Set<string>();
  const hits: Hit[] = [];
  for (const row of response.transfers) {
    const tx = row.hash.toLowerCase();
    const blockNumber = qty(row.blockNum);
    const sender = row.from.toLowerCase();
    const contract = row.rawContract;
    const parts = row.uniqueId.toLowerCase().split(":");
    if (parts.length !== 3 || parts[0] !== tx || parts[1] !== "log" || !/^(?:0x[0-9a-f]+|[0-9]+)$/.test(parts[2]))
      throw new ReadError("INDEX_EVENT_ID");
    const logIndex = Number(parts[2]);
    const key = blockNumber + ":" + logIndex;
    if (
      !Number.isSafeInteger(logIndex) ||
      seen.has(key) ||
      !hash.test(tx) ||
      row.category !== "erc20" ||
      contract.address.toLowerCase() !== USDC ||
      !/^0x[0-9a-f]{1,64}$/i.test(contract.value) ||
      (contract.decimal != null && Number(contract.decimal) !== 6) ||
      !/^0x[0-9a-f]{40}$/.test(sender) ||
      (q.sender && sender !== q.sender) ||
      row.to.toLowerCase() !== q.recipient ||
      blockNumber < window.firstBlock ||
      blockNumber > window.lastBlock
    )
      throw new ReadError("INDEX_EVENT");
    seen.add(key);
    if (BigInt(contract.value).toString() !== q.amountAtomic || /^0x0{40}$/.test(sender) || sender === q.recipient)
      continue;
    hits.push({ block: blockNumber, logIndex, sender, txHash: tx });
  }
  return hits;
}

export function reconcileRpcUrl() {
  return process.env.USDC_RECONCILE_RPC_URL || process.env.BASE_RPC_URL || "https://base-rpc.publicnode.com";
}

export async function run(input: ProductInput): Promise<ProductResult> {
  const q = parse(input);
  if (typeof q === "string") return fail(400, "INVALID_QUERY", q);
  const { firstBlock, lastBlock } = bounds(q);
  const provider = reconcileRpcUrl();
  const call = rpc(provider);
  let stage = "safe";
  try {
    const [chain, head] = await call([
      ["eth_chainId", []],
      ["eth_getBlockByNumber", ["safe", false]],
    ]);
    if (chain !== "0x2105") throw new ReadError("CHAIN");
    const safe = block(head);
    const age = Date.now() - safe.time * 1000;
    if (age < -60_000 || age > 1_800_000) throw new ReadError("CLOCK");
    if (safe.number <= lastBlock)
      return fail(
        409,
        "WINDOW_NOT_READY",
        "Wait for the entire interval to reach the Base safe head. No conclusion about payment.",
      );
    stage = "window";
    const edges = [firstBlock - 1, firstBlock, lastBlock, lastBlock + 1];
    const data = await call(edges.map((n) => ["eth_getBlockByNumber", [hex(n), false]]));
    const headers = data.map((d, i) => block(d, edges[i]));
    if (headers.some((h) => h.time !== seconds(h.number))) throw Error();
    stage = "logs";
    const range = { fromBlock: hex(firstBlock), toBlock: hex(lastBlock) };
    let method = "eth_getLogs";
    let hits: Hit[];
    try {
      const [logs] = await call([
        [
          method,
          [{ ...range, address: USDC, topics: [TRANSFER, q.sender ? topic(q.sender) : null, topic(q.recipient)] }],
        ],
      ]);
      stage = "decode";
      hits = decodeLogs(q, logs);
    } catch (e) {
      // 一般的な障害や不一致では切り替えない。送信先は最初の1か所に限定する。
      if (!(e instanceof RangeLimit) || new URL(provider).hostname !== "base-mainnet.g.alchemy.com") throw e;
      method = "alchemy_getAssetTransfers";
      stage = "index";
      const [page] = await call([
        [
          method,
          [
            {
              ...range,
              category: ["erc20"],
              contractAddresses: [USDC],
              toAddress: q.recipient,
              ...(q.sender ? { fromAddress: q.sender } : {}),
              maxCount: "0x3e8",
              excludeZeroValue: true,
              withMetadata: false,
            },
          ],
        ],
      ]);
      hits = indexedHits(q, page);
    }
    const result = reconcile(q, hits);
    if (result.status !== 200) return result;
    return {
      status: 200,
      body: {
        ...result.body,
        source: {
          method,
          safeThrough: safe.number,
          firstHash: headers[1].hash,
          lastHash: headers[2].hash,
        },
      },
    };
  } catch (e) {
    if (e instanceof TooBroad) return fail(422, "TOO_MANY", "Too many events. Add sender or reduce radiusSec.");
    const unavailable = fail(
      502,
      "RPC_UNAVAILABLE",
      "Base data incomplete or inconsistent. Do not infer nonpayment or retry the original payment.",
    );
    return {
      ...unavailable,
      body: { ...unavailable.body, stage, reason: e instanceof ReadError ? e.kind : "INVALID_DATA" },
    };
  }
}
