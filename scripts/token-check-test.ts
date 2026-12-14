/**
 * Base Token Check のテスト: npx tsx scripts/token-check-test.ts
 * 外には接続しない。チェーンの答えは偽物（税・ブラックリストつきのミームトークンと、オーナー放棄・プロキシのトークン）。
 */
import { createPublicClient, custom, encodeAbiParameters, encodeFunctionData, parseAbi, toFunctionSelector, type PublicClient } from "viem";
import { base } from "viem/chains";
import { runTokenCheck, formatUnits } from "../lib/products/base-token-check/checks";
import { baseTokenCheck } from "../lib/products/base-token-check/product";

let failed = 0;
const expect = (label: string, ok: boolean) => {
  console.log((ok ? "OK  " : "NG  ") + label);
  if (!ok) failed++;
};
const abi = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function totalSupply() view returns (uint256)",
  "function owner() view returns (address)",
  "function balanceOf(address) view returns (uint256)",
  "function getThreshold() view returns (uint256)",
  "function getOwners() view returns (address[])",
]);
const call = (functionName: string, args: unknown[] = []) => encodeFunctionData({ abi, functionName, args } as never).toLowerCase();
const ret = (types: string[], values: unknown[]) => encodeAbiParameters(types.map(type => ({ type })), values as never);
const push4 = (sig: string) => "63" + toFunctionSelector(sig).slice(2);

const MEME = "0x1111111111111111111111111111111111111111";
const OWNER = "0x2222222222222222222222222222222222222222";
const PROXY = "0x3333333333333333333333333333333333333333";
const IMPL = "0x4444444444444444444444444444444444444444";
const SAFE = "0x5555555555555555555555555555555555555555";
const SAFE_TOKEN = "0x6666666666666666666666666666666666666666";
const SUPPLY = 1_000_000_000n * 10n ** 18n;
const IMPL_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";

const code: Record<string, string> = {
  [MEME]: "0x6080" + push4("function setBots(address[],bool)") + push4("function setTaxes(uint256,uint256)") + push4("function openTrading()") + push4("function removeLimits()") + "00",
  [PROXY]: "0x60806040",
  [IMPL]: "0x6080" + push4("function mint(address,uint256)") + push4("function pause()") + "00",
  [SAFE]: "0x608060405260",
  [SAFE_TOKEN]: "0x6080" + push4("function mint(address,uint256)") + "00",
  [OWNER]: "0x",
};
const calls: Record<string, Record<string, string>> = {
  [MEME]: {
    [call("name")]: ret(["string"], ["Meme"]),
    [call("symbol")]: ret(["string"], ["MEME"]),
    [call("decimals")]: ret(["uint8"], [18]),
    [call("totalSupply")]: ret(["uint256"], [SUPPLY]),
    [call("owner")]: ret(["address"], [OWNER]),
    [call("balanceOf", [OWNER])]: ret(["uint256"], [SUPPLY / 8n]),
  },
  [PROXY]: {
    [call("decimals")]: ret(["uint8"], [6]),
    [call("totalSupply")]: ret(["uint256"], [5_000_000n]),
    [call("owner")]: ret(["address"], ["0x000000000000000000000000000000000000dEaD"]),
  },
  [SAFE_TOKEN]: {
    [call("decimals")]: ret(["uint8"], [18]),
    [call("totalSupply")]: ret(["uint256"], [SUPPLY]),
    [call("owner")]: ret(["address"], [SAFE]),
    [call("balanceOf", [SAFE])]: ret(["uint256"], [0n]),
  },
  [SAFE]: {
    [call("getThreshold")]: ret(["uint256"], [2n]),
    [call("getOwners")]: ret(["address[]"], [[OWNER, IMPL, MEME]]),
  },
};
const client = createPublicClient({
  chain: base,
  transport: custom({
    async request({ method, params }: { method: string; params: unknown[] }) {
      if (method === "eth_chainId") return "0x2105";
      if (method === "eth_getCode") return code[String(params[0]).toLowerCase()] ?? "0x";
      if (method === "eth_getStorageAt") {
        const [a, slot] = params as string[];
        if (a.toLowerCase() === PROXY && slot.toLowerCase() === IMPL_SLOT) return "0x" + IMPL.slice(2).padStart(64, "0");
        return "0x" + "0".repeat(64);
      }
      if (method === "eth_call") {
        const p = params[0] as { to: string; data: string };
        const r = calls[p.to.toLowerCase()]?.[p.data.toLowerCase()];
        if (!r) throw new Error("execution reverted");
        return r;
      }
      throw new Error("unexpected " + method);
    },
  }),
}) as PublicClient;

async function main() {
const meme = await runTokenCheck(MEME, client, { sourcify: false });
expect("ERC-20 と認識し、発行量を小数で返す", meme.token.looksLikeErc20 && meme.token.totalSupply === "1000000000" && meme.token.symbol === "MEME");
expect("オーナーは単独の鍵", meme.control.ownerKind === "single_key");
expect("オーナーの保有 12.5% と INSIDER_LARGE_SHARE", meme.control.insiderShare[0]?.percent === 12.5 && meme.flags.some(f => f.code === "INSIDER_LARGE_SHARE"));
expect("ブラックリスト・税の変更・取引の切替・上限を見つける", !!meme.capabilities.canBlacklist && !!meme.capabilities.canChangeFees && !!meme.capabilities.hasTradingSwitch && !!meme.capabilities.canLimitTxOrWallet);
expect("ミントと一時停止は見つからない", meme.capabilities.canMint === false && meme.capabilities.canPause === false);
expect("売れるかどうかは測っていないと書く", meme.notMeasured.some(n => n.item === "sellability"));

const proxy = await runTokenCheck(PROXY, client, { sourcify: false });
expect("EIP-1967 プロキシと実装先", proxy.code.isProxy && proxy.code.implementation?.toLowerCase() === IMPL && proxy.flags.some(f => f.code === "UPGRADEABLE"));
expect("実装側のコードでミント・一時停止を見つける", !!proxy.capabilities.canMint && !!proxy.capabilities.canPause);
expect("オーナー放棄（dead）", proxy.control.ownerKind === "renounced" && proxy.flags.some(f => f.code === "OWNERSHIP_RENOUNCED"));
expect("decimals 6 の発行量", proxy.token.totalSupply === "5");

const safe = await runTokenCheck(SAFE_TOKEN, client, { sourcify: false });
expect("Safe（3人中2人）", safe.control.ownerKind === "contract" && safe.control.multisig?.threshold === 2 && safe.control.multisig.ownerCount === 3);

const eoa = await runTokenCheck(OWNER, client, { sourcify: false });
expect("コードのない住所は NOT_A_CONTRACT", !eoa.token.isContract && eoa.flags[0]?.code === "NOT_A_CONTRACT");

expect("formatUnits", formatUnits(1234500n, 6) === "1.2345" && formatUnits(0n, 18) === "0" && formatUnits(10n ** 18n, 18) === "1");
const bad = await baseTokenCheck.run({ address: "nope" });
expect("不正な住所は 400（課金なし）", bad.status === 400);
expect("説明文は500字以内、タグ5個以内", baseTokenCheck.description.length <= 500 && baseTokenCheck.tags.length <= 5);

console.log(failed ? `\n${failed} 件失敗` : "\nすべて通過");
process.exit(failed ? 1 : 0);
}
void main();
