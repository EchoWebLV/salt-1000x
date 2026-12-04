// Three salt characters, used as avatars on the leaderboard and in the mining round. Drawn with Codex image generation
// in the logo's style (salt-crystal cubes, white on black), saved at 128px in public/characters; the 512px masters are
// in art/characters. Old Salt is the sailor who has seen every cycle, Rekt is a cube that just got liquidated, Digger
// mines the pile. A wallet always gets the same one.
export const CHARACTERS = [
  { name: "Old Salt", src: "/characters/old-salt.png" },
  { name: "Rekt", src: "/characters/rekt.png" },
  { name: "Digger", src: "/characters/digger.png" },
] as const;

export type Character = (typeof CHARACTERS)[number];

/** The character for a wallet: a string hash of the address, so it never changes. */
export function characterFor(address: string): Character {
  let h = 0;
  for (const ch of address) h = (Math.imul(h, 31) + ch.charCodeAt(0)) | 0;
  return CHARACTERS[Math.abs(h) % CHARACTERS.length];
}
