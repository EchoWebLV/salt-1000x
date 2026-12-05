"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import SiteNav from "./SiteNav";
import TickChart, { type Level } from "./TickChart";
import SaltMining, { type Miner1000xRow } from "./SaltMining";
import { pushTick } from "@/lib/phoenix-ticks";
import {
  BLOCK_REWARD_SALT,
  OPEN_FEE_MARGIN_BPS,
  computeLiqPrice,
  computeUnrealizedPnl,
  estimateBlockShare,
} from "@/lib/salt-1000x-math";
import {
  MAINNET_USDC_MINT,
  PYTH_MARKETS,
  SALT_1000X_PROGRAM_ID,
  type SerializedIx,
  base64ToBytes,
  buildClaimSaltIx,
  buildClosePositionIx,
  buildDepositLpIx,
  buildOpenPositionIx,
  buildSettleMinerRoundIx,
  deserializeIx,
  getClientRpcUrl,
  withPriorityFee,
} from "@/lib/salt-1000x-tx";
import { useSolanaWallet, type WalletProviderId } from "@/lib/wallet";

type PriceMarket = {
  id: number;
  symbol: string;
  displayName: string;
  price: number;
  conf: number;
  publishTime: number;
  maxLeverage: number;
  source: "ws-live" | "hermes-live" | "onchain-pyth" | "fallback";
};

type OnChainPosition = {
  owner: string;
  marketId: number;
  isOpen: boolean;
  isLong: boolean;
  leverage: number;
  marginUsdc: number;
  netMarginUsdc: number;
  notionalUsdc: number;
  entryPrice: number;
  liqPrice: number;
  openedSlot: number;
  openedTs: number;
  pendingRoundId?: number;
  pendingRoundWeight?: number;
  pendingRoundEnded?: boolean;
  needsRoundSettlement?: boolean;
  roundSharePct?: number;
  lastSettledRoundId?: number;
  roundPendingSalt: number;
  unclaimedSalt: number;
  claimableNowSalt?: number;
  totalClaimedSalt: number;
};

type OnChainState = {
  deployed: boolean;
  initialized: boolean;
  currentSlot: number;
  currentRound: number;
  roundSecondsLeft: number;
  currentRoundData?: {
    roundId: number;
    startSlot: number;
    endSlot: number;
    totalWeight: number;
    longWeight: number;
    shortWeight: number;
    minersCount: number;
    blockRewardSalt: number;
    settled: boolean;
  };
  programId: string;
  walletUsdc: number;
  walletSol: number;
  config: {
    usdcMint: string;
    saltMint: string;
    motherlodeVault: string;
    maxSupplySalt: number;
    emissionPerMinSalt: number;
    motherlodePerRoundSalt: number;
    refiningFeeBps: number;
    jackpotOddsDenom: number;
    minHoldSlots: number;
    minMarginUsdc: number;
    maxMarginUsdc: number;
    lpLiquidityUsdc: number;
    availableLpUsdc: number;
    motherlodeHits: number;
    lastJackpotAmount: number;
    totalAllocatedSalt?: number;
    totalMintedSalt: number;
    totalBurnedSalt: number;
    motherlodeSalt: number;
    totalActiveWeight: number;
    totalVolumeUsdc: number;
    totalTrades: number;
    totalLiquidations: number;
    paused: boolean;
  } | null;
  market: {
    marketId: number;
    maxLeverage: number;
    totalLongOiUsd: number;
    totalShortOiUsd: number;
    activePositions: number;
    enabled: boolean;
  } | null;
  userPositions: OnChainPosition[];
  miners: Miner1000xRow[];
};

const LEVERAGES = [500, 600, 750, 900, 1000];
const MARGINS = [1, 5, 10, 50];
const MIN_HOLD_SECONDS = 60;
const SIM_JACKPOT_ODDS = 250;

const decimals = (p: number) => (p >= 10_000 ? 1 : p >= 1_000 ? 2 : 3);
const fmtPrice = (p: number) =>
  p.toLocaleString("en-US", {
    minimumFractionDigits: decimals(p),
    maximumFractionDigits: decimals(p),
  });
const shortAddr = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const solscanTxUrl = (sig: string) =>
  process.env.NEXT_PUBLIC_SOLANA_CLUSTER === "devnet"
    ? `https://solscan.io/tx/${sig}?cluster=devnet`
    : `https://solscan.io/tx/${sig}`;

export default function Salt1000xTrade() {
  const wallet = useSolanaWallet();
  const connection = useMemo(
    () => new Connection(getClientRpcUrl(), "confirmed"),
    []
  );

  const [mode, setMode] = useState<"live" | "sim">("live");
  const [markets, setMarkets] = useState<PriceMarket[]>(() =>
    PYTH_MARKETS.map((m) => ({
      id: m.id,
      symbol: m.symbol,
      displayName: m.displayName,
      price: m.fallbackPrice,
      conf: 0,
      publishTime: 0,
      maxLeverage: m.maxLeverage,
      source: "fallback",
    }))
  );
  const [selectedId, setSelectedId] = useState<number>(0);
  const [side, setSide] = useState<"long" | "short">("long");
  const [lev, setLev] = useState<number>(500);
  const [margin, setMargin] = useState<number>(10);
  const [tab, setTab] = useState<"positions" | "feed">("positions");

  const [submitting, setSubmitting] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const [lpOpen, setLpOpen] = useState(false);
  const [lpAmount, setLpAmount] = useState("100");
  const [lpBusy, setLpBusy] = useState(false);
  const [lpErr, setLpErr] = useState<string | null>(null);
  const [roundSecLeft, setRoundSecLeft] = useState(59);
  const [msg, setMsg] = useState<{ text: string; warn: boolean } | null>(null);
  const [sig, setSig] = useState("");
  const [saltState, setSaltState] = useState<OnChainState | null>(null);
  const [lastStateAtMs, setLastStateAtMs] = useState(() => Date.now());
  const [liveTickNowMs, setLiveTickNowMs] = useState(() => Date.now());

  const [simPos, setSimPos] = useState<{
    marketId: number;
    symbol: string;
    isLong: boolean;
    leverage: number;
    marginUsd: number;
    netMarginUsd: number;
    notionalUsd: number;
    entryPrice: number;
    liqPrice: number;
    openedAtMs: number;
  } | null>(null);
  const [simPendingSalt, setSimPendingSalt] = useState(0);
  const [simUnclaimedSalt, setSimUnclaimedSalt] = useState(0);
  const [simClaimedSalt, setSimClaimedSalt] = useState(0);
  const [simMotherlode, setSimMotherlode] = useState(14_820.5);
  const [simHits, setSimHits] = useState(2);
  const [simLastHit, setSimLastHit] = useState(890.2);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [liveFeed, setLiveFeed] = useState<Array<{ text: string; txSig?: string }>>([]);
  const [simFeed, setSimFeed] = useState<Array<{ text: string; txSig?: string }>>([
    { text: "[SIM] Connected to Pyth Hermes real-time feeds (SOL / BTC / ETH)" },
    { text: "[SIM] 7xKp…3Fae liquidated @ 1000x (-0.09%) -> kept 100% SALT!" },
  ]);

  const wsPricesRef = useRef<Record<string, { price: number; ts: number }>>({});
  const wsLastPushRef = useRef<Record<string, number>>({});
  const marketsRef = useRef(markets);
  marketsRef.current = markets;

  const market = useMemo(
    () => markets.find((m) => m.id === selectedId) ?? markets[0],
    [markets, selectedId]
  );

  useEffect(() => {
    let closed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let useFallback = false;

    const recordTick = (sym: string, price: number) => {
      if (!Number.isFinite(price) || price <= 0) return;
      const now = Date.now();
      wsPricesRef.current[sym] = { price, ts: now };
      if (now - (wsLastPushRef.current[sym] ?? 0) >= 25) {
        wsLastPushRef.current[sym] = now;
        pushTick(sym, price);
      }
    };

    const connect = () => {
      if (closed) return;
      let gotMessage = false;
      const isCoinbase = useFallback;
      const url = isCoinbase
        ? "wss://ws-feed.exchange.coinbase.com"
        : "wss://stream.binance.com:9443/stream?streams=solusdt@bookTicker/btcusdt@bookTicker/ethusdt@bookTicker";
      try {
        ws = new WebSocket(url);
      } catch {
        useFallback = !isCoinbase;
        reconnectTimer = setTimeout(connect, 2_000);
        return;
      }

      ws.onopen = () => {
        if (closed || !ws) return;
        if (isCoinbase) {
          ws.send(
            JSON.stringify({
              type: "subscribe",
              product_ids: ["SOL-USD", "BTC-USD", "ETH-USD"],
              channels: ["ticker"],
            })
          );
        }
      };

      ws.onmessage = (event) => {
        gotMessage = true;
        try {
          const msg = JSON.parse(String(event.data));
          if (isCoinbase) {
            if (msg?.type !== "ticker") return;
            const sym =
              msg.product_id === "SOL-USD"
                ? "SOL"
                : msg.product_id === "BTC-USD"
                ? "BTC"
                : msg.product_id === "ETH-USD"
                ? "ETH"
                : null;
            if (sym) recordTick(sym, Number(msg.price));
          } else {
            const d = msg?.data;
            if (!d?.s) return;
            const sym =
              d.s === "SOLUSDT"
                ? "SOL"
                : d.s === "BTCUSDT"
                ? "BTC"
                : d.s === "ETHUSDT"
                ? "ETH"
                : null;
            if (sym) recordTick(sym, (Number(d.b) + Number(d.a)) / 2);
          }
        } catch {
          // Ignore malformed WS frame
        }
      };

      ws.onerror = () => {
        if (!gotMessage) useFallback = true;
      };

      ws.onclose = () => {
        ws = null;
        if (closed) return;
        if (!gotMessage && !isCoinbase) useFallback = true;
        reconnectTimer = setTimeout(connect, 2_000);
      };
    };

    connect();
    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws) {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        ws.close();
      }
    };
  }, []);

  useEffect(() => {
    const id = setInterval(() => {
      const latest = wsPricesRef.current;
      const now = Date.now();
      setMarkets((prev) => {
        let changed = false;
        const next = prev.map((m) => {
          const tick = latest[m.symbol];
          if (!tick || now - tick.ts > 5_000) return m;
          const pubSec = Math.floor(tick.ts / 1000);
          if (m.price === tick.price && m.source === "ws-live" && m.publishTime === pubSec) {
            return m;
          }
          changed = true;
          return {
            ...m,
            price: tick.price,
            publishTime: pubSec,
            source: "ws-live" as const,
          };
        });
        return changed ? next : prev;
      });
    }, 100);
    return () => clearInterval(id);
  }, []);

  const fetchPrices = useCallback(async () => {
    try {
      const res = await fetch("/api/pyth/prices", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { markets: PriceMarket[] };
      if (data.markets?.length) {
        const now = Date.now();
        setMarkets((prev) =>
          data.markets.map((m) => {
            const wsTick = wsPricesRef.current[m.symbol];
            if (wsTick && now - wsTick.ts <= 5_000) {
              const existing = prev.find((p) => p.id === m.id);
              return existing && existing.source === "ws-live"
                ? existing
                : {
                    ...m,
                    price: wsTick.price,
                    publishTime: Math.floor(wsTick.ts / 1000),
                    source: "ws-live",
                  };
            }
            pushTick(m.symbol, m.price);
            return m;
          })
        );
      }
    } catch {
      // Keep prior tick
    }
  }, []);

  const fetchSaltState = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ marketId: String(selectedId) });
      if (wallet.publicKey) qs.set("owner", wallet.publicKey.toBase58());
      const res = await fetch(`/api/salt/state?${qs.toString()}`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      setSaltState((await res.json()) as OnChainState);
      const t = Date.now();
      setLastStateAtMs(t);
      setLiveTickNowMs(t);
    } catch {
      // Keep prior state
    }
  }, [selectedId, wallet.publicKey]);

  useEffect(() => {
    void fetchPrices();
    const id = setInterval(fetchPrices, 5_000);
    return () => clearInterval(id);
  }, [fetchPrices]);

  useEffect(() => {
    void fetchSaltState();
    const id = setInterval(fetchSaltState, 5_000);
    return () => clearInterval(id);
  }, [fetchSaltState]);

  useEffect(() => {
    if (saltState?.roundSecondsLeft !== undefined) {
      setRoundSecLeft(saltState.roundSecondsLeft);
    }
  }, [saltState?.roundSecondsLeft]);

  useEffect(() => {
    const id = setInterval(() => {
      setRoundSecLeft((s) => (s > 0 ? s - 1 : 59));
    }, 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!lpOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLpOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lpOpen]);

  useEffect(() => {
    if (lev < 500) setLev(500);
    else if (lev > market.maxLeverage) setLev(market.maxLeverage);
  }, [market.maxLeverage, lev]);

  // Real-time Sim auto-liquidation detector on live Pyth/WS price ticks
  useEffect(() => {
    if (mode !== "sim") return;
    const id = setInterval(() => {
      const t = Date.now();
      setNowMs(t);
      if (!simPos) return;
      const curMkt =
        marketsRef.current.find((m) => m.id === simPos.marketId) ??
        marketsRef.current[0];
      const busted = simPos.isLong
        ? curMkt.price <= simPos.liqPrice
        : curMkt.price >= simPos.liqPrice;
      if (busted) {
        setSimUnclaimedSalt((u) => u + simPendingSalt);
        setSimFeed((f) => [
          {
            text: `[SIM] BUSTED ${simPos.symbol} ${simPos.leverage}x @ $${fmtPrice(curMkt.price)} — Kept 100% (${simPendingSalt.toFixed(4)} SALT)!`,
          },
          ...f.slice(0, 7),
        ]);
        setMsg({
          text: `[SIM] Liquidated @ $${fmtPrice(curMkt.price)}! You kept 100% of ${simPendingSalt.toFixed(4)} SALT.`,
          warn: true,
        });
        setSimPos(null);
        setSimPendingSalt(0);
      }
    }, 250);
    return () => clearInterval(id);
  }, [mode, simPos, simPendingSalt]);

  const netMargin = margin * (1 - OPEN_FEE_MARGIN_BPS / 10_000);
  const notional = netMargin * lev;
  const maxProfitUsd = netMargin * 10;
  const estBust = computeLiqPrice(market.price, side === "long", lev);
  const longOi = saltState?.market?.totalLongOiUsd ?? 45_000;
  const shortOi = saltState?.market?.totalShortOiUsd ?? 35_000;

  const preview = useMemo(
    () =>
      estimateBlockShare({
        marginUsd: margin,
        leverage: lev,
        isLong: side === "long",
        totalLongOiUsd: longOi,
        totalShortOiUsd: shortOi,
        roundTotalWeight: saltState?.currentRoundData?.totalWeight ?? 0,
        blockRewardSalt: saltState?.currentRoundData?.blockRewardSalt ?? BLOCK_REWARD_SALT,
      }),
    [margin, lev, side, longOi, shortOi, saltState?.currentRoundData]
  );

  const liveOpenPositions = useMemo(
    () => (saltState?.userPositions ?? []).filter((p) => p.isOpen),
    [saltState?.userPositions]
  );
  const activeLivePos =
    liveOpenPositions.find((p) => p.marketId === selectedId) ??
    liveOpenPositions[0] ??
    null;

  useEffect(() => {
    if (mode !== "live" || liveOpenPositions.length === 0) return;
    const id = setInterval(() => setLiveTickNowMs(Date.now()), 1_000);
    return () => clearInterval(id);
  }, [mode, liveOpenPositions.length]);

  async function resolvePythPull(
    marketId: number,
    payer: PublicKey
  ): Promise<{
    pythPriceUpdate: PublicKey;
    postIxs: TransactionInstruction[];
    closeIxs: TransactionInstruction[];
    extraSigners: Keypair[];
  }> {
    const res = await fetch("/api/pyth/update-ix", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ marketId, payer: payer.toBase58() }),
    });
    const data = (await res.json()) as {
      pythPriceUpdate?: string;
      postInstructions?: SerializedIx[];
      closeInstructions?: SerializedIx[];
      ephemeralSecretKeys?: string[];
      error?: string;
    };
    if (!res.ok || !data.pythPriceUpdate) {
      throw new Error(data.error || "Failed to fetch Pyth oracle update");
    }
    return {
      pythPriceUpdate: new PublicKey(data.pythPriceUpdate),
      postIxs: (data.postInstructions ?? []).map(deserializeIx),
      closeIxs: (data.closeInstructions ?? []).map(deserializeIx),
      extraSigners: (data.ephemeralSecretKeys ?? []).map((b64) =>
        Keypair.fromSecretKey(base64ToBytes(b64))
      ),
    };
  }

  async function executeWithPythPull(
    marketId: number,
    buildTradeIxs: (pythPriceUpdate: PublicKey) => TransactionInstruction | TransactionInstruction[]
  ): Promise<string> {
    const payer = wallet.publicKey!;
    const { pythPriceUpdate, postIxs, closeIxs, extraSigners } =
      await resolvePythPull(marketId, payer);
    const built = buildTradeIxs(pythPriceUpdate);
    const tradeIxs = Array.isArray(built) ? built : [built];

    if (postIxs.length === 0) {
      return wallet.signAndSendTransaction(
        withPriorityFee(new Transaction().add(...tradeIxs), 400_000),
        connection
      );
    }

    const combined = withPriorityFee(
      new Transaction().add(...postIxs, ...tradeIxs, ...closeIxs),
      450_000
    );
    combined.feePayer = payer;
    combined.recentBlockhash = "11111111111111111111111111111111";
    const fitsAtomic = combined.serializeMessage().length <= 1150;

    if (fitsAtomic) {
      const atomicTx = withPriorityFee(
        new Transaction().add(...postIxs, ...tradeIxs, ...closeIxs),
        450_000
      );
      return wallet.signAndSendTransaction(atomicTx, connection, extraSigners);
    }

    // Two-step fallback if Hermes VAA exceeds single legacy packet size
    const postTx = withPriorityFee(new Transaction().add(...postIxs), 250_000);
    await wallet.signAndSendTransaction(postTx, connection, extraSigners);
    const tradeTx = withPriorityFee(
      new Transaction().add(...tradeIxs, ...closeIxs),
      350_000
    );
    return wallet.signAndSendTransaction(tradeTx, connection);
  }

  async function handleSeedLp() {
    if (!wallet.publicKey || !saltState?.config) {
      setLpErr("Connect wallet first.");
      return;
    }
    const amt = Number(lpAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      setLpErr("Enter a positive USDC amount.");
      return;
    }
    if (amt > saltState.walletUsdc + 1e-6) {
      setLpErr(
        `Insufficient wallet USDC ($${saltState.walletUsdc.toFixed(2)} available).`
      );
      return;
    }

    setLpBusy(true);
    setLpErr(null);
    setMsg(null);
    setSig("");
    try {
      const usdcMint = new PublicKey(saltState.config.usdcMint || MAINNET_USDC_MINT);
      const ix = buildDepositLpIx({
        depositor: wallet.publicKey,
        usdcMint,
        amountUsdcRaw: BigInt(Math.round(amt * 1_000_000)),
      });
      const txid = await wallet.signAndSendTransaction(
        withPriorityFee(new Transaction().add(ix), 150_000),
        connection
      );
      setSig(txid);
      setMsg({ text: `Seeded LP vault with $${amt.toFixed(2)} USDC!`, warn: false });
      setLiveFeed((f) => [
        { text: `Seeded LP vault +$${amt.toFixed(2)} USDC`, txSig: txid },
        ...f.slice(0, 7),
      ]);
      setLpOpen(false);
      await fetchSaltState();
    } catch (e) {
      const text = e instanceof Error ? e.message : "LP deposit failed.";
      setLpErr(text);
      setMsg({ text, warn: true });
    } finally {
      setLpBusy(false);
    }
  }

  async function handleLiveOpen() {
    if (!wallet.publicKey) {
      setMsg({ text: "Connect Solflare, Phantom, or Backpack first.", warn: true });
      return;
    }
    if (!saltState?.initialized || !saltState.config) {
      setMsg({
        text: "Program awaiting deploy/init on-chain. Switch to Sim to test 1000x immediately!",
        warn: true,
      });
      return;
    }
    if (saltState.walletSol < 0.004) {
      setMsg({
        text: `Low SOL (${saltState.walletSol.toFixed(4)} SOL). Need ~0.005 SOL for gas/PDA rent.`,
        warn: true,
      });
      return;
    }
    if (margin > saltState.walletUsdc) {
      setMsg({
        text: `Insufficient wallet USDC ($${saltState.walletUsdc.toFixed(2)} available, need $${margin}).`,
        warn: true,
      });
      return;
    }
    if (netMargin + maxProfitUsd > saltState.config.availableLpUsdc) {
      setMsg({
        text: `LP vault liquidity ($${saltState.config.availableLpUsdc.toFixed(2)}) below max payout ($${(netMargin + maxProfitUsd).toFixed(2)}). Click + Seed LP at top.`,
        warn: true,
      });
      return;
    }

    setSubmitting(true);
    setMsg(null);
    setSig("");
    try {
      const freshRes = await fetch(
        `/api/salt/state?fresh=1&marketId=${market.id}&owner=${wallet.publicKey.toBase58()}`,
        { cache: "no-store" }
      );
      const freshState = freshRes.ok
        ? ((await freshRes.json()) as OnChainState)
        : saltState;
      const targetRoundId = freshState.currentRound;
      const mktPos = (freshState.userPositions ?? []).find(
        (p) => p.marketId === market.id
      );

      if (mktPos?.isOpen) {
        setMsg({
          text: `Position already open on ${market.symbol}. Close it first.`,
          warn: true,
        });
        return;
      }
      if (
        mktPos &&
        (mktPos.pendingRoundId === targetRoundId ||
          mktPos.lastSettledRoundId === targetRoundId)
      ) {
        setMsg({
          text: `Already entered Block #${targetRoundId} on ${market.symbol} (max 1 entry/min). Next block in ${freshState.roundSecondsLeft}s.`,
          warn: true,
        });
        return;
      }

      const preIxs: TransactionInstruction[] = [];
      if (
        mktPos?.pendingRoundId &&
        mktPos.pendingRoundId > 0 &&
        mktPos.pendingRoundId < targetRoundId &&
        (mktPos.pendingRoundWeight ?? 0) > 0
      ) {
        preIxs.push(
          buildSettleMinerRoundIx({
            owner: wallet.publicKey!,
            marketId: market.id,
            roundId: mktPos.pendingRoundId,
          })
        );
      }

      const usdcMint = new PublicKey(saltState.config.usdcMint || MAINNET_USDC_MINT);
      const txid = await executeWithPythPull(market.id, (pythPk) => [
        ...preIxs,
        buildOpenPositionIx({
          owner: wallet.publicKey!,
          usdcMint,
          marketId: market.id,
          roundId: targetRoundId,
          isLong: side === "long",
          marginUsdcRaw: BigInt(Math.round(margin * 1_000_000)),
          leverage: lev,
          pythPriceUpdate: pythPk,
        }),
      ]);
      setSig(txid);
      setMsg({
        text: `Entered Block #${targetRoundId}: ${lev}x ${side.toUpperCase()} ${market.symbol} ($${Math.round(notional)}).`,
        warn: false,
      });
      setLiveFeed((f) => [
        {
          text: `Block #${targetRoundId}: ${lev}x ${side.toUpperCase()} ${market.symbol} ($${margin})`,
          txSig: txid,
        },
        ...f.slice(0, 7),
      ]);
      await fetchSaltState();
    } catch (e) {
      setMsg({
        text: e instanceof Error ? e.message : "Open position failed.",
        warn: true,
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleLiveClose(marketId: number) {
    if (!wallet.publicKey || !saltState?.config) return;
    setSubmitting(true);
    setMsg(null);
    setSig("");
    try {
      const usdcMint = new PublicKey(saltState.config.usdcMint || MAINNET_USDC_MINT);
      const txid = await executeWithPythPull(marketId, (pythPk) =>
        buildClosePositionIx({
          owner: wallet.publicKey!,
          usdcMint,
          marketId,
          pythPriceUpdate: pythPk,
        })
      );
      setSig(txid);
      setMsg({ text: "Position closed & $SALT settled.", warn: false });
      setLiveFeed((f) => [{ text: `Closed market #${marketId}`, txSig: txid }, ...f.slice(0, 7)]);
      await fetchSaltState();
    } catch (e) {
      setMsg({
        text: e instanceof Error ? e.message : "Close failed.",
        warn: true,
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleLiveClaim() {
    if (!wallet.publicKey || !saltState?.config?.saltMint) return;
    setClaiming(true);
    setMsg(null);
    setSig("");
    try {
      const settleIxs = (saltState.userPositions ?? [])
        .filter((p) => p.needsRoundSettlement && p.pendingRoundId && p.pendingRoundId > 0)
        .map((p) =>
          buildSettleMinerRoundIx({
            owner: wallet.publicKey!,
            marketId: p.marketId,
            roundId: p.pendingRoundId!,
          })
        );
      const claimPos = (saltState.userPositions ?? []).find(
        (p) => (p.claimableNowSalt ?? p.unclaimedSalt) > 0
      );
      const ix = buildClaimSaltIx({
        owner: wallet.publicKey,
        marketId: claimPos?.marketId ?? activeLivePos?.marketId ?? selectedId,
        saltMint: new PublicKey(saltState.config.saltMint),
        motherlodeVault: new PublicKey(saltState.config.motherlodeVault),
      });
      const txid = await wallet.signAndSendTransaction(
        withPriorityFee(new Transaction().add(...settleIxs, ix)),
        connection
      );
      setSig(txid);
      setMsg({ text: "Claimed $SALT to your wallet!", warn: false });
      await fetchSaltState();
    } catch (e) {
      setMsg({
        text: e instanceof Error ? e.message : "Claim failed.",
        warn: true,
      });
    } finally {
      setClaiming(false);
    }
  }

  function handleSimOpen() {
    if (simPos) {
      setMsg({ text: "Close your open Sim position first.", warn: true });
      return;
    }
    const simNet = margin * (1 - OPEN_FEE_MARGIN_BPS / 10_000);
    const simNotional = simNet * lev;
    const liq = computeLiqPrice(market.price, side === "long", lev);
    setSimPos({
      marketId: market.id,
      symbol: market.symbol,
      isLong: side === "long",
      leverage: lev,
      marginUsd: margin,
      netMarginUsd: simNet,
      notionalUsd: simNotional,
      entryPrice: market.price,
      liqPrice: liq,
      openedAtMs: Date.now(),
    });
    setSimPendingSalt(preview.estBlockSalt);
    setSimMotherlode((m) => m + margin * 0.02);
    setMsg({
      text: `[SIM] Opened ${lev}x ${side.toUpperCase()} ${market.symbol} @ $${fmtPrice(market.price)} (Bust: $${fmtPrice(liq)}).`,
      warn: false,
    });
    setSimFeed((f) => [
      { text: `[SIM] ${lev}x ${side.toUpperCase()} ${market.symbol} · $${Math.round(simNotional).toLocaleString()} notional` },
      ...f.slice(0, 7),
    ]);
  }

  function handleSimClose() {
    if (!simPos) return;
    const heldSec = (Date.now() - simPos.openedAtMs) / 1000;
    const curPrice = (markets.find((m) => m.id === simPos.marketId) ?? market).price;
    const pnl = computeUnrealizedPnl(
      simPos.entryPrice,
      curPrice,
      simPos.notionalUsd,
      simPos.isLong,
      simPos.netMarginUsd
    );
    const vested = heldSec >= MIN_HOLD_SECONDS ? simPendingSalt : simPendingSalt * 0.5;
    const forfeited = simPendingSalt - vested;
    setSimUnclaimedSalt((u) => u + vested);
    setSimMotherlode((m) => m + forfeited);
    setMsg({
      text: `[SIM] Closed ${simPos.symbol} (${pnl >= 0 ? "+" : ""}$${pnl.toFixed(2)} PnL) · +${vested.toFixed(4)} SALT.`,
      warn: false,
    });
    setSimPos(null);
    setSimPendingSalt(0);
  }

  function handleSimClaim() {
    if (simUnclaimedSalt <= 0) return;
    const amt = simUnclaimedSalt;
    setSimClaimedSalt((c) => c + amt);
    setSimUnclaimedSalt(0);
    if (Math.random() < 0.05) {
      setSimHits((h) => h + 1);
      setSimLastHit(simMotherlode);
      setSimClaimedSalt((c) => c + simMotherlode);
      setSimMotherlode(0);
    }
    setMsg({ text: `[SIM] Claimed ${amt.toFixed(4)} $SALT.`, warn: false });
  }

  const shownLevels: Level[] = useMemo(() => {
    const out: Level[] = [];
    if (mode === "live" && activeLivePos && activeLivePos.marketId === market.id) {
      out.push({ price: activeLivePos.entryPrice, title: "Entry", kind: "entry" });
      out.push({ price: activeLivePos.liqPrice, title: "Bust", kind: "bust" });
    } else if (mode === "sim" && simPos && simPos.marketId === market.id) {
      out.push({ price: simPos.entryPrice, title: "Entry", kind: "entry" });
      out.push({ price: simPos.liqPrice, title: "Bust", kind: "bust" });
    } else {
      out.push({ price: estBust, title: `Bust (${lev}x)`, kind: "preview" });
    }
    return out;
  }, [mode, activeLivePos, simPos, market.id, estBust, lev]);

  const holdSec =
    mode === "live" && activeLivePos && activeLivePos.openedTs > 0
      ? Math.max(0, Math.floor(liveTickNowMs / 1000) - activeLivePos.openedTs)
      : mode === "sim" && simPos
      ? Math.max(0, Math.floor((nowMs - simPos.openedAtMs) / 1000))
      : 0;

  const walletButtons: Array<{ id: WalletProviderId; label: string }> = [
    { id: "solflare", label: "Solflare" },
    { id: "phantom", label: "Phantom" },
    { id: "backpack", label: "Backpack" },
  ];

  const userTotalClaimableNow = (saltState?.userPositions ?? []).reduce(
    (s, p) => s + (p.claimableNowSalt ?? p.unclaimedSalt),
    0
  );
  const userTotalClaimed = (saltState?.userPositions ?? []).reduce(
    (s, p) => s + p.totalClaimedSalt,
    0
  );
  const curRoundId = saltState?.currentRound ?? 0;
  const anyThisRoundPos = (saltState?.userPositions ?? []).find(
    (p) => p.pendingRoundId === curRoundId && curRoundId > 0
  );

  return (
    <main className="ex">
      <SiteNav
        rightSlot={
          <>
            <div className="seg two" role="group" aria-label="Mode">
              <button
                type="button"
                aria-pressed={mode === "live"}
                onClick={() => setMode("live")}
              >
                Live
              </button>
              <button
                type="button"
                aria-pressed={mode === "sim"}
                onClick={() => setMode("sim")}
              >
                Sim
              </button>
            </div>
            {wallet.publicKey ? (
              <>
                <span className="num">
                  ${(saltState?.walletUsdc ?? 0).toFixed(2)} USDC
                </span>
                <button
                  type="button"
                  className="deposit-btn"
                  onClick={() => {
                    setLpErr(null);
                    setLpOpen(true);
                  }}
                >
                  + Seed LP
                </button>
                <span className="muted num">
                  {(saltState?.walletSol ?? 0).toFixed(3)} SOL
                </span>
                <span className="muted">
                  {shortAddr(wallet.publicKey.toBase58())}
                </span>
                <button type="button" className="link" onClick={wallet.disconnect}>
                  Sign out
                </button>
              </>
            ) : (
              walletButtons.map((w) => (
                <button
                  key={w.id}
                  type="button"
                  className="ghost"
                  disabled={wallet.connecting}
                  onClick={() => wallet.connect(w.id)}
                >
                  {w.label}
                </button>
              ))
            )}
          </>
        }
      />

      <section className="market" aria-label="Market">
        <div className="coins" role="group" aria-label="Markets">
          {markets.map((m) => (
            <button
              key={m.id}
              type="button"
              aria-pressed={market.id === m.id}
              onClick={() => setSelectedId(m.id)}
            >
              <b>{m.symbol}</b>
              <span className="num chg up">{m.maxLeverage}x</span>
              <span className="num px">${fmtPrice(m.price)}</span>
            </button>
          ))}
        </div>

        <dl className="stats">
          <div>
            <dt>Oracle</dt>
            <dd className="num">
              {market.source === "ws-live"
                ? "Live Stream · Pyth"
                : market.source !== "fallback"
                ? "Pyth Live"
                : "Fallback"}
            </dd>
          </div>
          <div>
            <dt>LP Vault Available</dt>
            <dd className="num">
              ${(saltState?.config?.availableLpUsdc ?? 0).toFixed(2)}
            </dd>
          </div>
          <div>
            <dt>Trades / Busts</dt>
            <dd className="num">
              {saltState?.config?.totalTrades ?? 0} ·{" "}
              {saltState?.config?.totalLiquidations ?? 0}
            </dd>
          </div>
        </dl>
      </section>

      <section className="chartbox" aria-label="Chart">
        <div className="chartbar">
          <strong className="num">
            {market.symbol}/USD · Pyth 1000x
          </strong>
          <span className="num">${fmtPrice(market.price)}</span>
        </div>
        <TickChart
          symbol={market.symbol}
          levels={shownLevels}
          fit={[market.price, estBust]}
          decimals={decimals(market.price)}
        />
      </section>

      <aside className="side">
        <section className="ticket" aria-label="Trade">
          <div className="sides" role="group" aria-label="Side">
            <button
              type="button"
              className="long"
              aria-pressed={side === "long"}
              onClick={() => setSide("long")}
            >
              Long
            </button>
            <button
              type="button"
              className="short"
              aria-pressed={side === "short"}
              onClick={() => setSide("short")}
            >
              Short
            </button>
          </div>

          <div className="field">
            <span className="label">Leverage (up to {market.maxLeverage}x)</span>
            <div className="seg" role="group" aria-label="Leverage">
              {LEVERAGES.filter((l) => l <= market.maxLeverage).map((l) => (
                <button
                  key={l}
                  type="button"
                  aria-pressed={lev === l}
                  onClick={() => setLev(l)}
                >
                  {l}x
                </button>
              ))}
            </div>
          </div>

          <div className="field">
            <label className="label" htmlFor="margin">
              Margin, USDC ($1 – $50)
            </label>
            <div className="margin">
              <input
                id="margin"
                className="num"
                type="number"
                min={1}
                max={50}
                step={1}
                value={margin}
                onChange={(e) =>
                  setMargin(Math.max(1, Math.min(50, Number(e.target.value) || 1)))
                }
              />
              {MARGINS.map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={margin === m}
                  onClick={() => setMargin(m)}
                >
                  ${m}
                </button>
              ))}
            </div>
          </div>

          <dl className="sum">
            <div>
              <dt>Position size</dt>
              <dd className="num">${Math.round(notional).toLocaleString("en-US")}</dd>
            </div>
            <div>
              <dt>Entry, about</dt>
              <dd className="num">${fmtPrice(market.price)}</dd>
            </div>
            <div>
              <dt>Bust price (90% loss)</dt>
              <dd className="num down">${fmtPrice(estBust)}</dd>
            </div>
            <div>
              <dt>Max payout (10x profit)</dt>
              <dd className="num">${(netMargin + maxProfitUsd).toFixed(2)}</dd>
            </div>
            <div>
              <dt>Block #{curRoundId.toLocaleString("en-US")} share</dt>
              <dd className="num up">
                {preview.leverageMultiplier.toFixed(1)}x ·{" "}
                {preview.sharePct.toFixed(1)}% (~{preview.estBlockSalt.toFixed(3)} SALT)
              </dd>
            </div>
          </dl>

          <button
            type="button"
            className={`go ${side}`}
            disabled={submitting || (mode === "live" && !wallet.publicKey)}
            onClick={mode === "live" ? () => void handleLiveOpen() : handleSimOpen}
          >
            {mode === "live" && !wallet.publicKey
              ? "Connect wallet to bet"
              : submitting
              ? "Sign in wallet…"
              : `${mode === "sim" ? "[SIM] " : ""}${side === "long" ? "Long" : "Short"} ${market.symbol} ${lev}x ($${margin})`}
          </button>

          {msg && (
            <div className={`note ${msg.warn ? "warn" : ""}`} role="status">
              {msg.text}{" "}
              {sig && (
                <a href={solscanTxUrl(sig)} target="_blank" rel="noreferrer">
                  View tx
                </a>
              )}
            </div>
          )}

          <p className="fine">
            1-click directly from Phantom/Solflare USDC. Max 1 entry per market
            per 1-minute ORE block. At 1000x a 0.09% move liquidates you—keep
            100% of that minute&apos;s $SALT if busted.
          </p>
        </section>

        {wallet.publicKey && (
          <section className="wallet" aria-label="Wallet">
            <div className="row">
              <h2>{wallet.walletId}</h2>
              <span className="fine num">
                ID: {shortAddr(SALT_1000X_PROGRAM_ID.toBase58())}
              </span>
            </div>
            <code className="addr">{wallet.publicKey.toBase58()}</code>
            <dl className="bal">
              <div>
                <dt>Wallet USDC</dt>
                <dd className="num">${(saltState?.walletUsdc ?? 0).toFixed(2)}</dd>
              </div>
              <div>
                <dt>Program state</dt>
                <dd className="num">
                  {saltState?.initialized
                    ? "Live"
                    : saltState?.deployed
                    ? "Needs init"
                    : "Ready to deploy"}
                </dd>
              </div>
            </dl>
          </section>
        )}
      </aside>

      <section className="tabs" aria-label="Positions and feed">
        <div className="tabbar" role="group" aria-label="Show">
          <button
            type="button"
            aria-pressed={tab === "positions"}
            onClick={() => setTab("positions")}
          >
            Positions (
            {mode === "live" ? liveOpenPositions.length : simPos ? 1 : 0})
          </button>
          <button
            type="button"
            aria-pressed={tab === "feed"}
            onClick={() => setTab("feed")}
          >
            Feed
          </button>
        </div>

        {tab === "positions" &&
          (mode === "live" ? (
            !liveOpenPositions.length ? (
              <p className="fine">No open isolated positions.</p>
            ) : (
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Market</th>
                      <th className="r">Size</th>
                      <th className="r">Entry</th>
                      <th className="r">Bust</th>
                      <th className="r">PnL</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {liveOpenPositions.map((p) => {
                      const mkt = markets.find((m) => m.id === p.marketId) ?? market;
                      const pnl = computeUnrealizedPnl(
                        p.entryPrice,
                        mkt.price,
                        p.notionalUsdc,
                        p.isLong,
                        p.netMarginUsdc
                      );
                      return (
                        <tr key={p.marketId}>
                          <td>
                            <b className={p.isLong ? "up" : "down"}>
                              {mkt.symbol} {p.leverage}x {p.isLong ? "L" : "S"}
                            </b>
                          </td>
                          <td className="r num">${Math.round(p.notionalUsdc)}</td>
                          <td className="r num">${fmtPrice(p.entryPrice)}</td>
                          <td className="r num down">${fmtPrice(p.liqPrice)}</td>
                          <td className={`r num ${pnl >= 0 ? "up" : "down"}`}>
                            {pnl >= 0 ? "+" : ""}${pnl.toFixed(2)}
                          </td>
                          <td className="r">
                            <button
                              type="button"
                              className="ghost"
                              disabled={submitting}
                              onClick={() => void handleLiveClose(p.marketId)}
                            >
                              Close
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )
          ) : !simPos ? (
            <p className="fine">No open Sim position. Try 1000x above!</p>
          ) : (
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>Market</th>
                    <th className="r">Size</th>
                    <th className="r">Entry</th>
                    <th className="r">Bust</th>
                    <th className="r">PnL</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {(() => {
                    const mkt =
                      markets.find((m) => m.id === simPos.marketId) ?? market;
                    const pnl = computeUnrealizedPnl(
                      simPos.entryPrice,
                      mkt.price,
                      simPos.notionalUsd,
                      simPos.isLong,
                      simPos.netMarginUsd
                    );
                    return (
                      <tr>
                        <td>
                          <b className={simPos.isLong ? "up" : "down"}>
                            {simPos.symbol} {simPos.leverage}x{" "}
                            {simPos.isLong ? "L" : "S"}
                          </b>
                        </td>
                        <td className="r num">${Math.round(simPos.notionalUsd)}</td>
                        <td className="r num">${fmtPrice(simPos.entryPrice)}</td>
                        <td className="r num down">${fmtPrice(simPos.liqPrice)}</td>
                        <td className={`r num ${pnl >= 0 ? "up" : "down"}`}>
                          {pnl >= 0 ? "+" : ""}${pnl.toFixed(2)}
                        </td>
                        <td className="r">
                          <button
                            type="button"
                            className="ghost"
                            onClick={handleSimClose}
                          >
                            Close
                          </button>
                        </td>
                      </tr>
                    );
                  })()}
                </tbody>
              </table>
            </div>
          ))}

        {tab === "feed" && (
          <ul className="miners">
            {(mode === "live" ? liveFeed : simFeed).map((item, i) => (
              <li key={i}>
                <span className="fine">•</span>
                <span>{item.text}</span>
                {"txSig" in item && item.txSig ? (
                  <a href={solscanTxUrl(item.txSig)} target="_blank" rel="noreferrer">
                    Tx
                  </a>
                ) : (
                  <span />
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <aside className="minecol">
        <SaltMining
          you={wallet.publicKey?.toBase58()}
          mode={mode}
          onChainInitialized={Boolean(saltState?.initialized)}
          currentRound={curRoundId}
          roundSecondsLeft={roundSecLeft}
          fightersCount={
            mode === "live"
              ? saltState?.currentRoundData?.minersCount ?? 0
              : simPos
              ? 3
              : 2
          }
          longWeight={
            mode === "live" ? saltState?.currentRoundData?.longWeight ?? 0 : 20_000
          }
          shortWeight={
            mode === "live" ? saltState?.currentRoundData?.shortWeight ?? 0 : 25_000
          }
          miners={saltState?.miners ?? []}
          inThisRound={mode === "live" ? Boolean(anyThisRoundPos) : Boolean(simPos)}
          enteredRoundId={anyThisRoundPos?.pendingRoundId ?? curRoundId}
          estSharePct={
            mode === "live"
              ? anyThisRoundPos?.roundSharePct ?? preview.sharePct
              : preview.sharePct
          }
          estBlockSalt={
            mode === "live"
              ? anyThisRoundPos?.roundPendingSalt ?? 0
              : simPos
              ? simPendingSalt
              : 0
          }
          levBoost={preview.leverageMultiplier}
          oiBoost={preview.oiMultiplier}
          claimableSalt={mode === "live" ? userTotalClaimableNow : simUnclaimedSalt}
          claimedSalt={mode === "live" ? userTotalClaimed : simClaimedSalt}
          motherlodeSalt={
            mode === "live"
              ? saltState?.config?.motherlodeSalt ?? 0
              : simMotherlode
          }
          motherlodePerRoundSalt={
            saltState?.config?.motherlodePerRoundSalt ?? 0.2
          }
          refiningFeeBps={saltState?.config?.refiningFeeBps ?? 1000}
          jackpotOddsDenom={
            saltState?.config?.jackpotOddsDenom ?? SIM_JACKPOT_ODDS
          }
          motherlodeHits={
            mode === "live" ? saltState?.config?.motherlodeHits ?? 0 : simHits
          }
          lastJackpotAmount={
            mode === "live"
              ? saltState?.config?.lastJackpotAmount ?? 0
              : simLastHit
          }
          totalMintedSalt={saltState?.config?.totalMintedSalt ?? 0}
          maxSupplySalt={saltState?.config?.maxSupplySalt ?? 3_000_000}
          totalBurnedSalt={saltState?.config?.totalBurnedSalt ?? 0}
          blockRewardSalt={
            saltState?.currentRoundData?.blockRewardSalt ?? BLOCK_REWARD_SALT
          }
          canClaim={
            mode === "live"
              ? Boolean(wallet.publicKey && userTotalClaimableNow > 0)
              : simUnclaimedSalt > 0
          }
          syncing={claiming}
          onClaim={mode === "live" ? () => void handleLiveClaim() : handleSimClaim}
        />
      </aside>

      {lpOpen && wallet.publicKey && (
        <div
          className="modal-bg"
          role="dialog"
          aria-modal="true"
          aria-label="Seed LP Vault"
          onClick={(e) => {
            if (e.target === e.currentTarget) setLpOpen(false);
          }}
        >
          <div className="modal">
            <div className="row">
              <h2>Seed 1000x LP Vault</h2>
              <button
                type="button"
                className="link"
                onClick={() => setLpOpen(false)}
              >
                Close
              </button>
            </div>
            <dl className="bal3">
              <div>
                <dt>Wallet USDC</dt>
                <dd className="num">
                  ${(saltState?.walletUsdc ?? 0).toFixed(2)}
                </dd>
              </div>
              <div>
                <dt>LP Vault</dt>
                <dd className="num">
                  ${(saltState?.config?.availableLpUsdc ?? 0).toFixed(2)}
                </dd>
              </div>
              <div>
                <dt>Wallet SOL</dt>
                <dd className="num">
                  {(saltState?.walletSol ?? 0).toFixed(3)}
                </dd>
              </div>
            </dl>
            <label className="lbl" htmlFor="seed-lp-amt">
              Amount to seed, USDC
            </label>
            <div className="amt">
              <input
                id="seed-lp-amt"
                type="number"
                min="1"
                step="any"
                value={lpAmount}
                onChange={(e) => setLpAmount(e.target.value)}
              />
              {[25, 50, 100, 250].map((v) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={Number(lpAmount) === v}
                  onClick={() => setLpAmount(String(v))}
                >
                  ${v}
                </button>
              ))}
            </div>
            <p className="fine">
              LP vault covers 10x max payouts (e.g. $110 LP covers $10 bets at
              up to 1000x leverage). Keeps losses &amp; liquidation margin.
            </p>
            <button
              type="button"
              className="go long"
              disabled={lpBusy || (saltState?.walletUsdc ?? 0) <= 0}
              onClick={() => void handleSeedLp()}
            >
              {lpBusy ? "Sign in wallet…" : `Seed $${lpAmount || 0} USDC to LP`}
            </button>
            {lpErr && <div className="note warn">{lpErr}</div>}
          </div>
        </div>
      )}
    </main>
  );
}
