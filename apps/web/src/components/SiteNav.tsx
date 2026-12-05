"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import Mark from "./Mark";
import { useSolanaWallet, type WalletProviderId } from "@/lib/wallet";

const NAV_LINKS = [
  { href: "/", label: "Mine" },
  { href: "/explore", label: "Explore" },
  { href: "/vault", label: "Vault" },
  { href: "/about", label: "About" },
] as const;

const WALLET_BUTTONS: Array<{ id: WalletProviderId; label: string }> = [
  { id: "solflare", label: "Solflare" },
  { id: "phantom", label: "Phantom" },
  { id: "backpack", label: "Backpack" },
];

const shortAddr = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

function DefaultWalletSlot() {
  const wallet = useSolanaWallet();

  if (wallet.publicKey) {
    return (
      <>
        <span className="pill num">{shortAddr(wallet.publicKey.toBase58())}</span>
        <button type="button" className="link" onClick={wallet.disconnect}>
          Sign out
        </button>
      </>
    );
  }

  return (
    <>
      {WALLET_BUTTONS.map((w) => (
        <button
          key={w.id}
          type="button"
          className="ghost"
          disabled={wallet.connecting}
          onClick={() => wallet.connect(w.id)}
        >
          {w.label}
        </button>
      ))}
    </>
  );
}

export default function SiteNav({ rightSlot }: { rightSlot?: ReactNode }) {
  const pathname = usePathname();

  return (
    <header className="nav">
      <div className="nav-left">
        <Link href="/" className="brand-link" aria-label="SALT 1000x Home">
          <Mark />
        </Link>
        <nav className="navlinks" aria-label="Primary">
          {NAV_LINKS.map((item) => {
            const active =
              item.href === "/"
                ? pathname === "/"
                : pathname === item.href || pathname.startsWith(`${item.href}/`);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>
      </div>
      <span className="who">
        {rightSlot !== undefined ? rightSlot : <DefaultWalletSlot />}
      </span>
    </header>
  );
}
