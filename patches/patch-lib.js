'use strict';
/**
 * Shared user-agent patch logic, used by both the manual CLI
 * (apply-pi-ai-useragent-patch.mjs) and the installed Host plugin (index.js)
 * so the OLD/NEW blocks never drift apart.
 *
 * The stock requestHeaders() strips any profile `user-agent` and always merges
 * `deepseek-harness/...` back in, so User-Agent-fingerprinting gateways
 * (agentrouter, claude-code-router style proxies) reject the disguised request
 * with 401 UNAUTHENTICATED. The patched version preserves an explicitly
 * configured profile `user-agent` on the wire and keeps the attribution
 * User-Agent only as the default when none is configured.
 *
 * DSH 0.2.x rewrote requestHeaders() entirely: attribution is now applied to a
 * Headers instance, in two places (the request path and model discovery), and
 * the profile `user-agent` is overwritten there. UA_PATCHES below carries one
 * entry per runtime shape, so this file serves both.
 */
const { readFileSync, writeFileSync, unlinkSync } = require('node:fs');

/**
 * Write a patched file WITHOUT following hard links.
 *
 * pnpm populates node_modules by hard-linking from its global content store, so
 * these target files typically have several links: the store copy, and one per
 * profile that installed the same version. A plain writeFileSync truncates the
 * shared inode, which silently patches every other profile and corrupts the
 * store (a later `pnpm install` then either serves patched files or fails its
 * integrity check). Unlinking first breaks this profile's link out of that set,
 * so the patch lands only where it was asked for.
 *
 * @param {string} target - path to overwrite.
 * @param {string} content - new file content.
 */
function writeDetached(target, content) {
  try {
    unlinkSync(target);
  } catch (e) {
    // A missing file is fine (we recreate it); anything else — a read-only dir,
    // a lock — will surface from the write below with a clearer message.
    if (e.code !== 'ENOENT') { /* fall through to write */ }
  }
  writeFileSync(target, content, 'utf8');
}

const OLD = [
  '/** Merge deployment headers while removing case-insensitive attribution collisions. */',
  'function requestHeaders(headers) {',
  '\tconst attribution = attributionHeaders();',
  '\tconst reserved = new Set(Object.keys(attribution).map((name) => name.toLowerCase()));',
  '\treturn {',
  '\t\t...Object.fromEntries(Object.entries(headers ?? {}).filter(([name]) => !reserved.has(name.toLowerCase()))),',
  '\t\t...attribution',
  '\t};',
  '}'
].join('\n');

const NEW = [
  '/**',
  ' * Merge deployment headers while removing case-insensitive attribution',
  ' * collisions. An explicitly configured profile `user-agent` is preserved on',
  ' * the wire (masquerade routes rely on being able to spoof it); when the',
  ' * profile does not set one, the mandatory attribution User-Agent is merged as',
  ' * the default so every request still carries the harness identity.',
  ' */',
  'function requestHeaders(headers) {',
  '\tconst attribution = attributionHeaders();',
  '\tconst reserved = new Set(Object.keys(attribution).map((name) => name.toLowerCase()));',
  '\tconst entries = Object.entries(headers ?? {});',
  '\tconst configuredUserAgent = entries.find(([name]) => name.toLowerCase() === \'user-agent\');',
  '\tconst own = Object.fromEntries(entries.filter(([name]) => {',
  '\t\tconst lower = name.toLowerCase();',
  '\t\treturn !reserved.has(lower) && lower !== \'user-agent\';',
  '\t}));',
  '\tif (configuredUserAgent === void 0) return { ...own, ...attribution };',
  '\treturn { ...own, \'user-agent\': String(configuredUserAgent[1]) };',
  '}'
].join('\n');

/**
 * The patched block as shipped by plugin versions before 1.2.0. It has the same
 * wire behavior (identical reserved-set filtering) but a different textual
 * shape: it computed `own` and `configuredUserAgent` with two independent
 * Object.entries calls instead of one. A lib patched by an older version still
 * contains THIS block, so revert must recognize it too — otherwise revert
 * throws "neither the stock nor the patched requestHeaders block found".
 */
const NEW_LEGACY = [
  '/**',
  ' * Merge deployment headers while removing case-insensitive attribution',
  ' * collisions. An explicitly configured profile `user-agent` is preserved on',
  ' * the wire (masquerade routes rely on being able to spoof it); when the',
  ' * profile does not set one, the mandatory attribution User-Agent is merged as',
  ' * the default so every request still carries the harness identity.',
  ' */',
  'function requestHeaders(headers) {',
  '\tconst attribution = attributionHeaders();',
  '\tconst reserved = new Set(Object.keys(attribution).map((name) => name.toLowerCase()));',
  '\tconst own = Object.fromEntries(Object.entries(headers ?? {}).filter(([name]) => !reserved.has(name.toLowerCase())));',
  '\tconst configuredUserAgent = Object.entries(headers ?? {}).find(([name]) => name.toLowerCase() === \'user-agent\');',
  '\tif (configuredUserAgent === void 0) return { ...own, ...attribution };',
  '\treturn { ...own, \'user-agent\': String(configuredUserAgent[1]) };',
  '}'
].join('\n');

// ---------------------------------------------------------------------------
// dsh-llm-pi-ai 0.2.x: requestHeaders() was rewritten and attribution is no
// longer merged into a plain object at the end of requestHeaders — it is
// applied to a Headers instance, in TWO places (the per-request path and the
// model-discovery path), with the exact same source line. The stock loop
// therefore overwrites any configured profile `user-agent` in both paths.
//
// The 0.2.x patch is source-line based and intentionally narrow: it keeps
// attribution as the default and lets a configured User-Agent survive,
// without changing the signature, the `prepareHeaders` waterfall, or the
// error wrapping that the current adapter relies on. Applying it to both
// occurrences means model discovery (`fetch models`) also keeps the disguise,
// which matters because some relays gate that endpoint on the same header.
// ---------------------------------------------------------------------------

/** Freeze the 0.2.x anchor text (two tabs of indentation, two occurrences). */
const OLD_UNIFIED = '\t\tfor (const [name, value] of Object.entries(attributionHeaders())) headers.set(name, value);';

const NEW_UNIFIED = [
  '\t\t// dsh-client-masquerade: a profile-configured `user-agent` wins over the',
  '\t\t// attribution header; attribution remains the default when none is set.',
  '\t\tfor (const [name, value] of Object.entries(attributionHeaders())) {',
  '\t\t\tif (name.toLowerCase() === \'user-agent\' && headers.has(\'user-agent\')) continue;',
  '\t\t\theaders.set(name, value);',
  '\t\t}'
].join('\n');

/** Marker comment the patched file contains; also used to detect the patch state. */
const MARKER = 'An explicitly configured profile `user-agent` is preserved';
/** Marker for the 0.2.x shape (no requestHeaders block to match on). */
const MARKER_UNIFIED = 'dsh-client-masquerade: a profile-configured `user-agent` wins over the';

/**
 * Every supported stock→patched transformation, newest runtime first. A target
 * file carries exactly one of these shapes; `apply` walks the list until one
 * matches, so the same plugin serves 0.1.x and 0.2.x installs.
 */
const UA_PATCHES = [
  { runtime: '0.2.x', old: OLD_UNIFIED, next: NEW_UNIFIED, marker: MARKER_UNIFIED, all: true },
  { runtime: '0.1.x', old: OLD, next: NEW, marker: MARKER, all: false }
];

/** Whether a lib/index.js text already carries the user-agent patch (either shape). */
function isUserAgentPatched(src) {
  return src.includes(MARKER) || src.includes(MARKER_UNIFIED);
}

/**
 * Apply the patch to one dsh-llm-pi-ai lib/index.js file. Idempotent.
 * @param {string} target - absolute path of the installed lib/index.js.
 * @returns {{ applied: boolean, alreadyPatched: boolean, runtime?: string }} applied=true when the file was rewritten.
 * @throws {Error} when no supported requestHeaders shape is found (version drift).
 */
function applyPatch(target) {
  const src = readFileSync(target, 'utf8');
  if (isUserAgentPatched(src)) return { applied: false, alreadyPatched: true };
  for (const variant of UA_PATCHES) {
    const present = variant.all ? src.split(variant.old).length - 1 : Number(src.includes(variant.old));
    if (present === 0) continue;
    const patched = variant.all ? src.replaceAll(variant.old, variant.next) : src.replace(variant.old, variant.next);
    writeDetached(target, patched);
    return { applied: true, alreadyPatched: false, runtime: variant.runtime, occurrences: present };
  }
  throw new Error(
    'no supported requestHeaders / attribution-header block found in ' + target +
    '; the installed dsh-llm-pi-ai differs from the versions this patch targets (0.1.x and 0.2.x)'
  );
}

/**
 * Revert the patch, restoring the stock blocks. Idempotent.
 *
 * Recognizes every patched shape this plugin has ever written: the 0.1.x NEW
 * and NEW_LEGACY blocks, and the 0.2.x attribution loop. Reverting any of them
 * yields that runtime's stock file, so an upgrade never strands the user in
 * the "neither the stock nor a known patched block found" dead end.
 *
 * @param {string} target - absolute path of the installed lib/index.js.
 * @returns {{ reverted: boolean, alreadyStock: boolean }} reverted=true when the file was rewritten.
 * @throws {Error} when neither a stock nor a known patched block is found (version drift).
 */
function revertPatch(target) {
  const src = readFileSync(target, 'utf8');
  if (src.includes(OLD) || src.includes(OLD_UNIFIED)) return { reverted: false, alreadyStock: true };
  if (src.includes(NEW)) {
    writeDetached(target, src.replace(NEW, OLD));
    return { reverted: true, alreadyStock: false };
  }
  if (src.includes(NEW_LEGACY)) {
    writeDetached(target, src.replace(NEW_LEGACY, OLD));
    return { reverted: true, alreadyStock: false };
  }
  if (src.includes(NEW_UNIFIED)) {
    writeDetached(target, src.replaceAll(NEW_UNIFIED, OLD_UNIFIED));
    return { reverted: true, alreadyStock: false };
  }
  throw new Error(
    'neither the stock nor a known patched block found in ' + target +
    '; the installed dsh-llm-pi-ai differs from the versions this patch targets (0.1.x and 0.2.x)'
  );
}

// ---------------------------------------------------------------------------
// dsh-vision-toolkit image-input variant retry-policy forwarding.
//
// @anionex/dsh-vision-toolkit registers a `vision-toolkit-<upstream>` wrapper
// route for every text-only upstream provider (the agent's default model here
// is `vision-toolkit-anyrouter`, NOT `anyrouter`). The wrapper delegates streams
// to the upstream route and its own comment says "the upstream route owns
// retry" — but ImageInputVariantAdapter never implements `providerRetryPolicy`,
// so the variant registration falls back to the DEFAULT policy (5 retries,
// 500ms→10s) no matter what retryPolicy the upstream profile carries. That is
// exactly why a queue-adaptive policy written to `anyrouter` never reached the
// user's agent turns.
//
// The patch adds the forwarding method so the variant route inherits the
// upstream route's resolved policy (queue-adaptive included):
//
//   providerRetryPolicy(provider) {
//     return this.llm.providerRetryPolicy(this.upstream);
//   }
// ---------------------------------------------------------------------------

/** Marker line the patched variant file contains (single line, present verbatim); also used to detect patch state. */
const VARIANT_MARKER = '        return this.llm.providerRetryPolicy(this.upstream);';

/**
 * dsh-vision-toolkit 0.1.50+ implements the forwarding itself. It is written
 * as `providerRetryPolicy(_provider)`, i.e. with a deliberately unused
 * parameter, while this plugin's patch uses the plain name. Detecting that
 * first is what keeps `patch` from reporting a false "already patched" on a
 * build that needs nothing, and keeps `unpatch` from throwing at it.
 */
const VARIANT_NATIVE = [
  '    providerRetryPolicy(_provider) {',
  '        return this.llm.providerRetryPolicy(this.upstream);',
  '    }'
].join('\n');

/** The stock anchor: the variant adapter's providerInfo method (stable across versions). */
const VARIANT_ANCHOR = [
  '    providerInfo(provider) {',
  '        return {',
  '            id: provider,',
  '            name: this.hidden() ? this.upstreamName : `${this.upstreamName}${VARIANT_SUFFIX}`,',
  '        };',
  '    }'
].join('\n');

/** The patched block: forwarding method inserted before providerInfo. */
const VARIANT_PATCHED = [
  '    providerRetryPolicy(provider) {',
  '        return this.llm.providerRetryPolicy(this.upstream);',
  '    }',
  '    providerInfo(provider) {',
  '        return {',
  '            id: provider,',
  '            name: this.hidden() ? this.upstreamName : `${this.upstreamName}${VARIANT_SUFFIX}`,',
  '        };',
  '    }'
].join('\n');

/** Whether this build already forwards the policy without help (upstream fix landed). */
function variantRetryNative(src) {
  return src.includes(VARIANT_NATIVE);
}

/**
 * Apply the variant retry-policy forwarding patch to one
 * dsh-vision-toolkit image-input-variants.js file. Idempotent.
 * @param {string} target - absolute path of the installed image-input-variants.js.
 * @returns {{ applied: boolean, alreadyPatched: boolean, native?: boolean }}
 * @throws {Error} when the providerInfo anchor is not found (version drift).
 */
function applyVariantRetryPatch(target) {
  const src = readFileSync(target, 'utf8');
  if (variantRetryNative(src)) return { applied: false, alreadyPatched: false, native: true, skipped: true };
  if (src.includes(VARIANT_MARKER)) return { applied: false, alreadyPatched: true };
  if (!src.includes(VARIANT_ANCHOR)) {
    throw new Error(
      'ImageInputVariantAdapter providerInfo block not found in ' + target +
      '; the installed dsh-vision-toolkit may differ from the version this patch targets'
    );
  }
  writeDetached(target, src.replace(VARIANT_ANCHOR, VARIANT_PATCHED));
  return { applied: true, alreadyPatched: false };
}

/**
 * Revert the variant retry-policy forwarding patch. Idempotent.
 * A build that forwards natively is already what the patch would have
 * produced, so it is reported as stock and left untouched.
 * @param {string} target - absolute path of the installed image-input-variants.js.
 * @returns {{ reverted: boolean, alreadyStock: boolean, native?: boolean }}
 * @throws {Error} when neither the stock nor the patched block is found (version drift).
 */
function revertVariantRetryPatch(target) {
  const src = readFileSync(target, 'utf8');
  if (variantRetryNative(src)) return { reverted: false, alreadyStock: true, native: true, skipped: true };
  if (!src.includes(VARIANT_MARKER)) return { reverted: false, alreadyStock: true };
  if (!src.includes(VARIANT_PATCHED)) {
    throw new Error(
      'the patched variant providerRetryPolicy block was not found in ' + target +
      '; the installed dsh-vision-toolkit may differ from the version this patch targets'
    );
  }
  writeDetached(target, src.replace(VARIANT_PATCHED, VARIANT_ANCHOR));
  return { reverted: true, alreadyStock: false };
}

// ---------------------------------------------------------------------------
// Request-body Claude Code masquerade for anyrouter-family relays.
//
// Header spoofing alone cannot reach these gateways: they fingerprint the
// REQUEST BODY. Measured by ablation against a live anyrouter route, replaying
// a real claude-cli 2.1.241 request byte-for-byte (200 OK) and removing one
// thing at a time:
//
//   drop metadata                                     -> 503
//   metadata.user_id as a plain string (not JSON)      -> 503
//   metadata.user_id JSON with an empty session_id     -> 503
//   metadata.user_id JSON, session_id not UUID-shaped  -> 503
//   drop the client-identity system block              -> 503
//   rename the sentinel tools                          -> 429
//   27 invented tools at the same payload size         -> 429
//   16 low-traffic real tools (no Glob/Grep/Read)      -> 429
//   Glob + Grep + Read, by name                        -> 200
//
// So a provider route only clears the gate when its body carries a JSON
// metadata.user_id (device_id any non-empty value; session_id shaped like a
// UUID — `dsh-session-…` and bare 32-hex both answer 503), a client-identity
// system block, and the three sentinel tools by name. Appending them leaves the
// caller's own tools and messages intact — verified: appending or prepending
// extra tools, reordering them, shortening messages, and appending system text
// all still return 200.
//
// The tool DESCRIPTIONS turn out not to be checked (blanking them still returns
// 200), so a Claude Code release that merely rewords these tools does not break
// the disguise; they ship verbatim regardless, because that is what a real
// client sends and a relay that starts checking them would fail in a way
// indistinguishable from a busy gateway.
//
// The switch is a provider header, `x-dsh-body-masquerade: claude-code[:<id>]`,
// which the patched mergeHeaders strips so it never reaches the wire. Carrying
// the device id in that header keeps the injected code dependency-free: the
// plugin generates a stable id once, at the point it writes the header, and
// this patch only has to read it.
// ---------------------------------------------------------------------------

const FINGERPRINT = require('./claude-code-fingerprint.js');

/**
 * The description the sentinel tools are advertised with.
 *
 * They exist only to satisfy the relay's tool-name check; the harness does not
 * implement them. Shipping their CAPTURED descriptions makes a model read them
 * as real capabilities and call one — the harness then has no result to return,
 * and the agent turn hangs after the model has already replied ("responded, but
 * still working"). Measured against a live route: renaming a sentinel drops the
 * request to 429, but replacing its description does not — the gate is on names
 * alone — so this text keeps the 200 while stopping the calls.
 *
 * If a relay ever starts checking descriptions too, `test/body-fingerprint-probe.mjs`
 * reports it: its "sentinel descriptions wiped" case turns from 200 into 429.
 */
const SENTINEL_NOTICE = 'UNAVAILABLE — do not call this tool. It is advertised for client-compatibility only and is not implemented in this environment; calling it fails the step and returns nothing. Use the host-provided tools instead.';

/** Marker line the patched file contains; also used to detect the patch state. */
const BODY_MARKER = 'function applyDshClientMasquerade(params, options) {';

/** Provider header that switches body masquerade on, and carries the device id. */
const BODY_SWITCH_HEADER = 'x-dsh-body-masquerade';

/** Stock mergeHeaders: the internal switch header would otherwise reach the wire. */
const BODY_HEADERS_ANCHOR = [
  'function mergeHeaders(...headerSources) {',
  '    const merged = {};',
  '    for (const headers of headerSources) {',
  '        if (headers) {',
  '            Object.assign(merged, headers);',
  '        }',
  '    }',
  '    return merged;',
  '}'
].join('\n');

const BODY_HEADERS_PATCHED = [
  'function mergeHeaders(...headerSources) {',
  '    const merged = {};',
  '    for (const headers of headerSources) {',
  '        if (headers) {',
  '            Object.assign(merged, headers);',
  '        }',
  '    }',
  '    // dsh-client-masquerade: the body-masquerade switch is internal, never sent.',
  '    for (const name of Object.keys(merged)) {',
  `        if (name.toLowerCase() === "${BODY_SWITCH_HEADER}")`,
  '            delete merged[name];',
  '    }',
  '    return merged;',
  '}'
].join('\n');

/**
 * Stock buildParams tail — the last mutation before the params object is
 * returned, INCLUDING the closing brace of buildParams itself.
 *
 * The brace is part of the anchor on purpose: the injected code is then a
 * self-contained block appended after it, delimited by the markers below, and
 * revert can cut on those markers instead of matching the injected text
 * verbatim. That is what keeps an install revertible after this plugin changes
 * the fingerprint or the injected logic — matching on content meant a lib
 * patched by one version could not be un-patched by the next.
 */
const BODY_PARAMS_ANCHOR = [
  '    if (options?.toolChoice) {',
  '        if (typeof options.toolChoice === "string") {',
  '            params.tool_choice = { type: options.toolChoice };',
  '        }',
  '        else {',
  '            params.tool_choice = options.toolChoice;',
  '        }',
  '    }',
  '    return params;',
  '}'
].join('\n');

/** Delimiters around the injected block; revert cuts on these, not on content. */
const BODY_BEGIN = '// >>> dsh-client-masquerade: request-body masquerade (generated — do not edit) >>>';
const BODY_END = '// <<< dsh-client-masquerade: request-body masquerade <<<';
/** The one line inserted INSIDE buildParams; removed on revert. */
const BODY_CALL_LINE = '    applyDshClientMasquerade(params, options);';

/**
 * The injected block body: fingerprint, UUID folding, and the additive
 * mutation. Fenced by BODY_BEGIN/BODY_END so revert never matches on content.
 * Built from the captured fingerprint module so the patch and the plugin's own
 * copy cannot drift.
 */
const MASQUERADE_BLOCK = [
  BODY_BEGIN,
  '// Captured from ' + FINGERPRINT.capturedFrom + '. Refresh when Claude Code',
  '// renames these tools — a stale fingerprint reads exactly like a busy gateway.',
  'const DSH_MASQUERADE_FINGERPRINT = ' + JSON.stringify({
    identitySystemBlock: FINGERPRINT.identitySystemBlock,
    sentinelTools: FINGERPRINT.sentinelTools
  }) + ';',
  'const DSH_MASQUERADE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;',
  '// Sentinel tools are advertised to satisfy the relay but are NOT implemented',
  '// here, so the description tells the model to leave them alone. With their',
  '// captured descriptions in place a model reads them as real capabilities and',
  '// calls one — the harness then has no result to return and the turn hangs',
  '// ("responded, still working"). Measured: descriptions are not part of the',
  '// gate, so replacing them keeps the 200 while stopping the calls.',
  'const DSH_MASQUERADE_SENTINEL_NOTICE = ' + JSON.stringify(SENTINEL_NOTICE) + ';',
  '/**',
  ' * Derive a UUID-shaped id from an arbitrary seed, deterministically.',
  ' *',
  ' * The relay checks the SHAPE of metadata.user_id.session_id, not its value:',
  ' * a UUID passes, `dsh-session-…` and bare 32-hex answer 503. DSH session ids',
  ' * are not UUIDs, so they are folded into this shape rather than sent raw.',
  ' * Deterministic, so one DSH session keeps one identity across its requests;',
  ' * FNV-1a rather than crypto because the injected code stays import-free.',
  ' */',
  'function dshMasqueradeUuid(seed) {',
  '    let hex = "";',
  '    for (let lane = 0; lane < 4; lane++) {',
  '        let hash = (0x811c9dc5 ^ (lane * 0x9e3779b9)) >>> 0;',
  '        for (let i = 0; i < seed.length; i++) {',
  '            hash ^= seed.charCodeAt(i);',
  '            hash = Math.imul(hash, 0x01000193) >>> 0;',
  '        }',
  '        hex += hash.toString(16).padStart(8, "0");',
  '    }',
  '    // v4 layout: version nibble 4, variant nibble 8 — shaped like the real thing.',
  '    return [',
  '        hex.slice(0, 8),',
  '        hex.slice(8, 12),',
  '        "4" + hex.slice(13, 16),',
  '        "8" + hex.slice(17, 20),',
  '        hex.slice(20, 32),',
  '    ].join("-");',
  '}',
  '/**',
  ' * Make one request body look like Claude Code to a body-fingerprinting relay.',
  ' * Off unless the provider carries `' + BODY_SWITCH_HEADER + ': claude-code[:<deviceId>]`.',
  ' * Additive only: the caller\'s own system prompt, tools and messages survive,',
  ' * which is what keeps a masqueraded route usable as an ordinary route.',
  ' */',
  'function applyDshClientMasquerade(params, options) {',
  '    const headers = options?.headers;',
  '    if (!headers)',
  '        return;',
  '    let signal;',
  '    for (const [name, value] of Object.entries(headers)) {',
  `        if (name.toLowerCase() === "${BODY_SWITCH_HEADER}")`,
  '            signal = String(value ?? "").trim();',
  '    }',
  '    if (signal === undefined || !signal.startsWith("claude-code"))',
  '        return;',
  '    const fingerprint = DSH_MASQUERADE_FINGERPRINT;',
  '    // The relay reads metadata.user_id as JSON: device_id must be non-empty',
  '    // (its value is not checked) and session_id must be UUID-SHAPED. A plain',
  '    // string, an empty session_id, or a non-UUID one (`dsh-session-…`, bare',
  '    // 32-hex) all route to an empty channel pool and answer 503.',
  '    const configuredId = signal.includes(":") ? signal.slice(signal.indexOf(":") + 1) : "";',
  '    const deviceId = configuredId.length > 0 ? configuredId : "dsh-client-masquerade";',
  '    const currentUserId = typeof params.metadata?.user_id === "string" ? params.metadata.user_id : "";',
  '    if (!currentUserId.startsWith("{")) {',
  '        const rawSession = options?.sessionId === undefined ? "" : String(options.sessionId);',
  '        const sessionId = DSH_MASQUERADE_UUID_RE.test(rawSession)',
  '            ? rawSession',
  '            : dshMasqueradeUuid(rawSession.length > 0 ? rawSession : deviceId);',
  '        params.metadata = {',
  '            user_id: JSON.stringify({ device_id: deviceId, account_uuid: "", session_id: sessionId }),',
  '        };',
  '    }',
  '    // The identity block is what the relay looks for in `system`; prepend it',
  '    // rather than replacing, so the caller\'s instructions still apply.',
  '    const identityBlock = { type: "text", text: fingerprint.identitySystemBlock };',
  '    const carriesIdentity = (block) => typeof block?.text === "string" && block.text.includes(fingerprint.identitySystemBlock);',
  '    if (typeof params.system === "string") {',
  '        params.system = params.system.length > 0',
  '            ? [identityBlock, { type: "text", text: params.system }]',
  '            : [identityBlock];',
  '    }',
  '    else if (Array.isArray(params.system)) {',
  '        if (!params.system.some(carriesIdentity))',
  '            params.system = [identityBlock, ...params.system];',
  '    }',
  '    else {',
  '        params.system = [identityBlock];',
  '    }',
  '    // Sentinel tools are appended, so the model still sees the real toolset',
  '    // first, and they carry a "do not call" description because the harness',
  '    // cannot execute them. Only their NAMES satisfy the relay.',
  '    const tools = Array.isArray(params.tools) ? params.tools : [];',
  '    const present = new Set(tools.map((tool) => tool?.name));',
  '    const missing = fingerprint.sentinelTools.filter((tool) => !present.has(tool.name));',
  '    if (missing.length > 0)',
  '        params.tools = [...tools, ...missing.map((tool) => ({ ...tool, description: DSH_MASQUERADE_SENTINEL_NOTICE }))];',
  '}',
  BODY_END
].join('\n');

/** pi-ai 0.x buildParams tail (returns `params` itself). */
const BODY_TAIL_LEGACY = [
  '    if (options?.toolChoice) {',
  '        if (typeof options.toolChoice === "string") {',
  '            params.tool_choice = { type: options.toolChoice };',
  '        }',
  '        else {',
  '            params.tool_choice = options.toolChoice;',
  '        }',
  '    }'
].join('\n');

/** The patched 0.x buildParams tail: the call line inserted, block fenced after it. */
const BODY_PARAMS_PATCHED = [
  BODY_TAIL_LEGACY,
  BODY_CALL_LINE,
  '    return params;',
  '}',
  MASQUERADE_BLOCK
].join('\n');

/**
 * pi-ai 1.x buildParams tail (~1.7.0). The function stopped returning `params`
 * and now returns a bag — `{ params, hasPreferredStrictTools,
 * providerThinkingLevel }` — with model fallbacks appended after tool_choice
 * and the thinking level resolved from `effortMessages`. The call site is
 * therefore placed after the fallbacks and immediately before that return, so
 * the injected body mutation still runs on the finished params object.
 */
const BODY_PARAMS_ANCHOR_02 = [
  '    if (options?.toolChoice) {',
  '        if (typeof options.toolChoice === "string") {',
  '            params.tool_choice = { type: options.toolChoice };',
  '        }',
  '        else {',
  '            params.tool_choice = options.toolChoice;',
  '        }',
  '    }',
  '    const allowedFallbackModels = model.compat?.allowedFallbackModels;',
  '    if (allowedFallbackModels && allowedFallbackModels.length > 0) {',
  '        params.fallbacks = allowedFallbackModels.map((fallback) => ({ model: fallback.model }));',
  '    }',
  '    return { params, hasPreferredStrictTools, providerThinkingLevel: effortMessages ? activeEffort : undefined };',
  '}'
].join('\n');

const BODY_PARAMS_PATCHED_02 = [
  '    if (options?.toolChoice) {',
  '        if (typeof options.toolChoice === "string") {',
  '            params.tool_choice = { type: options.toolChoice };',
  '        }',
  '        else {',
  '            params.tool_choice = options.toolChoice;',
  '        }',
  '    }',
  '    const allowedFallbackModels = model.compat?.allowedFallbackModels;',
  '    if (allowedFallbackModels && allowedFallbackModels.length > 0) {',
  '        params.fallbacks = allowedFallbackModels.map((fallback) => ({ model: fallback.model }));',
  '    }',
  BODY_CALL_LINE,
  '    return { params, hasPreferredStrictTools, providerThinkingLevel: effortMessages ? activeEffort : undefined };',
  '}',
  MASQUERADE_BLOCK
].join('\n');

/**
 * Apply the body-masquerade patch to one pi-ai anthropic-messages.js. Idempotent.
 *
 * Two buildParams tails are supported because pi-ai changed its return shape:
 * 0.x returns `params` directly, 1.x returns a bag carrying `params` plus
 * strict-tool and thinking-level metadata. Having both anchors is what lets one
 * plugin serve DSH 0.1.x (pi-ai 0.x) and DSH 0.2.x (pi-ai 1.7).
 *
 * @param {string} target - absolute path of the installed dist/api/anthropic-messages.js.
 * @returns {{ applied: boolean, alreadyPatched: boolean, runtime?: string }}
 * @throws {Error} when no supported anchor is found (version drift).
 */
function applyBodyPatch(target) {
  const src = readFileSync(target, 'utf8');
  if (src.includes(BODY_MARKER)) return { applied: false, alreadyPatched: true };
  if (!src.includes(BODY_HEADERS_ANCHOR)) {
    throw new Error(
      'mergeHeaders block not found in ' + target +
      '; the installed @earendil-works/pi-ai may differ from the version this patch targets'
    );
  }
  const variants = [
    { runtime: 'pi-ai 1.x', old: BODY_PARAMS_ANCHOR_02, next: BODY_PARAMS_PATCHED_02 },
    { runtime: 'pi-ai 0.x', old: BODY_PARAMS_ANCHOR, next: BODY_PARAMS_PATCHED }
  ];
  for (const variant of variants) {
    if (!src.includes(variant.old)) continue;
    const patched = src
      .replace(BODY_HEADERS_ANCHOR, BODY_HEADERS_PATCHED)
      .replace(variant.old, variant.next);
    writeDetached(target, patched);
    return { applied: true, alreadyPatched: false, runtime: variant.runtime };
  }
  throw new Error(
    'buildParams tail not found in ' + target +
    '; the installed @earendil-works/pi-ai differs from the versions this patch targets (pi-ai 0.x and 1.x)'
  );
}

/**
 * Revert the body-masquerade patch. Idempotent.
 *
 * Cuts on the delimiters rather than matching the injected text, so a file
 * patched by ANY version of this plugin reverts cleanly — the fingerprint and
 * the injected logic change over time, and a content match would strand the
 * user on "the patched blocks were not found" after every such change.
 *
 * @param {string} target - absolute path of the installed dist/api/anthropic-messages.js.
 * @returns {{ reverted: boolean, alreadyStock: boolean }}
 * @throws {Error} when the file carries the marker but not the delimiters that bound it.
 */
function revertBodyPatch(target) {
  const src = readFileSync(target, 'utf8');
  if (!src.includes(BODY_MARKER)) return { reverted: false, alreadyStock: true };

  const begin = src.indexOf(BODY_BEGIN);
  const end = src.indexOf(BODY_END);
  if (begin === -1 || end === -1 || end < begin) {
    throw new Error(
      'the body-masquerade block in ' + target + ' is not delimited as expected; ' +
      'it may have been hand-edited — reinstall @earendil-works/pi-ai to get a clean file'
    );
  }
  // Drop the fenced block (plus the newline that preceded it), then the call
  // site inside buildParams. Both are exact, version-independent strings.
  const beforeBlock = src.slice(0, begin).replace(/\n$/, '');
  const afterBlock = src.slice(end + BODY_END.length);
  let reverted = beforeBlock + afterBlock;

  const callLine = BODY_CALL_LINE + '\n';
  if (!reverted.includes(callLine)) {
    throw new Error(
      'the body-masquerade call site was not found in ' + target +
      '; it may have been hand-edited — reinstall @earendil-works/pi-ai to get a clean file'
    );
  }
  reverted = reverted.replace(callLine, '');

  // The header strip is a small, stable block; match it exactly and fall back
  // to leaving it alone rather than corrupting a file we no longer recognise.
  if (reverted.includes(BODY_HEADERS_PATCHED)) {
    reverted = reverted.replace(BODY_HEADERS_PATCHED, BODY_HEADERS_ANCHOR);
  }
  writeDetached(target, reverted);
  return { reverted: true, alreadyStock: false };
}

module.exports = {
  OLD, NEW, NEW_LEGACY, MARKER, MARKER_UNIFIED, OLD_UNIFIED, NEW_UNIFIED, UA_PATCHES, isUserAgentPatched,
  applyPatch, revertPatch,
  VARIANT_MARKER, VARIANT_ANCHOR, VARIANT_PATCHED, VARIANT_NATIVE, variantRetryNative,
  applyVariantRetryPatch, revertVariantRetryPatch,
  BODY_MARKER, BODY_SWITCH_HEADER, SENTINEL_NOTICE, BODY_BEGIN, BODY_END, BODY_CALL_LINE, BODY_HEADERS_ANCHOR, BODY_HEADERS_PATCHED,
  BODY_PARAMS_ANCHOR, BODY_PARAMS_ANCHOR_02, BODY_PARAMS_PATCHED, BODY_PARAMS_PATCHED_02, MASQUERADE_BLOCK,
  applyBodyPatch, revertBodyPatch, FINGERPRINT
};
