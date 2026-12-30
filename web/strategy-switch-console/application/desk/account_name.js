/** An account number as brokers write it; a word without a digit is not one. */
export const ACCOUNT_NUMBER = /^(?=.*\d)[A-Za-z0-9-]{4,32}$/;

/** What tells accounts of one broker apart in the owner's private chat, or "". "Live" says nothing there. */
export function shortAccountName(ref) {
  const name = String(ref ?? "").trim();
  if (/^(?:sg|hk|us|eu|uk|jp|paper)$/i.test(name) || /^(?:DU|U)\d+$/i.test(name)) return name.toUpperCase();
  if (/^(?:spot|margin|crypto|futures|primary|secondary)$/i.test(name)) return name.toLowerCase();
  return ACCOUNT_NUMBER.test(name) ? name : "";
}
