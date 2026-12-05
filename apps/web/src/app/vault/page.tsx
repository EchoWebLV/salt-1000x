import VaultClient from "@/components/VaultClient";

export const metadata = {
  title: "Vault · SALT 1000x",
  description:
    "Seed the SALT 1000x counter-party LP vault with USDC and claim refined $SALT mining rewards.",
};

export default function VaultPage() {
  return <VaultClient />;
}
