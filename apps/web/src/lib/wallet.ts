"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Connection, PublicKey, type Signer, Transaction } from "@solana/web3.js";
import { confirmSignatureHttp } from "./salt-1000x-tx";

export type WalletProviderId = "solflare" | "phantom" | "backpack";

interface InjectedSolanaProvider {
  isSolflare?: boolean;
  isPhantom?: boolean;
  isBackpack?: boolean;
  publicKey?: { toBase58?: () => string; toString: () => string } | null;
  connect: () => Promise<
    { publicKey?: { toBase58?: () => string; toString: () => string } } | void
  >;
  disconnect?: () => Promise<void>;
  on?: (event: string, listener: (...args: unknown[]) => void) => void;
  off?: (event: string, listener: (...args: unknown[]) => void) => void;
  removeListener?: (
    event: string,
    listener: (...args: unknown[]) => void
  ) => void;
  signTransaction?: (tx: Transaction) => Promise<Transaction>;
  signAndSendTransaction?: (tx: Transaction) => Promise<{ signature: string }>;
}

interface WalletStandardAccount {
  address: string;
  publicKey: Uint8Array;
  chains: readonly string[];
  features: readonly string[];
}

interface WalletStandardWallet {
  name: string;
  chains: readonly string[];
  accounts: readonly WalletStandardAccount[];
  features: Record<string, unknown>;
}

declare global {
  interface Window {
    solflare?: InjectedSolanaProvider;
    phantom?: { solana?: InjectedSolanaProvider };
    solana?: InjectedSolanaProvider;
    backpack?: { solana?: InjectedSolanaProvider };
  }
}

const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function encodeBase58(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  const digits = [0];
  for (let i = 0; i < bytes.length; i++) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  let out = "";
  for (let i = 0; i < bytes.length && bytes[i] === 0; i++) out += "1";
  for (let i = digits.length - 1; i >= 0; i--) {
    out += BASE58_ALPHABET[digits[i]];
  }
  return out;
}

function getInjectedProvider(
  id: WalletProviderId
): InjectedSolanaProvider | null {
  if (typeof window === "undefined") return null;
  if (id === "solflare") return window.solflare ?? null;
  if (id === "phantom") {
    if (window.phantom?.solana?.isPhantom) return window.phantom.solana;
    if (window.solana?.isPhantom) return window.solana;
    return null;
  }
  if (id === "backpack") return window.backpack?.solana ?? null;
  return null;
}

export function useSolanaWallet() {
  const [walletId, setWalletId] = useState<WalletProviderId | null>(null);
  const [publicKey, setPublicKey] = useState<PublicKey | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const standardWalletsRef = useRef<Map<string, WalletStandardWallet>>(
    new Map()
  );
  const activeStandardRef = useRef<WalletStandardWallet | null>(null);

  const [installed, setInstalled] = useState<Record<WalletProviderId, boolean>>({
    solflare: false,
    phantom: false,
    backpack: false,
  });

  const refreshInstalled = useCallback(() => {
    const std = standardWalletsRef.current;
    const hasStd = (name: string) =>
      Array.from(std.values()).some((w) =>
        w.name.toLowerCase().includes(name.toLowerCase())
      );
    setInstalled({
      solflare: Boolean(getInjectedProvider("solflare") || hasStd("solflare")),
      phantom: Boolean(getInjectedProvider("phantom") || hasStd("phantom")),
      backpack: Boolean(getInjectedProvider("backpack") || hasStd("backpack")),
    });
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const register = (...wallets: WalletStandardWallet[]) => {
      for (const w of wallets) {
        if (w?.name) {
          standardWalletsRef.current.set(w.name.toLowerCase(), w);
        }
      }
      refreshInstalled();
    };

    const onRegister = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (typeof detail === "function") {
        detail({ register });
      }
    };

    window.addEventListener("wallet-standard:register-wallet", onRegister);
    try {
      window.dispatchEvent(
        new CustomEvent("wallet-standard:app-ready", {
          detail: { register },
        })
      );
    } catch {
      // Ignore in environments disallowing CustomEvent dispatch
    }

    refreshInstalled();
    const timer = setTimeout(refreshInstalled, 400);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("wallet-standard:register-wallet", onRegister);
    };
  }, [refreshInstalled]);

  // Listen to account changes or wallet disconnects from injected providers
  useEffect(() => {
    if (!walletId || activeStandardRef.current) return;
    const provider = getInjectedProvider(walletId);
    if (!provider?.on) return;

    const onAccountChanged = (newKey: unknown) => {
      if (!newKey) {
        setPublicKey(null);
        setWalletId(null);
        return;
      }
      try {
        const keyStr =
          typeof newKey === "object" &&
          newKey !== null &&
          "toBase58" in newKey &&
          typeof (newKey as { toBase58?: () => string }).toBase58 === "function"
            ? (newKey as { toBase58: () => string }).toBase58()
            : String(newKey);
        setPublicKey(new PublicKey(keyStr));
      } catch {
        setPublicKey(null);
      }
    };

    const onDisconnect = () => {
      setPublicKey(null);
      setWalletId(null);
    };

    provider.on("accountChanged", onAccountChanged);
    provider.on("disconnect", onDisconnect);

    return () => {
      provider.off?.("accountChanged", onAccountChanged);
      provider.off?.("disconnect", onDisconnect);
      provider.removeListener?.("accountChanged", onAccountChanged);
      provider.removeListener?.("disconnect", onDisconnect);
    };
  }, [walletId]);

  const findStandardWallet = (
    id: WalletProviderId
  ): WalletStandardWallet | null => {
    for (const w of standardWalletsRef.current.values()) {
      if (w.name.toLowerCase().includes(id)) return w;
    }
    return null;
  };

  const connect = useCallback(async (id: WalletProviderId) => {
    setError(null);
    const provider = getInjectedProvider(id);
    const stdWallet = findStandardWallet(id);

    if (!provider && !stdWallet) {
      const urls: Record<WalletProviderId, string> = {
        solflare: "https://solflare.com",
        phantom: "https://phantom.app",
        backpack: "https://backpack.app",
      };
      setError(
        `${id[0].toUpperCase() + id.slice(1)} extension not found (${urls[id]})`
      );
      return;
    }

    setConnecting(true);
    try {
      if (provider) {
        activeStandardRef.current = null;
        const res = await provider.connect();
        const rawKey =
          res && typeof res === "object" && "publicKey" in res && res.publicKey
            ? res.publicKey
            : provider.publicKey;
        if (!rawKey) {
          throw new Error("Wallet did not return a public key");
        }
        const pk = new PublicKey(
          rawKey.toBase58 ? rawKey.toBase58() : rawKey.toString()
        );
        setPublicKey(pk);
        setWalletId(id);
      } else if (stdWallet) {
        const connectFeature = stdWallet.features["standard:connect"] as
          | { connect: () => Promise<{ accounts: readonly WalletStandardAccount[] }> }
          | undefined;
        if (!connectFeature?.connect) {
          throw new Error("Wallet Standard connect feature unavailable");
        }
        const res = await connectFeature.connect();
        const acc = res.accounts?.[0] ?? stdWallet.accounts?.[0];
        if (!acc) {
          throw new Error("Wallet did not return an account");
        }
        activeStandardRef.current = stdWallet;
        setPublicKey(new PublicKey(acc.address || acc.publicKey));
        setWalletId(id);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Wallet connection cancelled"
      );
    } finally {
      setConnecting(false);
    }
  }, []);

  const disconnect = useCallback(async () => {
    if (activeStandardRef.current) {
      try {
        const discFeature = activeStandardRef.current.features[
          "standard:disconnect"
        ] as { disconnect?: () => Promise<void> } | undefined;
        await discFeature?.disconnect?.();
      } catch {
        // Ignore disconnect errors
      }
      activeStandardRef.current = null;
    } else if (walletId) {
      try {
        await getInjectedProvider(walletId)?.disconnect?.();
      } catch {
        // Ignore disconnect errors from extension
      }
    }
    setPublicKey(null);
    setWalletId(null);
    setError(null);
  }, [walletId]);

  const signTransactionBytes = useCallback(
    async (
      tx: Transaction,
      connection: Connection
    ): Promise<{
      bytes: Uint8Array;
      blockhash: string;
      lastValidBlockHeight: number;
    }> => {
      if (!walletId || !publicKey) {
        throw new Error("Connect Solflare, Phantom, or Backpack first");
      }

      const latest = await connection.getLatestBlockhash("confirmed");
      tx.feePayer = publicKey;
      tx.recentBlockhash = latest.blockhash;

      if (activeStandardRef.current) {
        const std = activeStandardRef.current;
        const acc = std.accounts?.[0];
        const signOnly = std.features["solana:signTransaction"] as
          | {
              signTransaction: (input: {
                account: WalletStandardAccount;
                transaction: Uint8Array;
                chain: string;
              }) => Promise<Array<{ signedTransaction: Uint8Array }>>;
            }
          | undefined;

        if (!signOnly || !acc) {
          throw new Error(
            "Connected wallet does not support partial transaction signing"
          );
        }

        const serialized = tx.serialize({
          requireAllSignatures: false,
          verifySignatures: false,
        });
        const chain = acc.chains?.[0] || "solana:mainnet";
        const [res] = await signOnly.signTransaction({
          account: acc,
          transaction: serialized,
          chain,
        });
        return {
          bytes: res.signedTransaction,
          blockhash: latest.blockhash,
          lastValidBlockHeight: latest.lastValidBlockHeight,
        };
      }

      const provider = getInjectedProvider(walletId);
      if (!provider) {
        throw new Error("Wallet provider disconnected");
      }
      if (!provider.signTransaction) {
        throw new Error(
          "Connected wallet does not support partial transaction signing"
        );
      }
      const signed = await provider.signTransaction(tx);
      return {
        bytes: signed.serialize({
          requireAllSignatures: false,
          verifySignatures: false,
        }),
        blockhash: latest.blockhash,
        lastValidBlockHeight: latest.lastValidBlockHeight,
      };
    },
    [walletId, publicKey]
  );

  const signAndSendTransaction = useCallback(
    async (
      tx: Transaction,
      connection: Connection,
      extraSigners?: Signer[]
    ): Promise<string> => {
      if (!walletId || !publicKey) {
        throw new Error("Connect Solflare, Phantom, or Backpack first");
      }

      const latest = await connection.getLatestBlockhash("confirmed");
      tx.feePayer = publicKey;
      tx.recentBlockhash = latest.blockhash;
      if (extraSigners && extraSigners.length > 0) {
        tx.partialSign(...extraSigners);
      }

      let signature: string;

      if (activeStandardRef.current) {
        const std = activeStandardRef.current;
        const acc = std.accounts?.[0];
        const signAndSend = std.features["solana:signAndSendTransaction"] as
          | {
              signAndSendTransaction: (input: {
                account: WalletStandardAccount;
                transaction: Uint8Array;
                chain: string;
              }) => Promise<Array<{ signature: Uint8Array }>>;
            }
          | undefined;
        const signOnly = std.features["solana:signTransaction"] as
          | {
              signTransaction: (input: {
                account: WalletStandardAccount;
                transaction: Uint8Array;
                chain: string;
              }) => Promise<Array<{ signedTransaction: Uint8Array }>>;
            }
          | undefined;

        const serialized = tx.serialize({
          requireAllSignatures: false,
          verifySignatures: false,
        });
        const chain = acc?.chains?.[0] || "solana:mainnet";

        if (signOnly && acc) {
          const [res] = await signOnly.signTransaction({
            account: acc,
            transaction: serialized,
            chain,
          });
          signature = await connection.sendRawTransaction(
            res.signedTransaction,
            {
              skipPreflight: false,
              preflightCommitment: "confirmed",
            }
          );
        } else if (signAndSend && acc) {
          const [res] = await signAndSend.signAndSendTransaction({
            account: acc,
            transaction: serialized,
            chain,
          });
          signature = encodeBase58(res.signature);
        } else {
          throw new Error("Connected Wallet Standard wallet cannot sign");
        }
      } else {
        const provider = getInjectedProvider(walletId);
        if (!provider) {
          throw new Error("Wallet provider disconnected");
        }
        if (provider.signTransaction) {
          const signed = await provider.signTransaction(tx);
          signature = await connection.sendRawTransaction(signed.serialize(), {
            skipPreflight: false,
            preflightCommitment: "confirmed",
          });
        } else if (provider.signAndSendTransaction) {
          const res = await provider.signAndSendTransaction(tx);
          signature = res.signature;
        } else {
          throw new Error("Connected wallet cannot sign transactions");
        }
      }

      await confirmSignatureHttp(
        connection,
        signature,
        latest.lastValidBlockHeight
      );

      return signature;
    },
    [walletId, publicKey]
  );

  return {
    walletId,
    publicKey,
    connecting,
    error,
    installed,
    connect,
    disconnect,
    signTransactionBytes,
    signAndSendTransaction,
  };
}
