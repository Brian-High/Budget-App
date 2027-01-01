/** Which categories are counted, and which are switched off.
 *
 * A category switch is a view setting, not a change to the data: the charges
 * stay exactly where they are, stay editable, and stay findable in the lists.
 * Switching a category off only takes it out of the arithmetic — month totals,
 * the analyzer, the charts, the Cards tab and the Averages tab — so the rest
 * of the picture reads without it.
 *
 * Two start off, for the same reason: neither is what a month usually costs.
 * One-offs is a single big purchase. Investing is not spending at all — it is
 * money moved into a brokerage, which is still the visitor's — so counting it
 * would say they spent their savings. That default is the reason a switch is
 * stored as "what the visitor turned off" rather than "what is on": the default
 * can change without rewriting anyone's saved settings.
 */

import { INVESTING_CATEGORY, ONE_OFFS } from "./plot_categories.js";

/** Categories that are counted unless the visitor turns them off. */
export function defaultOffCategories() {
  return [ONE_OFFS, INVESTING_CATEGORY];
}

/**
 * The set of categories currently switched off.
 *
 * ``switches`` is ``{ off: string[], on: string[] }``. ``on`` exists only to
 * override a default, so "One-offs is on" can be told apart from "One-offs has
 * never been touched".
 */
export function disabledCategories(switches) {
  const off = new Set(
    (switches?.off || []).map((name) => String(name || "").trim()).filter(Boolean),
  );
  const on = new Set(
    (switches?.on || []).map((name) => String(name || "").trim()).filter(Boolean),
  );
  for (const name of defaultOffCategories()) {
    if (!on.has(name)) off.add(name);
  }
  for (const name of on) off.delete(name);
  return off;
}

/**
 * The defaults, as a set: what a visitor who has never touched a switch sees.
 *
 * Kept here rather than in ``plot_categories.js`` so a caller with no switches
 * to pass — a script, or a test — still gets the answer the app gives on a
 * first visit.
 */
export function defaultDisabledCategories() {
  return disabledCategories({ off: [], on: [] });
}

/** Store a category as counted. Overrides the default when it is a default-off one. */
export function enableCategory(switches, name) {
  const label = String(name || "").trim();
  if (!label) return switches;
  const off = (switches?.off || []).filter((entry) => entry !== label);
  const on = new Set((switches?.on || []).filter((entry) => entry !== label));
  if (defaultOffCategories().includes(label)) on.add(label);
  return { ...switches, off, on: [...on] };
}

/** Store a category as left out. */
export function disableCategory(switches, name) {
  const label = String(name || "").trim();
  if (!label) return switches;
  const on = (switches?.on || []).filter((entry) => entry !== label);
  const off = new Set((switches?.off || []).filter((entry) => entry !== label));
  // A default-off category is already off, so switching it off is a no-op
  // rather than a stored entry that would survive a change of default.
  if (!defaultOffCategories().includes(label)) off.add(label);
  return { ...switches, off: [...off], on };
}

/** Count every category, including the ones that start off. */
export function allCategoriesOn() {
  return { off: [], on: defaultOffCategories() };
}

/** True when the visitor has switched off a category that is on by default. */
export function hasUserDisabled(switches) {
  return (switches?.off || []).length > 0;
}

/** "Excluding One-offs, Travel" — the line under a total. Empty when all are on. */
export function excludedLine(disabled) {
  const names = [...(disabled || [])].filter(Boolean).sort((a, b) => a.localeCompare(b));
  if (!names.length) return "";
  return `Excluding ${names.join(", ")}`;
}

/** True when a charge belongs to a category the visitor has switched off. */
export function isCategoryOff(disabled, category) {
  return Boolean(disabled && disabled.has(String(category ?? "")));
}

/** Sanitise stored switches on the way in from IndexedDB or a backup file. */
export function normalizeSwitches(raw) {
  const clean = (list) =>
    [...new Set((Array.isArray(list) ? list : []).map((name) => String(name || "").trim()).filter(Boolean))];
  return { off: clean(raw?.off), on: clean(raw?.on) };
}

/** The switches a saved set of decisions carries, defaulting to none. */
export function switchesFromDecisions(decisions) {
  return normalizeSwitches(decisions?.categories || {});
}

/**
 * Follow a rename, so a category keeps the switch the visitor gave it.
 *
 * The switches are stored by display name, which is the name the panel showed.
 * Renaming a category therefore looked like switching the old one off and
 * leaving a brand-new one on, which lost the visitor's answer without saying so.
 * Both lists move with the name, and the default-off answer moves too.
 */
export function renameInSwitches(switches, from, to) {
  const source = String(from || "").trim();
  const target = String(to || "").trim();
  if (!source || source === target) return switches;
  const move = (list) => (list || []).map((name) => (name === source ? target : name));
  return normalizeSwitches({ off: move(switches?.off), on: move(switches?.on) });
}

/**
 * Drop the switches a category no longer has a use for.
 *
 * Removing the last charge filed under a category, or un-renaming one, can
 * leave a stored switch behind for a name that is not offered any more. It is
 * harmless arithmetic — nothing is filed under it — but it would keep "N
 * changes" and the backup file counting something the visitor cannot see, so it
 * is pruned whenever the switches are saved.
 */
export function pruneSwitches(switches, names) {
  const offered = new Set((names || []).map((name) => String(name || "").trim()));
  const keep = (list) => (list || []).filter((name) => offered.has(String(name || "").trim()));
  return normalizeSwitches({ off: keep(switches?.off), on: keep(switches?.on) });
}
