// The SALT mark for page headers: the crystal pile and the name.
import { MARK, MARK_H } from "@/lib/brand";

const H = 26; // px, the same as the name's font size

export default function Mark() {
  return (
    <span className="mark">
      <svg width={Math.round((H * 64) / MARK_H)} height={H} viewBox={`0 0 64 ${MARK_H}`} fill="currentColor" aria-hidden>
        <path d={MARK} />
      </svg>
      salt
    </span>
  );
}
