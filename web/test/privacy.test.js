/** The privacy claims are enforced, not just written down.
 *
 * A page that promises "no analytics, no third-party scripts, nothing sent"
 * is worth only as much as the code behind it. This scans the shipped web/
 * files for anything that would make that promise untrue, and pins the
 * Content-Security-Policy that backs it up in the browser.
 */

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";

const WEB = new URL("..", import.meta.url).pathname;

/** Files that are not shipped to a visitor. */
const SKIP_DIRS = new Set(["test", "sample", "data", "node_modules"]);

/** The one external URL the privacy page is allowed to name. */
const REPO_LINK = "https://github.com/Brian-High/Budget-App";

/** Not a network URL at all: the XML namespace that makes SVG elements. */
const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

/** The CSP every shipped page must carry, directive by directive. */
const REQUIRED_CSP = [
  "default-src 'self'",
  "connect-src 'self'",
  "script-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
];

function shippedFiles(dir = WEB, out = []) {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) shippedFiles(full, out);
    else if (/\.(js|html|css)$/.test(entry)) out.push(full);
  }
  return out;
}

function read(file) {
  return readFileSync(file, "utf8");
}

test("no shipped file points at an external URL", () => {
  const allowed = new Set([REPO_LINK, SVG_NAMESPACE]);
  const offenders = [];
  for (const file of shippedFiles()) {
    const text = read(file);
    for (const match of text.matchAll(/https?:\/\/[^\s"'`)<>]+/g)) {
      const url = match[0].replace(/[.,;:]+$/, "");
      // The repo link may appear bare or with a trailing path.
      const ok = [...allowed].some((a) => url === a || url.startsWith(`${a}/`));
      if (!ok) offenders.push(`${relative(WEB, file)}: ${url}`);
    }
  }
  assert.deepEqual(offenders, [], `external URLs found:\n${offenders.join("\n")}`);
});

test("nothing makes a network call to a non-relative URL", () => {
  const offenders = [];
  for (const file of shippedFiles()) {
    const text = read(file);
    // fetch("..."), new XMLHttpRequest, sendBeacon, WebSocket, EventSource.
    for (const match of text.matchAll(/\bfetch\(\s*([^)]*)/g)) {
      const arg = match[1].trim();
      // A relative path, or a template built from one, is fine.
      if (/^["'`](?!https?:|\/\/)/.test(arg) || arg.startsWith("`")) continue;
      if (/^["'`]/.test(arg)) offenders.push(`${relative(WEB, file)}: fetch(${arg.slice(0, 40)})`);
    }
    for (const pattern of [
      /new\s+XMLHttpRequest/,
      /navigator\.sendBeacon\s*\(/,
      /new\s+WebSocket\s*\(/,
      /new\s+EventSource\s*\(/,
    ]) {
      if (pattern.test(text)) offenders.push(`${relative(WEB, file)}: ${pattern}`);
    }
  }
  assert.deepEqual(offenders, [], `network calls found:\n${offenders.join("\n")}`);
});

test("no analytics, tracking, advertising or cookie code", () => {
  // "segment" is excluded on purpose: the coverage chart has segments.
  const banned = [
    /\bgtag\s*\(/,
    /google-analytics/i,
    /googletagmanager/i,
    /plausible\.io/i,
    /\bmixpanel\b/i,
    /\bhotjar\b/i,
    /\bamplitude\b/i,
    /\bfbq\s*\(/,
    /\bfacebook\.net\b/i,
    /doubleclick/i,
    /\badsbygoogle\b/i,
    /document\.cookie/,
    /\bnavigator\.userAgent\b/,
    /\bsendBeacon\b/,
  ];
  const offenders = [];
  for (const file of shippedFiles()) {
    const text = read(file);
    for (const pattern of banned) {
      if (pattern.test(text)) offenders.push(`${relative(WEB, file)}: ${pattern}`);
    }
  }
  assert.deepEqual(offenders, [], `tracking or cookie code found:\n${offenders.join("\n")}`);
});

test("no browser storage beyond the app's own IndexedDB", () => {
  // The privacy page says data lives in IndexedDB. localStorage and
  // sessionStorage would make that claim incomplete.
  for (const file of shippedFiles()) {
    const text = read(file);
    assert.ok(!/\blocalStorage\b/.test(text), `${relative(WEB, file)} uses localStorage`);
    assert.ok(!/\bsessionStorage\b/.test(text), `${relative(WEB, file)} uses sessionStorage`);
  }
});

test("both pages carry the strict Content-Security-Policy", () => {
  for (const name of ["index.html", "privacy.html"]) {
    const html = read(join(WEB, name));
    const meta = html.match(
      /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/,
    );
    assert.ok(meta, `${name} has no CSP meta tag`);
    const policy = meta[1];
    for (const directive of REQUIRED_CSP) {
      assert.ok(policy.includes(directive), `${name} CSP is missing "${directive}"`);
    }
    // Inline style is allowed only because the charts set widths and colours
    // as style attributes; nothing else is loosened.
    assert.ok(/style-src 'self'/.test(policy), `${name} must allow its own stylesheet`);
    assert.ok(
      !/script-src[^;]*'unsafe-inline'/.test(policy),
      `${name} must not allow inline script`,
    );
    assert.ok(!/script-src[^;]*\*/.test(policy), `${name} must not allow any script host`);
  }
});

test("the pages load no third-party subresource", () => {
  for (const name of ["index.html", "privacy.html"]) {
    const html = read(join(WEB, name));
    for (const match of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
      const url = match[1];
      // Relative, a data: URI for the icon, or the named repo link.
      const ok =
        !/^[a-z]+:/i.test(url) ||
        url.startsWith("data:") ||
        url === REPO_LINK;
      assert.ok(ok, `${name} loads an external resource: ${url}`);
    }
  }
});
