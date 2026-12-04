import { NextRequest, NextResponse } from "next/server";
import { createRequire } from "node:module";
import {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { DEFAULT_SOLANA_RPC_URL, PYTH_MARKETS } from "@/lib/salt-1000x-tx";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const require = createRequire(import.meta.url);
const RECEIVER_PROGRAM_ID = new PublicKey(
  "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ"
);
const WORMHOLE_PROGRAM_ID = new PublicKey(
  "HDwcJBJXjL9FpJ7UBsYBtaDjsBUhuLCUYoz3zr8SWWaQ"
);

function trimSignatures(vaa: Buffer, keep = 5): Buffer {
  const numSigs = vaa[5];
  if (keep >= numSigs) return vaa;
  const trimmed = Buffer.concat([
    vaa.subarray(0, 6 + keep * 66),
    vaa.subarray(6 + numSigs * 66),
  ]);
  trimmed[5] = keep;
  return trimmed;
}

function serializeIx(ix: TransactionInstruction) {
  return {
    programId: ix.programId.toBase58(),
    keys: ix.keys.map((k) => ({
      pubkey: k.pubkey.toBase58(),
      isSigner: k.isSigner,
      isWritable: k.isWritable,
    })),
    dataBase64: Buffer.from(ix.data).toString("base64"),
  };
}

export async function POST(req: NextRequest) {
  const rl = checkRateLimit(`pyth-ix:${getClientIp(req)}`, 45, 60_000);
  if (!rl.allowed) {
    return NextResponse.json({ error: "Rate limit exceeded" }, { status: 429 });
  }

  try {
    const body = (await req.json()) as { marketId?: number; payer?: string };
    const mkt = PYTH_MARKETS.find((m) => m.id === Number(body.marketId));
    if (!mkt) {
      return NextResponse.json({ error: "Unknown marketId" }, { status: 400 });
    }

    const rpcUrl = process.env.SOLANA_RPC_URL || DEFAULT_SOLANA_RPC_URL;
    const connection = new Connection(rpcUrl, "confirmed");
    const info = await connection.getAccountInfo(mkt.sponsoredPda);

    let publishTime = 0;
    if (info && info.data.length >= 101) {
      const msgOff = info.data[40] === 1 ? 41 : 42;
      publishTime = Number(info.data.readBigInt64LE(msgOff + 52));
    }
    const ageSec = Math.floor(Date.now() / 1000) - publishTime;
    const pythApiKey = process.env.PYTH_API_KEY?.trim();
    const maxSponsoredAge = pythApiKey ? 15 : 170;

    if (info && ageSec >= -30 && ageSec <= maxSponsoredAge) {
      return NextResponse.json({
        mode: "sponsored",
        pythPriceUpdate: mkt.sponsoredPda.toBase58(),
        postInstructions: [],
        closeInstructions: [],
        ephemeralSecretKeys: [],
        ageSec,
      });
    }

    if (!pythApiKey) {
      return NextResponse.json(
        {
          error: `On-chain Pyth feed for ${mkt.symbol} is temporarily stale (${ageSec}s old). Retry in a few seconds or configure PYTH_API_KEY.`,
        },
        { status: 503 }
      );
    }

    const payerStr = body.payer?.trim();
    if (!payerStr) {
      return NextResponse.json({
        mode: "sponsored",
        pythPriceUpdate: mkt.sponsoredPda.toBase58(),
        postInstructions: [],
        closeInstructions: [],
        ephemeralSecretKeys: [],
        ageSec,
      });
    }

    const payerPk = new PublicKey(payerStr);
    const hermesRes = await fetch(
      `https://hermes.pyth.network/v2/updates/price/latest?ids[]=0x${mkt.feedId}&encoding=base64`,
      {
        cache: "no-store",
        headers: { Authorization: `Bearer ${pythApiKey}` },
        signal: AbortSignal.timeout(4_000),
      }
    );
    if (!hermesRes.ok) {
      throw new Error(`Hermes HTTP ${hermesRes.status}`);
    }
    const hermesData = (await hermesRes.json()) as {
      binary?: { data?: string[] };
    };
    const vaaBase64 = hermesData.binary?.data?.[0];
    if (!vaaBase64) {
      throw new Error("Missing Hermes VAA update");
    }

    const { AnchorProvider, Program } = require("@coral-xyz/anchor") as {
      AnchorProvider: new (
        c: Connection,
        w: unknown,
        o: { commitment: "confirmed" }
      ) => unknown;
      Program: new (idl: unknown, id: PublicKey, p: unknown) => {
        methods: {
          postUpdateAtomic: (args: unknown) => {
            accounts: (accs: unknown) => {
              instruction: () => Promise<TransactionInstruction>;
            };
          };
          reclaimRent: () => {
            accounts: (accs: unknown) => {
              instruction: () => Promise<TransactionInstruction>;
            };
          };
        };
      };
    };
    const { IDL } = require("@pythnetwork/pyth-solana-receiver/lib/idl/pyth_solana_receiver") as {
      IDL: unknown;
    };
    const { parseAccumulatorUpdateData } = require("@pythnetwork/price-service-sdk") as {
      parseAccumulatorUpdateData: (buf: Buffer) => {
        vaa: Buffer;
        updates: unknown[];
      };
    };

    const dummyWallet = {
      publicKey: payerPk,
      signTransaction: async <T extends Transaction>(tx: T): Promise<T> => tx,
      signAllTransactions: async <T extends Transaction>(txs: T[]): Promise<T[]> => txs,
    };
    const provider = new AnchorProvider(connection, dummyWallet, {
      commitment: "confirmed",
    });
    const receiver = new Program(IDL, RECEIVER_PROGRAM_ID, provider);

    const accData = parseAccumulatorUpdateData(Buffer.from(vaaBase64, "base64"));
    const guardianSetIndex = accData.vaa.readUInt32BE(1);
    const trimmedVaa = trimSignatures(accData.vaa, 5);
    const guardianBuf = Buffer.alloc(4);
    guardianBuf.writeUInt32BE(guardianSetIndex, 0);

    const treasuryId = Math.floor(Math.random() * 256);
    const [configPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("config")],
      RECEIVER_PROGRAM_ID
    );
    const [treasuryPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("treasury"), Buffer.from([treasuryId])],
      RECEIVER_PROGRAM_ID
    );
    const [guardianSetPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("GuardianSet"), guardianBuf],
      WORMHOLE_PROGRAM_ID
    );

    const priceUpdateKeypair = Keypair.generate();
    const update = accData.updates[0];
    if (!update) {
      throw new Error("Hermes returned empty accumulator update");
    }

    const postIx = await receiver.methods
      .postUpdateAtomic({
        vaa: trimmedVaa,
        merklePriceUpdate: update,
        treasuryId,
      })
      .accounts({
        priceUpdateAccount: priceUpdateKeypair.publicKey,
        treasury: treasuryPda,
        config: configPda,
        guardianSet: guardianSetPda,
      })
      .instruction();

    const closeIx = await receiver.methods
      .reclaimRent()
      .accounts({
        priceUpdateAccount: priceUpdateKeypair.publicKey,
      })
      .instruction();

    return NextResponse.json({
      mode: "atomic-pull",
      pythPriceUpdate: priceUpdateKeypair.publicKey.toBase58(),
      postInstructions: [serializeIx(postIx)],
      closeInstructions: [serializeIx(closeIx)],
      ephemeralSecretKeys: [
        Buffer.from(priceUpdateKeypair.secretKey).toString("base64"),
      ],
      ageSec,
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to resolve Pyth price update",
      },
      { status: 500 }
    );
  }
}
