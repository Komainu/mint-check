/**
 * 6号商品 Base Token Check の本体。
 * Base の ERC-20 トークンを読み、買う前に知っておきたい「誰が何を変えられるか」の事実だけを返す。
 * 買う／避けるの判断はしない。読めなかった項目は null にして notMeasured に理由を書く。
 */
import { getAddress, zeroAddress, type Address, type Hex, type PublicClient } from "viem";
import { hasSelector, lookupSourcify, minimalProxyTarget } from "../mint-check/checks";

export type OwnerKind = "renounced" | "single_key" | "contract" | null;

export interface TokenCheckResult {
  address: Address;
  chain: "base";
  checkedAt: string;
  token: {
    isContract: boolean;
    looksLikeErc20: boolean;
    name: string | null;
    symbol: string | null;
    decimals: number | null;
    totalSupply: string | null;
    totalSupplyRaw: string | null;
  };
  code: {
    bytecodeSize: number;
    sourceVerified: boolean | null;
    deployer: Address | null;
    isProxy: boolean;
    proxyKind: "eip1967" | "eip1167_minimal" | null;
    implementation: Address | null;
    proxyAdmin: Address | null;
  };
  control: {
    owner: Address | null;
    ownerKind: OwnerKind;
    multisig: { type: "safe"; threshold: number; ownerCount: number } | null;
    /** 作成者・オーナーが持っている割合（総発行量に対する%） */
    insiderShare: { holder: Address; role: "owner" | "deployer"; percent: number }[];
  };
  /** バイトコード中の関数名の一致から見た「オーナー側が使えそうな操作」 */
  capabilities: {
    canMint: boolean | null;
    canPause: boolean | null;
    canBlacklist: boolean | null;
    canChangeFees: boolean | null;
    hasTradingSwitch: boolean | null;
    canLimitTxOrWallet: boolean | null;
    canExcludeFromFees: boolean | null;
    matchedFunctions: string[];
  };
  flags: { code: string; note: string }[];
  notMeasured: { item: string; reason: string }[];
  disclaimer: string;
}

const DISCLAIMER =
  "On-chain facts and bytecode heuristics only. Not an audit, not a honeypot simulation, not financial advice.";

const SLOT_IMPL = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc" as Hex;
const SLOT_ADMIN = "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103" as Hex;

const ERC20_ABI = [
  { type: "function", name: "name", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "symbol", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  { type: "function", name: "totalSupply", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "owner", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ type: "uint256" }] },
] as const;

const SAFE_ABI = [
  { type: "function", name: "getThreshold", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "getOwners", stateMutability: "view", inputs: [], outputs: [{ type: "address[]" }] },
] as const;

type Group = "mint" | "pause" | "blacklist" | "fees" | "tradingSwitch" | "limits" | "excludeFees";

/** 探す関数。名前が違う自作の関数は見つからないので「false＝見つからない」であって「できない」ではない */
export const WATCHED: { group: Group; sig: string }[] = [
  { group: "mint", sig: "function mint(address,uint256)" },
  { group: "mint", sig: "function mint(uint256)" },
  { group: "mint", sig: "function mintTo(address,uint256)" },
  { group: "mint", sig: "function issue(uint256)" },
  { group: "pause", sig: "function pause()" },
  { group: "pause", sig: "function unpause()" },
  { group: "pause", sig: "function setPaused(bool)" },
  { group: "blacklist", sig: "function blacklist(address)" },
  { group: "blacklist", sig: "function addToBlacklist(address)" },
  { group: "blacklist", sig: "function setBlacklist(address,bool)" },
  { group: "blacklist", sig: "function blacklistAddress(address,bool)" },
  { group: "blacklist", sig: "function setBots(address[],bool)" },
  { group: "blacklist", sig: "function addBots(address[])" },
  { group: "blacklist", sig: "function blockAddress(address)" },
  { group: "fees", sig: "function setFee(uint256)" },
  { group: "fees", sig: "function setFees(uint256,uint256)" },
  { group: "fees", sig: "function setTaxes(uint256,uint256)" },
  { group: "fees", sig: "function setTax(uint256)" },
  { group: "fees", sig: "function setBuyFee(uint256)" },
  { group: "fees", sig: "function setSellFee(uint256)" },
  { group: "fees", sig: "function updateBuyFees(uint256,uint256,uint256)" },
  { group: "fees", sig: "function updateSellFees(uint256,uint256,uint256)" },
  { group: "fees", sig: "function setBuyTax(uint256)" },
  { group: "fees", sig: "function setSellTax(uint256)" },
  { group: "tradingSwitch", sig: "function enableTrading()" },
  { group: "tradingSwitch", sig: "function openTrading()" },
  { group: "tradingSwitch", sig: "function setTradingEnabled(bool)" },
  { group: "tradingSwitch", sig: "function startTrading()" },
  { group: "limits", sig: "function setMaxTxAmount(uint256)" },
  { group: "limits", sig: "function setMaxWalletSize(uint256)" },
  { group: "limits", sig: "function setMaxWallet(uint256)" },
  { group: "limits", sig: "function updateMaxTxnAmount(uint256)" },
  { group: "limits", sig: "function updateMaxWalletAmount(uint256)" },
  { group: "limits", sig: "function removeLimits()" },
  { group: "excludeFees", sig: "function excludeFromFees(address,bool)" },
  { group: "excludeFees", sig: "function setExcludedFromFee(address,bool)" },
  { group: "excludeFees", sig: "function excludeFromFee(address)" },
];

async function tryRead<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch {
    return null;
  }
}

function slotToAddress(value: Hex | null | undefined): Address | null {
  if (!value || value.length < 66) return null;
  const a = ("0x" + value.slice(26)) as Address;
  return a.toLowerCase() === zeroAddress ? null : getAddress(a);
}

/** 整数の最小単位を小数の文字列に（丸めない） */
export function formatUnits(raw: bigint, decimals: number): string {
  const s = raw.toString().padStart(decimals + 1, "0");
  const whole = s.slice(0, s.length - decimals) || "0";
  const frac = decimals ? s.slice(s.length - decimals).replace(/0+$/, "") : "";
  return frac ? `${whole}.${frac}` : whole;
}

const DEAD = new Set(["0x000000000000000000000000000000000000dead", zeroAddress]);

export async function runTokenCheck(
  rawAddress: string,
  client: PublicClient,
  opts: { sourcify?: boolean } = {},
): Promise<TokenCheckResult> {
  const address = getAddress(rawAddress);
  const flags: TokenCheckResult["flags"] = [];
  const notMeasured: TokenCheckResult["notMeasured"] = [];
  const code = (await client.getCode({ address })) ?? "0x";
  const isContract = code !== "0x";

  const result: TokenCheckResult = {
    address,
    chain: "base",
    checkedAt: new Date().toISOString(),
    token: { isContract, looksLikeErc20: false, name: null, symbol: null, decimals: null, totalSupply: null, totalSupplyRaw: null },
    code: {
      bytecodeSize: isContract ? (code.length - 2) / 2 : 0,
      sourceVerified: null,
      deployer: null,
      isProxy: false,
      proxyKind: null,
      implementation: null,
      proxyAdmin: null,
    },
    control: { owner: null, ownerKind: null, multisig: null, insiderShare: [] },
    capabilities: {
      canMint: null,
      canPause: null,
      canBlacklist: null,
      canChangeFees: null,
      hasTradingSwitch: null,
      canLimitTxOrWallet: null,
      canExcludeFromFees: null,
      matchedFunctions: [],
    },
    flags,
    notMeasured,
    disclaimer: DISCLAIMER,
  };
  if (!isContract) {
    flags.push({ code: "NOT_A_CONTRACT", note: "This address has no code on Base." });
    return result;
  }

  const read = <T>(functionName: (typeof ERC20_ABI)[number]["name"], args?: readonly unknown[]) =>
    tryRead(() => client.readContract({ address, abi: ERC20_ABI, functionName, args } as never) as Promise<T>);

  const [name, symbol, decimals, supply, owner, implSlot, adminSlot, source] = await Promise.all([
    read<string>("name"),
    read<string>("symbol"),
    read<number>("decimals"),
    read<bigint>("totalSupply"),
    read<Address>("owner"),
    tryRead(() => client.getStorageAt({ address, slot: SLOT_IMPL })),
    tryRead(() => client.getStorageAt({ address, slot: SLOT_ADMIN })),
    opts.sourcify === false ? Promise.resolve(null) : lookupSourcify(address),
  ]);

  result.token.name = name;
  result.token.symbol = symbol;
  result.token.decimals = decimals != null ? Number(decimals) : null;
  result.token.looksLikeErc20 = decimals != null && supply != null;
  if (supply != null) {
    result.token.totalSupplyRaw = supply.toString();
    result.token.totalSupply = decimals != null ? formatUnits(supply, Number(decimals)) : null;
  }
  if (!result.token.looksLikeErc20) {
    flags.push({ code: "NOT_ERC20", note: "decimals()/totalSupply() did not answer; this may not be an ERC-20 token." });
  }

  // ソース公開と作成者
  if (source) {
    result.code.sourceVerified = source.verified;
    result.code.deployer = source.deployer;
  } else {
    notMeasured.push({ item: "code.sourceVerified", reason: "Sourcify could not be reached." });
  }
  if (result.code.sourceVerified === false) flags.push({ code: "SOURCE_NOT_VERIFIED", note: "Source code is not verified on Sourcify." });

  // プロキシ
  let logicCode: Hex = code;
  const minimal = minimalProxyTarget(code);
  const impl = slotToAddress(implSlot);
  if (minimal) {
    Object.assign(result.code, { isProxy: true, proxyKind: "eip1167_minimal", implementation: minimal });
  } else if (impl) {
    Object.assign(result.code, { isProxy: true, proxyKind: "eip1967", implementation: impl, proxyAdmin: slotToAddress(adminSlot) });
    flags.push({ code: "UPGRADEABLE", note: "EIP-1967 proxy: the token's logic can be replaced by whoever controls the upgrade." });
  }
  if (result.code.implementation) {
    const implCode = await tryRead(() => client.getCode({ address: result.code.implementation! }));
    if (implCode && implCode !== "0x") logicCode = implCode;
    else notMeasured.push({ item: "capabilities", reason: "Implementation code could not be read; only the proxy was scanned." });
  }

  // オーナーの種類
  if (owner != null) {
    if (DEAD.has(owner.toLowerCase())) {
      result.control.ownerKind = "renounced";
    } else {
      result.control.owner = getAddress(owner);
      const ownerCode = await tryRead(async () => (await client.getCode({ address: owner })) ?? "0x");
      if (ownerCode == null) notMeasured.push({ item: "control.ownerKind", reason: "Owner code could not be read." });
      else if (ownerCode === "0x" || ownerCode.toLowerCase().startsWith("0xef0100")) result.control.ownerKind = "single_key";
      else {
        result.control.ownerKind = "contract";
        const [threshold, owners] = await Promise.all([
          tryRead(() => client.readContract({ address: owner, abi: SAFE_ABI, functionName: "getThreshold" }) as Promise<bigint>),
          tryRead(() => client.readContract({ address: owner, abi: SAFE_ABI, functionName: "getOwners" }) as Promise<readonly Address[]>),
        ]);
        if (threshold != null && owners) result.control.multisig = { type: "safe", threshold: Number(threshold), ownerCount: owners.length };
      }
    }
  } else {
    notMeasured.push({ item: "control.owner", reason: "No owner() function; control may use roles or nothing at all." });
  }

  // 関数名の一致
  const groups: Record<Group, string[]> = { mint: [], pause: [], blacklist: [], fees: [], tradingSwitch: [], limits: [], excludeFees: [] };
  for (const w of WATCHED) if (hasSelector(logicCode, w.sig)) groups[w.group].push(w.sig.replace("function ", ""));
  const c = result.capabilities;
  c.canMint = groups.mint.length > 0;
  c.canPause = groups.pause.length > 0;
  c.canBlacklist = groups.blacklist.length > 0;
  c.canChangeFees = groups.fees.length > 0;
  c.hasTradingSwitch = groups.tradingSwitch.length > 0;
  c.canLimitTxOrWallet = groups.limits.length > 0;
  c.canExcludeFromFees = groups.excludeFees.length > 0;
  c.matchedFunctions = Object.values(groups).flat();

  const keyHolder = result.control.ownerKind === "renounced" ? null : result.control.ownerKind;
  const who = keyHolder === "single_key" ? "a single key" : keyHolder === "contract" ? "a contract" : "an owner/role";
  if (c.canMint) flags.push({ code: "CAN_MINT", note: `A mint function exists; ${who} may be able to create new supply.` });
  if (c.canPause) flags.push({ code: "CAN_PAUSE", note: "A pause function exists; transfers may be stoppable." });
  if (c.canBlacklist) flags.push({ code: "CAN_BLACKLIST", note: "A blacklist/bot function exists; specific addresses may be blocked from selling." });
  if (c.canChangeFees) flags.push({ code: "CAN_CHANGE_FEES", note: "A fee/tax setter exists; buy/sell tax may be changed after you buy." });
  if (c.hasTradingSwitch) flags.push({ code: "TRADING_SWITCH", note: "A trading on/off switch exists." });
  if (result.control.ownerKind === "single_key") flags.push({ code: "OWNER_SINGLE_KEY", note: "owner() is a single key (EOA)." });
  if (result.control.ownerKind === "renounced") flags.push({ code: "OWNERSHIP_RENOUNCED", note: "owner() is the zero/dead address." });

  // 作成者・オーナーの保有割合
  if (supply != null && supply > 0n) {
    const insiders: { holder: Address; role: "owner" | "deployer" }[] = [];
    if (result.control.owner) insiders.push({ holder: result.control.owner, role: "owner" });
    if (result.code.deployer && result.code.deployer !== result.control.owner) insiders.push({ holder: result.code.deployer, role: "deployer" });
    for (const i of insiders) {
      const bal = await read<bigint>("balanceOf", [i.holder]);
      if (bal == null) continue;
      const percent = Number((bal * 1_000_000n) / supply) / 10_000;
      result.control.insiderShare.push({ ...i, percent });
      if (percent >= 10) flags.push({ code: "INSIDER_LARGE_SHARE", note: `The ${i.role} holds ${percent}% of the supply.` });
    }
  }

  notMeasured.push(
    { item: "holders", reason: "Full holder distribution needs an indexer; only owner and deployer balances are read." },
    { item: "liquidity", reason: "DEX liquidity and LP lock are not checked." },
    { item: "sellability", reason: "No buy/sell simulation, so actual taxes and honeypot behaviour are not measured." },
  );
  return result;
}
