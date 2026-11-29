/** Keep 64-bit Douyin UIDs exact. A JSON number already rounded by the caller cannot identify a recipient. */
export function chatUid(value) {
  if (typeof value !== "string" && !Number.isSafeInteger(value)) return null;
  const uid = String(value);
  return /^[1-9]\d{0,18}$/u.test(uid) && BigInt(uid) <= 0x7fffffffffffffffn ? uid : null;
}
