// Cheap checks that run on every post before any AI call (SPEC > Content pipeline step 1).
import type { Reason } from "./ai";

const LINK = /\bhttps?:\/\/|\bwww\.|\b[a-z0-9-]+\.(com|net|io|biz|xyz|shop|ru|cn)\b/i;
const PHONE = /(\+?61|0)[\s-]?4(\d[\s-]?){8}\b|\(0\d\)[\s-]?\d{4}[\s-]?\d{4}/;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.]+/;
const SPAM = /\b(buy now|discount code|promo code|casino|crypto|bitcoin|forex|loan offer|click here|dm me|whatsapp)\b/i;
const REPEATED = /(.)\1{9,}|(\b\w+\b)(\s+\2\b){5,}/i;

/** Reasons a post's text needs a person to look first. Empty when the rules see nothing. */
export function ruleReasons(text: string | undefined): Reason[] {
  if (!text) return [];
  const reasons = new Set<Reason>();
  if (LINK.test(text) || SPAM.test(text) || REPEATED.test(text)) reasons.add("spam");
  if (PHONE.test(text) || EMAIL.test(text)) reasons.add("private_info");
  return [...reasons];
}
