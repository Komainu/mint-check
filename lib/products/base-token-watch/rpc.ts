/** 2時点のBaseの読み取り専用。RPCの障害を「変化なし」に変換しない。 */
import { keccak256, toBytes } from "viem";
export type Block = { number: number; hash: string; time: string };
export type Snapshot = {
  block: Block;
  supplyRaw: string;
  decimals: number;
  owner: string | null;
  paused: boolean | null;
  implementation: string | null;
  admin: string | null;
  beacon: string | null;
  legacyImplementation: string | null;
  legacyAdmin: string | null;
};
export class Unsupported extends Error {}
type Call = [string, unknown[]];
type Reply = { jsonrpc: string; id: number; result?: unknown; error?: { code: number; message: string } };
const slots = [
  "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc",
  "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103",
  "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50",
  keccak256(toBytes("org.zeppelinos.proxy.implementation")),
  keccak256(toBytes("org.zeppelinos.proxy.admin")),
];
// totalSupply, decimals, owner, paused
const selectors = ["0x18160ddd", "0x313ce567", "0x8da5cb5b", "0x5c975abb"];
const word = /^0x[0-9a-f]{64}$/i;
const qty = /^0x(?:0|[1-9a-f][0-9a-f]*)$/i;
function parseBlock(value: unknown, expected?: number): Block {
  const b = value as { number: string; timestamp: string; hash: string } | null;
  if (
    !b ||
    typeof b.number !== "string" ||
    typeof b.timestamp !== "string" ||
    typeof b.hash !== "string" ||
    !qty.test(b.number) ||
    !qty.test(b.timestamp) ||
    !word.test(b.hash) ||
    !Number.isSafeInteger(Number(b.number)) ||
    (expected !== undefined && Number(b.number) !== expected)
  )
    throw Error();
  return {
    number: Number(b.number),
    hash: b.hash.toLowerCase(),
    time: new Date(Number(b.timestamp) * 1000).toISOString(),
  };
}
function addressWord(v: unknown, slot = false) {
  if (typeof v !== "string" || !/^0x0{24}[0-9a-f]{40}$/i.test(v)) throw Error();
  return slot && BigInt(v) === 0n ? null : "0x" + v.slice(-40).toLowerCase();
}
function callWord(r: Reply) {
  if (r.error) {
    if (r.error.code === 3 || /execution reverted/i.test(r.error.message)) return null;
    throw Error();
  }
  if (r.result === "0x") return null;
  if (typeof r.result !== "string" || !word.test(r.result)) throw Error();
  return r.result;
}
export function baseReader(url = process.env.BASE_RPC_URL || "https://mainnet.base.org") {
  const signal = AbortSignal.timeout(18000);
  async function batch(calls: Call[]) {
    const response = await fetch(url, {
      method: "POST",
      redirect: "error",
      signal,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(calls.map(([method, params], id) => ({ jsonrpc: "2.0", id, method, params }))),
    });
    if (!response.ok) throw Error();
    const replies = (await response.json()) as Reply[];
    if (!Array.isArray(replies) || replies.length !== calls.length) throw Error();
    return calls.map((_, i) => {
      const row = replies.find((r) => r.id === i);
      if (!row || row.jsonrpc !== "2.0" || Object.hasOwn(row, "result") === Object.hasOwn(row, "error")) throw Error();
      return row;
    });
  }
  return {
    async head() {
      const [chain, header] = await batch([
        ["eth_chainId", []],
        ["eth_getBlockByNumber", ["safe", false]],
      ]);
      if (chain.result !== "0x2105") throw Error();
      const block = parseBlock(header.result);
      const age = Date.now() - Date.parse(block.time);
      if (age > 1_800_000 || age < -60_000) throw Error();
      return block;
    },
    async snapshot(address: string, number: number): Promise<Snapshot> {
      const tag = "0x" + number.toString(16);
      const [header, ...rows] = await batch([
        ["eth_getBlockByNumber", [tag, false]],
        ...selectors.map((data): Call => ["eth_call", [{ to: address, data, gas: "0x30d40" }, tag]]),
        ...slots.map((slot): Call => ["eth_getStorageAt", [address, slot, tag]]),
      ]);
      const block = parseBlock(header.result, number);
      const [supply, decimals, owner, paused] = rows.slice(0, 4).map(callWord);
      if (!supply || !decimals || BigInt(decimals) > 255n) throw new Unsupported();
      if (paused !== null && BigInt(paused) > 1n) throw Error();
      const [implementation, admin, beacon, legacyImplementation, legacyAdmin] = rows
        .slice(4)
        .map((r) => addressWord(r.result, true));
      return {
        block,
        supplyRaw: BigInt(supply).toString(),
        decimals: Number(decimals),
        owner: owner === null ? null : addressWord(owner),
        paused: paused === null ? null : BigInt(paused) === 1n,
        implementation,
        admin,
        beacon,
        legacyImplementation,
        legacyAdmin,
      };
    },
  };
}
