/** Refine bank categories using merchant description rules. Mirrors merchant_rules.py. */

let cachedRules = null;

export function normalizeDescription(description) {
  return String(description || "")
    .toUpperCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function rulesFromPayload(payload) {
  const out = [];
  for (const item of payload?.rules || []) {
    const pattern = String(item.pattern || "").trim().toUpperCase();
    const category = String(item.category || "").trim();
    if (pattern && category) out.push([pattern, category]);
  }
  return out;
}

export function setRules(rules) {
  cachedRules = rules;
}

export function loadRules(payload) {
  if (payload) {
    cachedRules = rulesFromPayload(payload);
    return cachedRules;
  }
  if (!cachedRules) {
    throw new Error("Merchant rules have not been loaded.");
  }
  return cachedRules;
}

export function matchMerchantRule(description, rules = null) {
  if (rules == null) rules = loadRules();
  const text = normalizeDescription(description);
  for (const [pattern, category] of rules) {
    if (text.includes(pattern)) return category;
  }
  return null;
}

export function refineCategory(
  description,
  bankCategory,
  { normalizeBank, rules = null, useRules = true } = {},
) {
  if (useRules) {
    const hit = matchMerchantRule(description, rules);
    if (hit) return hit;
  }
  return normalizeBank(bankCategory);
}

export function reloadRules() {
  cachedRules = null;
}
