import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { Keypair } = require("../apps/web/node_modules/@solana/web3.js");

function main() {
  const root = process.cwd();
  let failures = 0;
  const ok = (m) => console.log(`[OK]   ${m}`);
  const fail = (m) => {
    failures++;
    console.log(`[FAIL] ${m}`);
  };

  const soPath = path.join(root, "target/deploy/salt_1000x.so");
  if (!fs.existsSync(soPath)) {
    fail("Missing target/deploy/salt_1000x.so — run `npm run build:program`");
  } else {
    const bytes = fs.statSync(soPath).size;
    ok(`Program binary built (${bytes.toLocaleString("en-US")} bytes)`);
  }

  const kpPath = path.join(root, "target/deploy/salt_1000x-keypair.json");
  const keypairId = fs.existsSync(kpPath)
    ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(kpPath, "utf8")))).publicKey.toBase58()
    : null;

  const libRs = fs.readFileSync(path.join(root, "programs/salt-1000x/src/lib.rs"), "utf8");
  const libId = libRs.match(/declare_id!\("([^"]+)"\)/)?.[1] ?? null;

  const anchorToml = fs.readFileSync(path.join(root, "Anchor.toml"), "utf8");
  const anchorIds = Array.from(anchorToml.matchAll(/salt_1000x\s*=\s*"([^"]+)"/g)).map((m) => m[1]);

  const txTs = fs.readFileSync(path.join(root, "apps/web/src/lib/salt-1000x-tx.ts"), "utf8");
  const tsId = txTs.match(/NEXT_PUBLIC_SALT_PROGRAM_ID\s*\?\?\s*"([^"]+)"/s)?.[1] ?? null;

  const all = [keypairId, libId, tsId, ...anchorIds].filter(Boolean);
  if (keypairId && all.length >= 4 && new Set(all).size === 1) {
    ok(`Program ID matches everywhere: ${keypairId}`);
  } else {
    fail(`Program ID mismatch: keypair=${keypairId}, lib=${libId}, anchor=${anchorIds.join(",")}, ts=${tsId}`);
  }

  const meta = JSON.parse(
    fs.readFileSync(path.join(root, "apps/web/public/token-metadata.json"), "utf8")
  );
  if (meta.name && meta.symbol && meta.image) {
    ok(`Token metadata JSON valid (${meta.symbol})`);
  } else {
    fail("Invalid apps/web/public/token-metadata.json");
  }

  console.log(`\nPreflight complete: ${failures} failure(s).`);
  if (failures > 0) process.exit(1);
}

main();
