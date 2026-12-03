// Token Radar — the ranking model (written for this entry, Node 22 stdlib only).
//
// What the board claims, in one paragraph: a protocol that records no token
// may issue one some day. This model asks what that token would be worth if
// the protocol launched today, using only the sealed snapshot's own figures.
// The comparable is the snapshot itself: among the protocols whose token
// already trades, the market pays a certain multiple of TVL for a token, and
// that multiple differs by category. The model takes each category's median
// market-cap-to-TVL ratio, shrunk toward the global median so a category
// with two traded tokens cannot set the price, clamps it, and multiplies the
// protocol's TVL by it. Then it adjusts for momentum (seven-day TVL change),
// for how long the protocol has run with no token (age), and for how many
// chains it runs on (breadth). No protocol name is ever special-cased: the
// same arithmetic scores every row, and the dashboard recomputes it live.
//
//   implied = TVL x catMult x growthMult x ageMult x breadthMult
//   catMult  = shrink(category median mcap/TVL, global median), clamped [0.08, 0.60]
//   growthMult = 1 + clamp(change_7d, -50, +100) / 100 x 0.6        -> [0.70, 1.60]
//   ageMult  = 0.85 + 0.30 x min(age_days, 1460) / 1460, unknown age -> 1.00
//   breadthMult = 1 + 0.04 x min(chains - 1, 5)                      -> [1.00, 1.20]
//
// The board ranks every watchlist protocol first by construction (they are
// the largest pre-token protocols), then the early pre-token protocols below
// the floor, ranked by implied value — never by TVL alone. Protocols whose
// token already trades are never ranked: they appear only in the dashboard's
// separate Live view, at the market's own value.

export interface Proto {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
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
  protocols: Proto[];
  watchlist: string[];
}

export interface ModelBreakdown {
  cat_mult: number;
  growth_pct: number;
  growth_mult: number;
  age_days: number | null;
  age_mult: number;
  breadth_mult: number;
}

export interface Row {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  model: ModelBreakdown;
  farm_steps: string[];
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  global_median: number;
  cat_mults: Record<string, number>;
  watchlist_size: number;
  watchlist: string[];
  snapshot_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  rows: Row[];
  live: LiveRow[];
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

export const MODEL_VERSION = 'radar-2-shrunk-median';
const DAY_MS = 86_400_000;
const MAX_EARLY = 360;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** Whole days from listed_at to as_of, or null when the date is missing/bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** A protocol records no token when all three token fields are null. */
export function isPreToken(p: Proto): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const EXCLUDED_CATS = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const EXCHANGES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

/**
 * Whether a protocol may be ranked as an early find: pre-token, and not a
 * wrapped / staked / bridged product, exchange, or versioned pool of another
 * protocol. This mirrors the watchlist's own rule, so the early rows are
 * held to the same standard as the floor rows.
 */
export function isRankable(p: Proto): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && EXCLUDED_CATS.has(p.category)) return false;
  if (VERSIONED.test(p.name)) return false;
  if (/\b(wrapped|staked|staking)\b/i.test(p.name)) return false;
  if (EXCHANGES.some((e) => p.name.startsWith(e))) return false;
  return true;
}

/**
 * Category multiples from the snapshot's own traded protocols: for each
 * category with at least 3 traded tokens, the median mcap/TVL, shrunk
 * toward the global median with weight n/(n+4), then clamped to [0.08, 0.60].
 * Categories with too few traded tokens use the global median outright.
 */
export function categoryMultiples(protocols: Proto[]): { global: number; byCat: Map<string, number> } {
  const byCat = new Map<string, number[]>();
  const all: number[] = [];
  for (const p of protocols) {
    if (p.gecko_id !== null && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0) {
      const r = p.mcap_usd / p.tvl_usd;
      all.push(r);
      const c = p.category ?? '';
      const arr = byCat.get(c) ?? [];
      arr.push(r);
      byCat.set(c, arr);
    }
  }
  const global = all.length > 0 ? median(all) : 0.2;
  const out = new Map<string, number>();
  for (const [cat, xs] of byCat) {
    if (xs.length >= 3) {
      const w = xs.length / (xs.length + 4);
      out.set(cat, round4(clamp(w * median(xs) + (1 - w) * global, 0.08, 0.6)));
    }
  }
  return { global: round4(global), byCat: out };
}

export function catMultFor(category: string | null, mults: { global: number; byCat: Map<string, number> }): number {
  if (category === null) return mults.global;
  return mults.byCat.get(category) ?? mults.global;
}

/** The implied value and every multiplier behind it, for one protocol. */
export function impliedValue(
  p: Proto,
  asOf: string,
  mults: { global: number; byCat: Map<string, number> },
): { value: number; breakdown: ModelBreakdown } {
  const catMult = catMultFor(p.category, mults);
  const growthPct = clamp(typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : 0, -50, 100);
  // Multipliers are rounded before the final multiplication, so the
  // dashboard can recompute the stored value exactly from the breakdown.
  const growthMult = round4(1 + (growthPct / 100) * 0.6);
  const age = ageDays(asOf, p.listed_at);
  const ageMult = round4(age === null ? 1 : 0.85 + (0.3 * Math.min(age, 1460)) / 1460);
  const breadthMult = round4(1 + 0.04 * Math.min(Math.max(p.chains.length - 1, 0), 5));
  const value = Math.max(1, Math.round(p.tvl_usd * catMult * growthMult * ageMult * breadthMult));
  return {
    value,
    breakdown: {
      cat_mult: catMult,
      growth_pct: round4(growthPct),
      growth_mult: growthMult,
      age_days: age,
      age_mult: ageMult,
      breadth_mult: breadthMult,
    },
  };
}

// ---------------------------------------------------------------- farm plans

function capitalFor(p: Proto): number {
  if (p.tvl_usd >= 1_000_000_000) return 250;
  if (p.tvl_usd >= 100_000_000) return 150;
  if (p.tvl_usd >= 20_000_000) return 100;
  return 50;
}

function holdDaysFor(age: number | null): number {
  if (age === null) return 60;
  if (age < 180) return 75;
  if (age < 540) return 60;
  return 45;
}

function chainOf(p: Proto): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** The first, category-shaped action of a farm plan. */
function mainAction(p: Proto, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const n = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) {
    return `Supply $${capital} of USDC to ${n} on ${chain} as a lender, then borrow back no more than a third of it so the position stays healthy.`;
  }
  if (c.includes('dex')) {
    return `Provide $${capital} of liquidity to ${n}'s deepest pool on ${chain}, in the pair the pool page lists first, and keep the LP tokens.`;
  }
  if (c.includes('deriv') || c.includes('perpetual') || c.includes('options')) {
    return `Deposit $${capital} of USDC as margin on ${n} on ${chain}, open one small hedged trade, and close it within the week.`;
  }
  if (c.includes('yield') || c.includes('farm') || c.includes('aggregator')) {
    return `Deposit $${capital} of USDC into ${n}'s highest-TVL vault on ${chain} and leave the receipt tokens untouched.`;
  }
  if (c.includes('rwa')) {
    return `Mint $${capital} of ${n}'s yield-bearing asset on ${chain} and hold it in the same wallet for the whole farming window.`;
  }
  if (c.includes('curator') || c.includes('allocator') || c.includes('vault')) {
    return `Deposit $${capital} into a ${n} vault on ${chain}, pick the vault whose strategy page names the assets, and keep the shares.`;
  }
  if (c.includes('stable') || c.includes('cdp')) {
    return `Mint or deposit $${capital} of the stable asset through ${n} on ${chain} and hold it instead of swapping it away.`;
  }
  if (c.includes('bridge')) {
    return `Bridge $${capital} of USDC to ${chain} through ${n}, then put the bridged funds to work in the app it lands in.`;
  }
  if (c.includes('stak') || c.includes('restak')) {
    return `Stake $${capital} of the chain's staking asset through ${n} on ${chain} and keep the receipt token in the farming wallet.`;
  }
  if (c.includes('prediction')) {
    return `Fund ${n} with $${capital} on ${chain} and take one small position in a market that settles within two weeks.`;
  }
  if (c.includes('insurance')) {
    return `Buy $${capital} of cover from ${n} on ${chain} for a position you already hold, and keep the policy active.`;
  }
  return `Deposit $${capital} of USDC into ${n} on ${chain} through its main app page and keep the position open.`;
}

function secondAction(p: Proto, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('lend') || c.includes('cdp')) return `Once a week, repay a small part of the borrow and re-supply it, so the wallet shows repeated use rather than one deposit.`;
  if (c.includes('dex')) return `Once a week, swap a small amount through ${p.name}'s main pool on ${chain} so the wallet shows trading as well as liquidity.`;
  if (c.includes('deriv') || c.includes('perpetual')) return `Once a week, open and close one small trade on ${chain} and leave the margin in place between trades.`;
  if (c.includes('yield') || c.includes('farm') || c.includes('aggregator') || c.includes('curator') || c.includes('allocator') || c.includes('vault')) {
    return `Once a week, claim the vault's yield and re-deposit it, so the wallet compounds instead of sitting idle.`;
  }
  if (c.includes('rwa')) return `Once a week, check the asset's accrual page and record the balance, so the farm log shows the position growing.`;
  return `Once a week, make one more qualifying action on ${chain} — a deposit, a swap or a vote — so the wallet shows repeated use.`;
}

/**
 * Seven farm steps, each an action with its cost and time, derived only from
 * the protocol's own record (category, chains, TVL, age). Nothing promises
 * an airdrop: the snapshot carries no airdrop flag, and the plan farms the
 * protocol because it is used, not because a token is guaranteed.
 */
export function farmSteps(p: Proto, age: number | null): string[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const gas = capital >= 150 ? 8 : 4;
  const steps = [
    `Use a fresh wallet that holds only the funds you plan to farm with, write its seed phrase on paper, and keep it offline. Cost: under $3 of gas for the first transaction. Time: 5 minutes.`,
    `${mainAction(p, capital, chain)} Cost: $${capital} of capital and about $${gas} of gas. Time: 15 minutes to set up.`,
    `${secondAction(p, chain)} Cost: about $2 of gas a week. Time: 10 minutes a week.`,
    `Hold the position for at least ${hold} days, through more than one weekly snapshot, before you judge whether it counted. Cost: the $${capital} stays in the position. Time: ${hold} days.`,
    `Before you withdraw anything, open the protocol's own points or rewards page from the link its app publishes and check what it recorded. Cost: no fee to check, and never pay anyone to claim. Time: 10 minutes.`,
    `Write the wallet address, the dates and every transaction hash in a farm log, so you can repeat the position or unwind it later. Cost: nothing but the log. Time: 5 minutes.`,
    `Plan the exit before you enter: withdraw in two tranches a week apart, keep enough gas in the wallet for both, and stop farming if fees pass the position's yield. Cost: about $${gas} of gas per tranche. Time: 15 minutes.`,
  ];
  return steps.map((s) => {
    let t = s.trim();
    if (t.length > 600) t = `${t.slice(0, 597)}...`;
    return t;
  });
}

// ---------------------------------------------------------------- board

/** The ranked board: every watchlist slug, plus the early pre-token finds below the floor, by implied value. */
export function buildBoard(snapshot: Snapshot): Row[] {
  const mults = categoryMultiples(snapshot.protocols);
  const bySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const chosen = new Map<string, Proto>();
  for (const slug of snapshot.watchlist) {
    const p = bySlug.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd)
    .map((p) => ({ p, v: impliedValue(p, snapshot.as_of, mults).value }))
    .sort((a, b) => b.v - a.v || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0))
    .slice(0, MAX_EARLY)
    .map((x) => x.p);
  for (const p of early) chosen.set(p.slug, p);

  const scored = [...chosen.values()].map((p) => {
    const { value, breakdown } = impliedValue(p, snapshot.as_of, mults);
    return { p, value, breakdown };
  });
  scored.sort((a, b) => b.value - a.value || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    listed_at: s.p.listed_at,
    age_days: s.breakdown.age_days,
    implied_value_usd: s.value,
    model: s.breakdown,
    farm_steps: farmSteps(s.p, s.breakdown.age_days),
  }));
}

/** Live-token protocols, by market cap, for contrast — never ranked. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, 24)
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

export function buildRadar(snapshot: Snapshot): { board: Row[]; radar: RadarData } {
  const board = buildBoard(snapshot);
  const live = liveRows(snapshot);
  const mults = categoryMultiples(snapshot.protocols);
  const catMults: Record<string, number> = {};
  for (const [k, v] of [...mults.byCat.entries()].sort()) catMults[k] = v;
  const early = board.filter((r) => !snapshot.watchlist.includes(r.slug)).length;
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    global_median: mults.global,
    cat_mults: catMults,
    watchlist_size: snapshot.watchlist.length,
    watchlist: [...snapshot.watchlist],
    snapshot_size: snapshot.protocols.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    rows: board,
    live,
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

/** Why a board is not one the gate will take, or null. */
export function boardIssue(board: Row[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board holds ${board.length} rows, outside 100..4000`;
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value`;
  }
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  for (const r of board) {
    if (!known.has(r.slug)) return `${r.slug} is not a snapshot protocol`;
    if (!r.name) return `${r.slug} has no name`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 100_000_000_000_000) {
      return `${r.slug} has implied value ${r.implied_value_usd}`;
    }
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `${r.slug} has a farm step of ${t.length} characters`;
    }
  }
  return null;
}

/** The dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
