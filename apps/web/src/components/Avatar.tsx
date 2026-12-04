// A wallet's character (lib/characters.ts) as a small square avatar.
import { characterFor } from "@/lib/characters";

export default function Avatar({ address, size = 28 }: { address: string; size?: number }) {
  const c = characterFor(address);
  // eslint-disable-next-line @next/next/no-img-element
  return <img className="avatar" src={c.src} width={size} height={size} alt={c.name} loading="lazy" />;
}
