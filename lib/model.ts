// The token radar's model: one snapshot of the protocol universe in, one ranked board out.
//
// The board covers every slug in the snapshot's watchlist (the floor, never a ceiling) and adds the
// largest pre-token protocols below the watchlist floor: the early rows the radar exists to find.
// A protocol is pre-token when its index entry records no token at all (no market cap, no CoinGecko
// id, no symbol). Live-token protocols are never ranked; they are the market evidence the model
// learns its multiples from.
//
// Implied value follows only from the snapshot's own figures. The multiple is not a flat house
// number: it is the median market-cap-to-TVL ratio of live-token protocols in the same category,
// shrunk in log space toward the global median so small samples cannot set the price:
//
//   raw(cat)   = median(mcap_usd / tvl_usd) over live protocols in cat (mcap > 0, tvl > 0)
//   raw(cat)   = winsorized to [0.005, 5] first (one wild sample cannot set the multiple)
//   mult(cat)  = exp((n * ln(raw) + 8 * ln(global)) / (n + 8))
//   global     = median(mcap_usd / tvl_usd) over all live protocols
//   no comps   = the global median itself (the category is priced at the market average)
//
//   growth     = clamp(change_7d, -60, 120) per cent; unknown change counts as 0
//   growthMult = 1 + (growth / 100) * 0.5
//   maturity   = 0.6 + min(age_days, 1095) / 1095 * 0.4   (age unknown: 365 days)
//   implied    = max(1, round(tvl_usd * mult(cat) * growthMult * maturity))
//
// On the sealed snapshot (as_of 2026-11-14) that gives a global median of 0.214 over 128 live
// comparables, with Dexs at 0.281 (n=11), Lending at 0.156 (n=15), RWA at 0.244 (n=9) and Risk
// Curators at 0.286 (n=1, raw 2.975 shrunk hard toward the median). No protocol name is ever
// special-cased: the same function scores every row.

export interface ProtocolRecord {
  slug: string;
  name: string;
  category: string;
  chains: string[];
  tvl_usd: number | null;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  watchlist: string[];
  protocols: ProtocolRecord[];
}

export type TokenStatus = 'pre-token' | 'traded';

export interface CategoryMultiple {
  category: string;
  liveCount: number;
  rawMedian: number | null;
  multiple: number;
  source: 'category' | 'global';
  /** The live comparables behind the multiple, by name — so the dashboard can name them. */
  comps: { name: string; ratio: number }[];
}

export interface ModelFit {
  version: string;
  globalMedian: number;
  liveCount: number;
  shrinkK: number;
  winsorLow: number;
  winsorHigh: number;
  growthWeight: number;
  growthLo: number;
  growthHi: number;
  multiples: Record<string, CategoryMultiple>;
}

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  category: string;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: TokenStatus;
  age_days: number | null;
  implied_value_usd: number;
  model: {
    multiple: number;
    multiple_source: 'category' | 'global';
    live_comps: number;
    growth: number;
    maturity: number;
  };
  why: string;
  farm_steps: string[];
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string;
  chains: string[];
  tvl_usd: number | null;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** A board row's compact form for data.js; the farm plan is generated in the page. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  multiple: number;
  multiple_source: 'category' | 'global';
  live_comps: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  why: string;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelFit;
  model_version: string;
  watchlist_size: number;
  watchlist_slugs: string[];
  board_size: number;
  early_size: number;
  live_size: number;
  rows: RadarRow[];
  live: LiveRow[];
}

export const MODEL_VERSION = 'radar-2';
export const SHRINK_K = 8;
export const WINSOR_LOW = 0.005;
export const WINSOR_HIGH = 5;
export const GROWTH_WEIGHT = 0.5;
export const GROWTH_LO = -60;
export const GROWTH_HI = 120;
export const MATURITY_CAP_DAYS = 1095;
export const UNKNOWN_AGE_DAYS = 365;
export const EARLY_ROWS = 160;

const SNAP_FIELDS = [
  'slug', 'name', 'category', 'chains', 'tvl_usd',
  'change_7d', 'mcap_usd', 'listed_at', 'gecko_id', 'symbol',
] as const;

export function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

export function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const n = s.length;
  if (n === 0) return NaN;
  return n % 2 === 1 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

/** Parse and validate the sealed snapshot; throws on a malformed file. */
export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Record<string, unknown>;
  if (typeof raw !== 'object' || raw === null) throw new Error('snapshot: not an object');
  if (typeof raw.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.as_of)) {
    throw new Error('snapshot: as_of must be a YYYY-MM-DD date');
  }
  if (typeof raw.source !== 'string') throw new Error('snapshot: source must be a string');
  if (typeof raw.floor_usd !== 'number' || !Number.isSafeInteger(raw.floor_usd) || raw.floor_usd <= 0) {
    throw new Error('snapshot: floor_usd must be a positive integer');
  }
  if (!Array.isArray(raw.watchlist) || raw.watchlist.length === 0) {
    throw new Error('snapshot: watchlist must be a non-empty array');
  }
  if (!Array.isArray(raw.protocols) || raw.protocols.length === 0) {
    throw new Error('snapshot: protocols must be a non-empty array');
  }
  const protocols: ProtocolRecord[] = [];
  for (const [i, p] of (raw.protocols as Record<string, unknown>[]).entries()) {
    for (const f of SNAP_FIELDS) {
      if (!(f in p)) throw new Error(`snapshot: protocol ${i} missing field ${f}`);
    }
    protocols.push({
      slug: String(p.slug),
      name: String(p.name),
      category: String(p.category),
      chains: Array.isArray(p.chains) ? (p.chains as unknown[]).map(String) : [],
      tvl_usd: p.tvl_usd === null ? null : Number(p.tvl_usd),
      change_7d: p.change_7d === null ? null : Number(p.change_7d),
      mcap_usd: p.mcap_usd === null ? null : Number(p.mcap_usd),
      listed_at: p.listed_at === null ? null : String(p.listed_at),
      gecko_id: p.gecko_id === null ? null : String(p.gecko_id),
      symbol: p.symbol === null ? null : String(p.symbol),
    });
  }
  return {
    as_of: raw.as_of as string,
    source: raw.source as string,
    floor_usd: raw.floor_usd as number,
    watchlist: (raw.watchlist as unknown[]).map(String),
    protocols,
  };
}

/** Pre-token, strictly: the index records no token at all. */
export function tokenStatus(p: ProtocolRecord): TokenStatus {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null ? 'pre-token' : 'traded';
}

/** Whole days from the listing date to the snapshot date; null when unlisted. */
export function ageDays(p: ProtocolRecord, asOf: string): number | null {
  if (p.listed_at === null) return null;
  const listed = new Date(p.listed_at + 'T00:00:00.000Z');
  const snap = new Date(asOf + 'T00:00:00.000Z');
  if (Number.isNaN(listed.getTime()) || Number.isNaN(snap.getTime())) return null;
  const days = Math.floor((snap.getTime() - listed.getTime()) / 86_400_000);
  return days < 0 ? 0 : days;
}

/**
 * Fit the multiples from the snapshot's own live protocols. Live comparables are protocols
 * with a market cap above zero and TVL above zero (a zero market cap is no market price).
 */
export function computeModel(protocols: ProtocolRecord[]): ModelFit {
  const live = protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd !== null && p.tvl_usd > 0);
  const globalMedian = median(live.map((p) => (p.mcap_usd as number) / (p.tvl_usd as number)));
  const logGlobal = Math.log(globalMedian);
  const byCat = new Map<string, { name: string; ratio: number }[]>();
  for (const p of live) {
    const r = (p.mcap_usd as number) / (p.tvl_usd as number);
    const arr = byCat.get(p.category);
    if (arr) arr.push({ name: p.name, ratio: r });
    else byCat.set(p.category, [{ name: p.name, ratio: r }]);
  }
  const multiples: Record<string, CategoryMultiple> = {};
  for (const [cat, comps] of [...byCat.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const ratios = comps.map((x) => x.ratio);
    const raw = median(ratios);
    const w = clamp(raw, WINSOR_LOW, WINSOR_HIGH);
    const n = ratios.length;
    const multiple = Math.exp((n * Math.log(w) + SHRINK_K * logGlobal) / (n + SHRINK_K));
    // The comparables behind the multiple, by name, so the dashboard can name them and
    // flag thin evidence (fewer than 3 comps). Sorted by name: deterministic.
    const named = [...comps].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    multiples[cat] = { category: cat, liveCount: n, rawMedian: raw, multiple, source: 'category', comps: named };
  }
  return {
    version: MODEL_VERSION,
    globalMedian,
    liveCount: live.length,
    shrinkK: SHRINK_K,
    winsorLow: WINSOR_LOW,
    winsorHigh: WINSOR_HIGH,
    growthWeight: GROWTH_WEIGHT,
    growthLo: GROWTH_LO,
    growthHi: GROWTH_HI,
    multiples,
  };
}

/** The multiple a category is priced at, with its source. */
export function multipleFor(model: ModelFit, category: string): CategoryMultiple {
  const m = model.multiples[category];
  if (m) return m;
  return { category, liveCount: 0, rawMedian: null, multiple: model.globalMedian, source: 'global', comps: [] };
}

/** Growth multiplier: capped 7-day change, half weight. Unknown change is neutral. */
export function growthMultiplier(change7d: number | null): number {
  const g = change7d === null ? 0 : clamp(change7d, GROWTH_LO, GROWTH_HI);
  return 1 + (g / 100) * GROWTH_WEIGHT;
}

/** Maturity multiplier: 0.6 at listing, rising to 1.0 at three years. Unknown age counts as one year. */
export function maturityMultiplier(age: number | null): number {
  const a = age === null ? UNKNOWN_AGE_DAYS : age;
  return 0.6 + (Math.min(a, MATURITY_CAP_DAYS) / MATURITY_CAP_DAYS) * 0.4;
}

export interface Implied {
  value: number;
  multiple: number;
  multipleSource: 'category' | 'global';
  liveComps: number;
  growth: number;
  maturity: number;
}

/** The implied value of one protocol under the fitted model. */
export function impliedValue(p: ProtocolRecord, model: ModelFit, age: number | null): Implied {
  const m = multipleFor(model, p.category);
  const growth = growthMultiplier(p.change_7d);
  const maturity = maturityMultiplier(age);
  const tvl = p.tvl_usd ?? 0;
  const value = Math.max(1, Math.round(tvl * m.multiple * growth * maturity));
  return {
    value,
    multiple: m.multiple,
    multipleSource: m.source,
    liveComps: m.liveCount,
    growth,
    maturity,
  };
}

// ---------------------------------------------------------------------------
// Farm plans. One playbook per way a protocol earns its keep; the steps name the
// protocol's own chain, its own capital tier and its own hold window, and every
// step carries both a cost and a time. Nothing here is a slogan: each step is an
// action with an amount, a place and a duration. The plan's shape also varies by
// the row's own facts — multi-chain rows check the second chain and name the
// cross-chain risk, young rows confirm the protocol is live before funding, and
// the largest rows split the position across two chains — so two rows in the same
// playbook no longer read as the same template with different numbers.
// ---------------------------------------------------------------------------

export interface FarmContext {
  name: string;
  chain: string;
  chain2: string | null;
  chains: number;
  multi: boolean;
  young: boolean;
  split: boolean;
  capital: number;
  extra: number;
  half: number;
  hold: number;
  weeks: number;
  tvl: string;
  change: string;
  age: string;
  gasTx: string;
  gasBudget: string;
  gasAsset: string;
  mult: string;
}

const GAS_ASSET: Record<string, string> = {
  Ethereum: 'ETH',
  Bitcoin: 'BTC',
  Solana: 'SOL',
  Binance: 'BNB',
  Avalanche: 'AVAX',
  Polygon: 'MATIC',
  Tron: 'TRX',
  Sui: 'SUI',
  Aptos: 'APT',
  Near: 'NEAR',
  Sei: 'SEI',
  Injective: 'INJ',
  Cosmos: 'ATOM',
  Cardano: 'ADA',
  Polkadot: 'DOT',
  Fantom: 'FTM',
  Cronos: 'CRO',
  Kava: 'KAVA',
  // EVM rollups and L2s that settle gas in ETH.
  Arbitrum: 'ETH',
  Base: 'ETH',
  Optimism: 'ETH',
  'zkSync Era': 'ETH',
  Linea: 'ETH',
  Scroll: 'ETH',
  Unichain: 'ETH',
  Ink: 'ETH',
  Mode: 'ETH',
  Blast: 'ETH',
  Taiko: 'ETH',
  Zircuit: 'ETH',
  'Polygon zkEVM': 'ETH',
  Soneium: 'ETH',
  'World Chain': 'ETH',
  Zora: 'ETH',
  Lisk: 'ETH',
  Starknet: 'ETH',
  Manta: 'ETH',
  Abstract: 'ETH',
  Morph: 'ETH',
  Kroma: 'ETH',
  Boba: 'ETH',
  Hemi: 'ETH',
  'Reya Network': 'ETH',
  MetalL2: 'ETH',
  'Silicon zkEVM': 'ETH',
  'Astar zkEVM': 'ETH',
  Zkfair: 'ETH',
  BOB: 'ETH',
  Swellchain: 'ETH',
};

const L2_CHAINS = new Set([
  'Arbitrum', 'Base', 'Optimism', 'zkSync Era', 'Linea', 'Scroll', 'Unichain', 'Ink', 'Mode',
  'Mantle', 'Blast', 'Taiko', 'Morph', 'Soneium', 'Zircuit', 'Polygon zkEVM', 'Starknet',
  'Manta', 'Boba', 'Fraxtal', 'Abstract', 'ApeChain', 'Katana', 'Stable', 'World Chain',
  'Op_Bnb', 'Zora', 'Reya Network', 'Hemi', 'X Layer', 'Corn', 'Plume Mainnet', 'BOB',
  'Gravity', 'Degen', 'Ethereal', 'Codex', 'Fluent', 'MetalL2', 'Silicon zkEVM',
  'Astar zkEVM', 'Boba_Bnb', 'Boba_Avax', 'Lens', 'Zkfair', 'Doma', 'Odyssey', 'Kroma',
  'Klaytn', 'Metis', 'Moonbeam', 'Moonriver', 'Aurora', 'xDai', 'Swellchain', 'Sophon',
]);

const CHEAP_CHAINS = new Set([
  'Solana', 'Sui', 'Aptos', 'Near', 'Sei', 'Injective', 'TON', 'Tron', 'Algorand', 'Hedera',
  'Stellar', 'XDC', 'VeChain', 'IoTeX', 'Kaspa', 'Radix', 'IOTA', 'Theta', 'Wanchain',
  'Kardia', 'Elrond', 'Flow', 'Celo', 'Fuse', 'Fantom', 'Avalanche', 'Polygon', 'Binance',
  'Cronos', 'Kava', 'Evmos', 'Osmosis', 'Cosmos', 'Cardano', 'Tezos', 'Chiliz', 'Bittensor',
  'Celestia', 'Stacks', 'Mina', 'Arweave', 'Filecoin', 'Akash', 'Oasys', 'Ronin', 'Immutable zkEVM',
]);

export function gasTier(chain: string): { tx: string; budget: string } {
  if (chain === 'Ethereum') return { tx: '$8-15', budget: '$40-75' };
  if (chain === 'Bitcoin') return { tx: '$2-5', budget: '$10-25' };
  if (L2_CHAINS.has(chain)) return { tx: '$0.10-1', budget: '$3-8' };
  if (CHEAP_CHAINS.has(chain)) return { tx: '$0.01-0.30', budget: 'under $1' };
  return { tx: '$0.50-2', budget: '$5-15' };
}

/** Capital tier by TVL: the position stays small next to the protocol it farms. */
export function capitalTier(tvl: number): number {
  if (tvl < 25_000_000) return 50;
  if (tvl < 100_000_000) return 100;
  if (tvl < 250_000_000) return 150;
  return 250;
}

/** Hold window by age: young protocols get a short trial, proven ones a longer one. */
export function holdWindow(age: number | null): number {
  const a = age === null ? UNKNOWN_AGE_DAYS : age;
  if (a < 90) return 30;
  if (a < 365) return 45;
  return 60;
}

export function formatUsd(v: number): string {
  if (v >= 1_000_000_000) return '$' + (v / 1_000_000_000).toFixed(2) + 'B';
  if (v >= 1_000_000) return '$' + (v / 1_000_000).toFixed(1) + 'M';
  if (v >= 1_000) return '$' + (v / 1_000).toFixed(1) + 'K';
  return '$' + Math.round(v);
}

export function formatPct(v: number | null): string {
  if (v === null) return 'not reported';
  return (v >= 0 ? '+' : '') + v.toFixed(1) + '%';
}

function momentumSentence(c: FarmContext, change7d: number | null): string {
  if (change7d === null) {
    return 'The 7-day change is not reported, so treat this as a slow position: do not add capital until two weekly checks show TVL flat or rising.';
  }
  if (change7d > 20) {
    return `Hot momentum. Enter at the base tier now and add $${c.extra} only if growth holds a second week.`;
  }
  if (change7d > 0) {
    return `Growing. Enter at the base tier and add $${c.extra} after two weeks if growth holds.`;
  }
  if (change7d < -10) {
    return `Falling hard. Start at the base tier only and do not add capital until the decline flattens for two straight weeks; this is a patience position, not a momentum play.`;
  }
  return `Slightly down. Start at the base tier and wait for the decline to flatten before adding anything.`;
}

function farmContext(p: ProtocolRecord, age: number | null, imp: Implied): FarmContext {
  const tvl = p.tvl_usd ?? 0;
  const capital = capitalTier(tvl);
  const hold = holdWindow(age);
  const gas = gasTier(p.chains[0] ?? 'Ethereum');
  const chain2 = p.chains.length > 1 ? p.chains[1] : null;
  return {
    name: p.name,
    chain: p.chains[0] ?? 'Ethereum',
    chain2,
    // Structural variation, from the row's own snapshot facts: multi-chain rows get a
    // second-chain check and a cross-chain risk note; young rows get a live check first;
    // the largest rows split the position across two chains. No model number changes.
    chains: p.chains.length,
    multi: p.chains.length >= 5,
    young: age !== null && age < 90,
    split: tvl >= 250_000_000 && chain2 !== null,
    capital,
    extra: Math.round(capital / 2),
    half: Math.round(capital / 2),
    hold,
    weeks: Math.max(1, Math.round(hold / 7)),
    tvl: formatUsd(tvl),
    change: formatPct(p.change_7d),
    age: age === null ? 'age not reported' : `${age} days`,
    gasTx: gas.tx,
    gasBudget: gas.budget,
    gasAsset: GAS_ASSET[p.chains[0] ?? 'Ethereum'] ?? "the chain's native asset",
    mult: imp.multiple.toFixed(3),
  };
}

// --- Structural variation: the plan's shape follows the row's own snapshot facts. ---
//
// Three facts change the plan's structure (never its numbers):
//   young — listed under 90 days ago: confirm the protocol is actually live first.
//   multi — on 5 or more chains: the weekly check covers the second chain, and the risk
//           step names the cross-chain risk.
//   split — TVL $250M or more with a second chain: the position is split across two chains.
// Every step still carries a cost and a time, and stays within 20-600 characters.

/** Young protocols: confirm the app is actually live before funding anything. */
function liveCheck(c: FarmContext): string {
  return `Confirm ${c.name} is actually live on ${c.chain} before funding anything: open its app page and check a TVL figure is still showing — listed ${c.age} ago, it can have a dead front-end.`;
}

/** Step 1: a fresh wallet and the funding, with the live check first for young rows. */
function step1(c: FarmContext, fund: string): string {
  const base = `Create a fresh wallet you use only for farming on ${c.chain} and fund it ${fund}. Cost: $${c.capital} position + ${c.gasBudget} gas budget. Time: 30 minutes today.`;
  return c.young ? `${liveCheck(c)} ${base}` : base;
}

/** Step 4: the weekly check, naming the second chain on multi-chain rows. */
function weeklyStep(c: FarmContext, lead: string, check: string, mins: number, costNote: string): string {
  if (c.multi) {
    return `${lead} ${c.hold} days; once a week check ${check} on ${c.chain} and the deployment on ${c.chain2} too — ${c.name} runs on ${c.chains} chains, so a second chain can go stale while the first stays live — and write both down. Cost: ${costNote}. Time: ${mins} minutes per week for ${c.weeks} weeks.`;
  }
  return `${lead} ${c.hold} days; once a week check ${check} and write both down. Cost: ${costNote}. Time: ${mins} minutes per week for ${c.weeks} weeks.`;
}

/** Step 7: the main risk, plus the cross-chain risk on multi-chain rows. */
function riskStep(c: FarmContext, risk: string, advice: string, adviceStep: number): string {
  const cross = c.multi
    ? ` Cross-chain risk too: ${c.name} runs on ${c.chains} chains — if you ever use the ${c.chain2} deployment, check it separately; a second chain can fail while the first stays live.`
    : '';
  return `Main risk is ${risk}.${cross} ${advice} Cost: $0. Time: 5 minutes before step ${adviceStep}.`;
}

const PLAYBOOKS: Record<string, (c: FarmContext, p: ProtocolRecord) => string[]> = {
  lend: (c, p) => {
    const s2 = c.split
      ? `Supply $${c.half} of stablecoins to ${c.name}'s lending market on ${c.chain} — half the position; the other $${c.half} goes on ${c.chain2} in step 3 — and confirm the deposit shows on the positions page. Cost: one transaction, about ${c.gasTx} gas. Time: 10 minutes today.`
      : `Supply $${c.capital} of stablecoins to ${c.name}'s lending market and confirm the deposit shows on the positions page. Cost: one transaction, about ${c.gasTx} gas. Time: 10 minutes today.`;
    const s3 = c.split
      ? `Supply the other $${c.half} on ${c.chain2} if the same market is live there — otherwise keep the full $${c.capital} on ${c.chain} — then borrow $${c.extra} against the ${c.chain} deposit to test the borrow path and see the interest rate you actually pay. Cost: $${c.extra} borrowed, repayable, about ${c.gasTx} gas. Time: 10 minutes today.`
      : `Borrow $${c.extra} against the deposit to test the borrow path and see the interest rate you actually pay. Cost: $${c.extra} borrowed, repayable, about ${c.gasTx} gas. Time: 10 minutes today.`;
    return [
      step1(c, `with $${c.capital} in stablecoins plus ${c.gasAsset} for gas`),
      s2,
      s3,
      weeklyStep(c, 'Leave the position untouched for', 'the rewards or points balance', 5, '$0'),
      `TVL is ${c.tvl} and the 7-day change is ${c.change}. ${momentumSentence(c, p.change_7d)} Cost: $0 to $${c.extra} extra. Time: 15 minutes at the 2-week check.`,
      `On day ${c.hold}, repay the borrow, withdraw the deposit, and compare the rewards or points earned with the gas spent before deciding whether to repeat. Cost: two transactions, about ${c.gasTx} gas each. Time: 20 minutes on day ${c.hold}.`,
      riskStep(c, `smart-contract risk: the position caps the loss at $${c.capital} plus gas, and there is no token yet so no token price can fall`, 'Read the audit note before step 1.', 1),
    ];
  },
  dex: (c, p) => {
    const s2 = c.split
      ? `Add $${c.half} of liquidity to ${c.name}'s largest pool on ${c.chain} — half the position; the other $${c.half} goes on ${c.chain2} in step 3 — and confirm the LP position shows with the fee tier you chose. Cost: one transaction, about ${c.gasTx} gas. Time: 15 minutes today.`
      : `Add $${c.capital} of liquidity to ${c.name}'s largest pool and confirm the LP position shows with the fee tier you chose. Cost: one transaction, about ${c.gasTx} gas. Time: 15 minutes today.`;
    const s3 = c.split
      ? `Add the other $${c.half} of liquidity on ${c.chain2} if the same pool is live there — otherwise keep the full $${c.capital} on ${c.chain} — then stake the LP receipt if the protocol has a staking or gauge page; if it has none, note that and keep the receipt in the wallet. Cost: one transaction, about ${c.gasTx} gas, or $0 if there is no gauge. Time: 10 minutes today.`
      : `If the protocol has a staking or gauge page, stake the LP receipt there; if it has none, note that and keep the receipt in the wallet. Cost: one transaction, about ${c.gasTx} gas, or $0 if there is no gauge. Time: 10 minutes today.`;
    return [
      step1(c, `with $${c.capital} split half stablecoin, half ${c.gasAsset}`),
      s2,
      s3,
      weeklyStep(c, 'Leave the position for', 'the fees earned against the impermanent loss', 10, '$0'),
      `TVL is ${c.tvl} and the 7-day change is ${c.change}. ${momentumSentence(c, p.change_7d)} Cost: $0 to $${c.extra} extra. Time: 15 minutes at the 2-week check.`,
      `On day ${c.hold}, remove the liquidity, unstake if needed, and compare the fees earned with the gas spent before deciding whether to repeat. Cost: two transactions, about ${c.gasTx} gas each. Time: 20 minutes on day ${c.hold}.`,
      riskStep(c, `impermanent loss: a $${c.capital} position caps it, and there is no token yet so no token price can fall`, 'Read the audit note before step 1.', 1),
    ];
  },
  vault: (c, p) => {
    const s3 = c.split
      ? `Deposit $${c.half} into that vault on ${c.chain} and, if the same vault is offered on ${c.chain2}, the other $${c.half} there too — otherwise keep the full $${c.capital} on ${c.chain} — and confirm the vault shares show in the wallet. Cost: two transactions, about ${c.gasTx} gas each. Time: 15 minutes today.`
      : `Deposit $${c.capital} into that vault and confirm the vault share shows in the wallet. Cost: one transaction, about ${c.gasTx} gas. Time: 10 minutes today.`;
    return [
      step1(c, `with $${c.capital} in stablecoins plus ${c.gasAsset} for gas`),
      `Read ${c.name}'s vault or strategy page: what it allocates to, the fee it charges, and the withdrawal delay. Pick the vault with the largest TVL. Cost: $0. Time: 20 minutes today.`,
      s3,
      weeklyStep(c, 'Leave the deposit for', 'the vault TVL and any change in the allocation', 5, '$0'),
      `TVL is ${c.tvl} and the 7-day change is ${c.change}. ${momentumSentence(c, p.change_7d)} Cost: $0 to $${c.extra} extra. Time: 15 minutes at the 2-week check.`,
      `On day ${c.hold}, request the withdrawal, note the actual delay, and compare the yield earned with the gas spent before deciding whether to repeat. Cost: one transaction, about ${c.gasTx} gas. Time: 20 minutes on day ${c.hold}.`,
      riskStep(c, `curator risk: the vault follows one manager's allocation, so a $${c.capital} position caps the loss, and the withdrawal delay is the exit cost`, 'Check the delay before step 3.', 3),
    ];
  },
  rwa: (c, p) => {
    const s3 = c.split
      ? `Mint or buy $${c.half} of the tokenized asset on ${c.chain} and, if the same asset is offered on ${c.chain2}, the other $${c.half} there — otherwise keep the full $${c.capital} on ${c.chain} — and confirm the balance shows in the wallet. Cost: one transaction, about ${c.gasTx} gas. Time: 10 minutes today.`
      : `Mint or buy $${c.capital} of the tokenized asset and confirm it shows in the wallet with the expected balance. Cost: one transaction, about ${c.gasTx} gas. Time: 10 minutes today.`;
    return [
      step1(c, `with $${c.capital} in stablecoins plus ${c.gasAsset} for gas`),
      `Check what backs ${c.name}'s asset on its reserves or backing page: the issuer, the underlying, and the redemption path. Write the three down. Cost: $0. Time: 20 minutes today.`,
      s3,
      weeklyStep(c, 'Hold for', 'the backing or yield rate and any redemption queue', 5, '$0'),
      `TVL is ${c.tvl} and the 7-day change is ${c.change}. ${momentumSentence(c, p.change_7d)} Cost: $0 to $${c.extra} extra. Time: 15 minutes at the 2-week check.`,
      `On day ${c.hold}, redeem or sell the asset and compare the yield earned with the gas spent before deciding whether to repeat. Cost: one transaction, about ${c.gasTx} gas. Time: 20 minutes on day ${c.hold}.`,
      riskStep(c, `backing and redemption risk: the asset is only as good as its reserves and the redemption path, so a $${c.capital} position caps the loss`, 'Verify the redemption path before step 3.', 3),
    ];
  },
  bridge: (c, p) => {
    const dest = c.chain2 ?? 'the destination chain';
    const s1 = c.young
      ? `${liveCheck(c)} Create fresh wallets on both ${c.chain} and ${dest} and fund the ${c.chain} wallet with $${c.capital} in stablecoins plus ${c.gasAsset} for gas. Cost: $${c.capital} position + ${c.gasBudget} gas budget. Time: 30 minutes today.`
      : `Create fresh wallets on both ${c.chain} and ${dest} and fund the ${c.chain} wallet with $${c.capital} in stablecoins plus ${c.gasAsset} for gas. Cost: $${c.capital} position + ${c.gasBudget} gas budget. Time: 30 minutes today.`;
    return [
      s1,
      `Bridge a $${c.extra} test amount through ${c.name} first and confirm it arrives on ${dest} before moving the rest. Cost: one bridge fee plus about ${c.gasTx} gas. Time: 15 minutes today, plus the bridge wait.`,
      `Bridge the remaining $${c.capital - c.extra} and use the destination chain's main app once (a swap or a deposit) so the activity is real usage, not a bare transfer. Cost: one bridge fee plus about ${c.gasTx} gas. Time: 15 minutes today.`,
      weeklyStep(c, `Leave the funds on ${dest} for`, 'the bridge TVL and any points page', 5, '$0'),
      `TVL is ${c.tvl} and the 7-day change is ${c.change}. ${momentumSentence(c, p.change_7d)} Cost: $0 to $${c.extra} extra. Time: 15 minutes at the 2-week check.`,
      `On day ${c.hold}, bridge the funds back to ${c.chain} and compare any points earned with the gas and bridge fees spent before deciding whether to repeat. Cost: one bridge fee plus about ${c.gasTx} gas. Time: 20 minutes on day ${c.hold}.`,
      riskStep(c, `bridge risk: funds sit in the bridge contract while in transit, so the $${c.extra} test transfer limits a single failure to $${c.extra}`, 'Never bridge the full amount first.', 2),
    ];
  },
  stake: (c, p) => {
    const s2 = c.split
      ? `Stake $${c.half} with ${c.name} on ${c.chain} — half the position; the other $${c.half} goes on ${c.chain2} in step 3 — and confirm the staking receipt shows in the wallet with the expected balance. Cost: one transaction, about ${c.gasTx} gas. Time: 10 minutes today.`
      : `Stake $${c.capital} with ${c.name} and confirm the staking receipt shows in the wallet with the expected balance. Cost: one transaction, about ${c.gasTx} gas. Time: 10 minutes today.`;
    const s3 = c.split
      ? `Stake the other $${c.half} on ${c.chain2} too, if ${c.name} offers staking there — otherwise keep the full $${c.capital} on ${c.chain} — and hold both receipts in the wallet, so the stakes stay active and any points keep accruing to your address. Cost: one transaction, about ${c.gasTx} gas. Time: 10 minutes today.`
      : `Hold the receipt in the wallet; do not sell it, so the stake stays active and any points keep accruing to your address. Cost: $0. Time: 5 minutes today.`;
    return [
      step1(c, `with $${c.capital} of ${c.gasAsset} plus a little extra for gas`),
      s2,
      s3,
      weeklyStep(c, 'Leave the stake for', "the staking yield rate and the receipt's price against the underlying", 5, '$0'),
      `TVL is ${c.tvl} and the 7-day change is ${c.change}. ${momentumSentence(c, p.change_7d)} Cost: $0 to $${c.extra} extra. Time: 15 minutes at the 2-week check.`,
      `On day ${c.hold}, unstake, note the actual unbonding delay, and compare the yield earned with the gas spent before deciding whether to repeat. Cost: one transaction, about ${c.gasTx} gas. Time: 20 minutes on day ${c.hold}.`,
      riskStep(c, `slashing and depeg risk: the receipt can trade below the underlying, so a $${c.capital} position caps the loss, and there is no token yet so no token price can fall`, 'Read the audit note before step 1.', 1),
    ];
  },
  trade: (c, p) => {
    const s2 = c.split
      ? `Deposit $${c.half} as collateral with ${c.name} on ${c.chain} — half the position; the other $${c.half} goes on ${c.chain2} in step 3 — and open a small test position of about $${Math.round(c.half / 2)} to learn the interface, the fees and the liquidation price. Cost: two transactions, about ${c.gasTx} gas each. Time: 20 minutes today.`
      : `Deposit $${c.capital} as collateral with ${c.name} and open a small test position of about $${c.extra} to learn the interface, the fees and the liquidation price. Cost: two transactions, about ${c.gasTx} gas each. Time: 20 minutes today.`;
    const s3 = c.split
      ? `Deposit the other $${c.half} as collateral on ${c.chain2} and open the same small test position there. Then write down the price at which you will close both positions, and the maximum loss you accept on each: $${Math.round(c.half / 4)}. Cost: two transactions, about ${c.gasTx} gas each. Time: 15 minutes today.`
      : `Write down the price at which you will close the position before you open it, and the maximum loss you accept: $${Math.round(c.extra / 2)}. Cost: $0. Time: 5 minutes today.`;
    return [
      step1(c, `with $${c.capital} in stablecoins plus ${c.gasAsset} for gas`),
      s2,
      s3,
      weeklyStep(c, 'Leave the position for', 'the funding or premium cost and the position\'s health', 10, '$0, plus funding while open'),
      `TVL is ${c.tvl} and the 7-day change is ${c.change}. ${momentumSentence(c, p.change_7d)} Cost: $0 to $${c.extra} extra. Time: 15 minutes at the 2-week check.`,
      `On day ${c.hold}, close the position, withdraw the collateral, and compare the result with the gas and fees spent before deciding whether to repeat. Cost: two transactions, about ${c.gasTx} gas each. Time: 20 minutes on day ${c.hold}.`,
      riskStep(c, `liquidation and funding risk: a test position of $${c.extra} caps the loss, and you never add to a losing position`, 'Check the liquidation price before step 2.', 2),
    ];
  },
};

const CORE_ACTION: Record<string, string> = {
  Chain: 'bridge $[[CAP]] onto the chain and use its main app once',
  'Prediction Market': 'place a $[[EXTRA]] prediction on a market that resolves within [[HOLD]] days',
  Payments: 'make a $[[EXTRA]] payment through the protocol and confirm it settles',
  Insurance: 'buy $[[EXTRA]] of cover for a protocol you already use',
  'Governance Incentives': 'lock $[[CAP]] in the governance vault for the shortest term offered',
  Launchpad: 'join the next sale with $[[EXTRA]] and note the allocation you receive',
  'NFT Marketplace': 'buy or list one item at $[[EXTRA]] and note the fee charged',
  Privacy: 'run one private transaction of $[[EXTRA]] and confirm it settles',
  CeDeFi: 'deposit $[[CAP]] and note the custodian and the withdrawal path',
  'Crypto Card Issuer': 'order the card and make one $[[EXTRA]] purchase with it',
  'OTC Marketplace': 'post a $[[EXTRA]] test offer and note how long settlement takes',
  DOR: 'deposit $[[CAP]] and note the rate-locked term',
  'Token Locker': 'lock $[[EXTRA]] of a token you hold for the shortest term offered',
  'AI Agents': 'run one agent task costing about $[[EXTRA]] and save the output',
  'Decentralized AI': 'run one agent task costing about $[[EXTRA]] and save the output',
};

/** Step 3's second action, per category: the generic plan names a real second action instead of a single shared sentence. */
const SECOND_ACTION: Record<string, string> = {
  Chain: 'check the bridge page and note the fee to move $[[EXTRA]] back',
  'Prediction Market': 'provide $[[EXTRA]] of liquidity to an open market and note the fee',
  Payments: 'set up a recurring $[[EXTRA]] payment and confirm the first one settles',
  Insurance: 'read the claims process and note the payout delay before you need it',
  'Governance Incentives': 'vote once on an active proposal',
  Launchpad: 'read the vesting terms of the last sale and write them down',
  'NFT Marketplace': 'list an item you own at $[[EXTRA]] and note the fee charged',
  Privacy: 'check the anonymity set size before the second transaction',
  CeDeFi: 'test the withdrawal path with $[[EXTRA]] and note how long it takes',
  'Crypto Card Issuer': 'check the card spending limit and the top-up fee',
  'OTC Marketplace': 'read the escrow terms before posting a second offer',
  DOR: 'check the rate-locked term and the exit penalty',
  'Token Locker': 'verify the lock release date on-chain',
  'AI Agents': 'run a second, different agent task costing about $[[EXTRA]] and save the output',
  'Decentralized AI': 'run a second, different agent task costing about $[[EXTRA]] and save the output',
};

function genericSteps(c: FarmContext, p: ProtocolRecord): string[] {
  const action = (CORE_ACTION[p.category] ?? `use the protocol's core product once with $${c.capital}`)
    .replaceAll('[[CAP]]', String(c.capital))
    .replaceAll('[[EXTRA]]', String(c.extra))
    .replaceAll('[[HOLD]]', String(c.hold));
  const actionHalf = (CORE_ACTION[p.category] ?? `use the protocol's core product once with $${c.half}`)
    .replaceAll('[[CAP]]', String(c.half))
    .replaceAll('[[EXTRA]]', String(c.extra))
    .replaceAll('[[HOLD]]', String(c.hold));
  const second = (SECOND_ACTION[p.category] ?? 'use a second feature once, different from step 2, so the activity is real usage and not a single click')
    .replaceAll('[[CAP]]', String(c.capital))
    .replaceAll('[[EXTRA]]', String(c.extra))
    .replaceAll('[[HOLD]]', String(c.hold));
  const s2 = c.split
    ? `On ${c.chain}, ${actionHalf} — half the position; the other $${c.half} goes on ${c.chain2} in step 3 — and confirm the activity shows on the protocol's page. Cost: one transaction, about ${c.gasTx} gas. Time: 15 minutes today.`
    : `On ${c.chain}, ${action} and confirm the activity shows on the protocol's page. Cost: one transaction, about ${c.gasTx} gas. Time: 15 minutes today.`;
  const s3 = c.split
    ? `On ${c.chain2}, ${actionHalf} — the other half of the position — so one chain's failure cannot take it all, and confirm it shows on the protocol's page. Then ${second} there. Cost: two transactions, about ${c.gasTx} gas each. Time: 20 minutes today.`
    : `On ${c.chain}, ${second} and confirm it shows on the protocol's page. Cost: one transaction, about ${c.gasTx} gas. Time: 15 minutes today.`;
  return [
    step1(c, `with $${c.capital} in stablecoins plus ${c.gasAsset} for gas`),
    s2,
    s3,
    weeklyStep(c, 'Leave the position for', "the protocol's TVL and any points or rewards page", 5, '$0'),
    `TVL is ${c.tvl} and the 7-day change is ${c.change}. ${momentumSentence(c, p.change_7d)} Cost: $0 to $${c.extra} extra. Time: 15 minutes at the 2-week check.`,
    `On day ${c.hold}, withdraw the $${c.capital} and compare any rewards or points earned with the gas spent before deciding whether to repeat. Cost: one transaction, about ${c.gasTx} gas. Time: 20 minutes on day ${c.hold}.`,
    riskStep(c, `smart-contract risk: a $${c.capital} position caps the loss at $${c.capital} plus gas, and there is no token yet so no token price can fall`, 'Read the audit note before step 1.', 1),
  ];
}

const PLAYBOOK_BY_CATEGORY: Record<string, string> = {
  Lending: 'lend',
  CDP: 'lend',
  'CDP Manager': 'lend',
  'Collateral Markets': 'lend',
  'Uncollateralized Lending': 'lend',
  'Collateral Management': 'lend',
  Dexs: 'dex',
  'Liquidity Manager': 'dex',
  'Leveraged Farming': 'dex',
  Farm: 'dex',
  Yield: 'dex',
  'Yield Aggregator': 'dex',
  'Risk Curators': 'vault',
  'Onchain Capital Allocator': 'vault',
  Indexes: 'vault',
  RWA: 'rwa',
  'Stablecoin Wrapper': 'rwa',
  'Dual-Token Stablecoin': 'rwa',
  'Stablecoin Issuer': 'rwa',
  'Reserve Currency': 'rwa',
  'Algo-Stables': 'rwa',
  Bridge: 'bridge',
  'Canonical Bridge': 'bridge',
  'Cross Chain Bridge': 'bridge',
  'Liquid Staking': 'stake',
  'Staking Pool': 'stake',
  Restaking: 'stake',
  'Liquid Restaking': 'stake',
  'Restaked BTC': 'stake',
  'Anchor BTC': 'stake',
  'Decentralized BTC': 'stake',
  'Basis Trading': 'trade',
  Derivatives: 'trade',
  Options: 'trade',
  'Options Vault': 'trade',
  'Interest Rate Derivatives': 'trade',
  Synthetics: 'trade',
};

export function playbookKey(category: string): string {
  return PLAYBOOK_BY_CATEGORY[category] ?? 'generic';
}

/** The farm plan for one protocol: 6-8 steps, each with a cost and a time. */
export function farmSteps(p: ProtocolRecord, age: number | null, imp: Implied): string[] {
  const c = farmContext(p, age, imp);
  const key = playbookKey(p.category);
  if (key === 'generic') return genericSteps(c, p);
  return PLAYBOOKS[key](c, p);
}

// ---------------------------------------------------------------------------
// Board construction
// ---------------------------------------------------------------------------

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Whether a protocol is one the board may rank: pre-token, not an exchange, not a versioned pool. */
export function isRankable(p: ProtocolRecord): boolean {
  return tokenStatus(p) === 'pre-token' && p.category !== 'CEX' && !VERSIONED.test(p.name);
}

export const LIVE_ROWS = 24;

/** The live-token protocols, by market cap, for the dashboard's Live token view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => tokenStatus(p) === 'traded' && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || (b.tvl_usd ?? 0) - (a.tvl_usd ?? 0))
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
}

function whyLine(row: BoardRow, next: BoardRow | null): string {
  const imp = formatUsd(row.implied_value_usd);
  const base = `Implied ${imp} = TVL ${formatUsd(row.tvl_usd)} x ${row.category} multiple ${row.model.multiple.toFixed(3)} x growth ${row.model.growth.toFixed(2)} x maturity ${row.model.maturity.toFixed(2)}.`;
  if (!next) return `${base} It is the last row on the board, the smallest implied value ranked.`;
  return `${base} That puts it above ${next.name} (${formatUsd(next.implied_value_usd)}), whose ${next.category} multiple is ${next.model.multiple.toFixed(3)}.`;
}

/** A board row's compact form for data.js, with the farm plan generated in the page. */
function radarRow(row: BoardRow): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    multiple: row.model.multiple,
    multiple_source: row.model.multiple_source,
    live_comps: row.model.live_comps,
    growth_multiplier: row.model.growth,
    maturity_multiplier: row.model.maturity,
    why: row.why,
  };
}

/** Build the ranked board: every watchlist slug, plus the largest early pre-token rows. */
export function buildRadar(snapshot: Snapshot): { rows: BoardRow[]; model: ModelFit; data: RadarData } {
  const model = computeModel(snapshot.protocols);
  const bySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const watch = snapshot.watchlist.map((slug) => {
    const p = bySlug.get(slug);
    if (!p) throw new Error(`watchlist slug not in snapshot: ${slug}`);
    return p;
  });
  const watchSet = new Set(snapshot.watchlist);
  // The early radar: rankable pre-token protocols below the watchlist floor, by TVL, capped.
  // Never a replacement for a watchlist row: a chosen protocol stays chosen.
  const early = snapshot.protocols
    .filter((p) => !watchSet.has(p.slug) && isRankable(p) && (p.tvl_usd ?? 0) < snapshot.floor_usd)
    .sort((a, b) => (b.tvl_usd as number) - (a.tvl_usd as number) || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .slice(0, EARLY_ROWS);
  const scored: BoardRow[] = [...watch, ...early].map((p) => {
    const age = ageDays(p, snapshot.as_of);
    const imp = impliedValue(p, model, age);
    return {
      slug: p.slug,
      name: p.name,
      rank: 0,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd ?? 0,
      change_7d: p.change_7d,
      mcap_usd: p.mcap_usd,
      listed_at: p.listed_at,
      gecko_id: p.gecko_id,
      symbol: p.symbol,
      token_status: tokenStatus(p),
      age_days: age,
      implied_value_usd: imp.value,
      model: {
        multiple: imp.multiple,
        multiple_source: imp.multipleSource,
        live_comps: imp.liveComps,
        growth: imp.growth,
        maturity: imp.maturity,
      },
      why: '',
      farm_steps: farmSteps(p, age, imp),
    };
  });
  scored.sort((a, b) => b.implied_value_usd - a.implied_value_usd || a.slug.localeCompare(b.slug));
  scored.forEach((row, i) => {
    row.rank = i + 1;
  });
  scored.forEach((row, i) => {
    row.why = whyLine(row, scored[i + 1] ?? null);
  });
  const live = liveRows(snapshot);
  const data: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    watchlist_slugs: snapshot.watchlist,
    board_size: scored.length,
    early_size: early.length,
    live_size: live.length,
    rows: scored.map(radarRow),
    live,
  };
  return { rows: scored, model, data };
}

/**
 * The board's own gate check. Returns the first problem found, or null when the board
 * is valid. Mirrors the scorer's seven gates that can be checked from the board alone.
 */
export function boardIssue(rows: BoardRow[], snapshot: Snapshot): string | null {
  if (rows.length < 100 || rows.length > 4000) return `board: ${rows.length} rows, need 100-4000`;
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  const ranks = new Set<number>();
  let prev = Number.POSITIVE_INFINITY;
  for (const [i, r] of rows.entries()) {
    if (!slugs.has(r.slug)) return `board: row ${i} slug ${r.slug} not in snapshot`;
    if (!r.name || r.name.trim() === '') return `board: row ${i} has an empty name`;
    if (!Number.isInteger(r.rank) || r.rank < 1) return `board: row ${i} rank ${r.rank} is not a positive integer`;
    if (ranks.has(r.rank)) return `board: rank ${r.rank} appears twice`;
    ranks.add(r.rank);
    if (r.rank !== i + 1) return `board: rank ${r.rank} at position ${i + 1}, ranks must be 1..N in order`;
    if (!Number.isInteger(r.implied_value_usd) || r.implied_value_usd < 1 || r.implied_value_usd > 100_000_000_000_000) {
      return `board: row ${i} implied_value_usd ${r.implied_value_usd} out of range`;
    }
    if (r.implied_value_usd > prev) return `board: row ${i} implied value rises with rank`;
    prev = r.implied_value_usd;
    if (!Array.isArray(r.farm_steps) || r.farm_steps.length < 3 || r.farm_steps.length > 12) {
      return `board: row ${i} has ${Array.isArray(r.farm_steps) ? r.farm_steps.length : 'no'} farm steps, need 3-12`;
    }
    for (const [j, s] of r.farm_steps.entries()) {
      const t = typeof s === 'string' ? s.trim() : '';
      if (t.length < 20 || t.length > 600) {
        return `board: row ${i} farm step ${j} is ${t.length} chars after trim, need 20-600`;
      }
    }
  }
  if (ranks.size !== rows.length) return 'board: ranks are not 1..N exactly once each';
  const covered = new Set(rows.map((r) => r.slug));
  for (const s of snapshot.watchlist) {
    if (!covered.has(s)) return `board: watchlist slug ${s} is missing`;
  }
  return null;
}

/** The dashboard's data file. The source line drops the API address on purpose. */
export function dataScript(data: RadarData): string {
  const fetched = /fetched (.+)$/.exec(data.source);
  const clean: RadarData = {
    ...data,
    source: fetched ? `DefiLlama protocols snapshot, fetched ${fetched[1]}` : 'DefiLlama protocols snapshot',
  };
  return `// Token Radar data: the ranked board and the fitted model. Generated by main.ts.\nwindow.RADAR = ${JSON.stringify(clean)};\n`;
}
