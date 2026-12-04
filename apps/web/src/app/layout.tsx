import type { Metadata, Viewport } from "next";
import { Archivo, JetBrains_Mono } from "next/font/google";
import Ascii from "@/components/Ascii";
import "./globals.css";

const sans = Archivo({
  subsets: ["latin"],
  weight: ["400", "600", "800"],
  variable: "--font-sans",
});
const mono = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "600"],
  variable: "--font-mono",
});

const description =
  "Isolated 10x–1000x Pyth-oracle perpetuals on Solana + ORE-style $SALT mining & 1-in-250 Motherlode jackpot.";

export const metadata: Metadata = {
  title: "SALT 1000x",
  applicationName: "SALT 1000x",
  description,
  openGraph: { title: "SALT 1000x", description, siteName: "SALT 1000x", type: "website" },
  twitter: { card: "summary_large_image", title: "SALT 1000x", description },
};

export const viewport: Viewport = {
  themeColor: "#000000",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body>
        <Ascii />
        {children}
      </body>
    </html>
  );
}
