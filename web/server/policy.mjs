/**
 * honamweb policy: which OpenCLI commands may run on the server, and with what
 * argument limits.
 *
 * OpenCLI was written to run on your own machine, next to your own logged-in
 * browser. A public web deployment is a different trust model, so honamweb only
 * executes the subset that is safe there:
 *
 *   - `strategy: public` and `browser: false`  → plain HTTP calls to public APIs
 *   - `access: read`                            → never changes anything
 *   - no local credentials, local files or local apps
 *   - the source answers requests that come from a server at all
 *
 * Everything else stays in the catalog with an explanation and the command to
 * run locally. This module is shared by the build script (to label the catalog)
 * and by the serverless handler (to enforce the same rule at request time).
 */

/** Public, read-only sites that still need something a web server must not have. */
export const WEB_DENY_SITES = new Map([
  ['confluence', 'credentials'],      // ATLASSIAN_* tokens
  ['jira', 'credentials'],            // ATLASSIAN_* tokens
  ['minimax', 'credentials'],         // API key + writes audio files
  ['paperreview', 'credentials'],     // per-submission token, uploads files
  ['spotify', 'local'],               // local OAuth callback server + token file
  ['weread-official', 'credentials'], // WEREAD_API_KEY
  ['xiaoyuzhou', 'local'],            // credentials file in the home directory, writes transcripts
  ['yollomi', 'credentials'],         // API key file

  // Sources that turn away requests from the deployment's servers. Found by running
  // every web-runnable site against https://honamweb.vercel.app (Vercel, region iad1)
  // on 2026-12-11; re-check with `node web/scripts/probe-live.mjs` and edit this list.
  ['1point3acres', 'blocked'],        // HTTP 403 on every page
  ['dictionary', 'blocked'],          // api.dictionaryapi.dev answers HTTP 403
  ['dongchedi', 'blocked'],           // anti-bot page instead of the data
  ['guazi', 'blocked'],               // anti-bot challenge
  ['oeis', 'blocked'],                // HTTP 403
  ['rest-countries', 'blocked'],      // restcountries.com returns nothing for any query
  ['sinablog', 'blocked'],            // search comes back empty for every query
]);

/**
 * @typedef {{site:string,name:string,strategy?:string,browser?:boolean,access?:string,args?:Array<Record<string,unknown>>}} ManifestEntry
 * @typedef {'browser'|'write'|'local'|'credentials'|'blocked'} BlockReason
 */

/**
 * Decide whether a manifest entry can run on the web.
 * @param {ManifestEntry} entry
 * @returns {{ runnable: true } | { runnable: false, reason: BlockReason }}
 */
export function webRunState(entry) {
  if (entry.browser !== false) return { runnable: false, reason: 'browser' };
  if (entry.strategy === 'local') return { runnable: false, reason: 'local' };
  if (entry.strategy !== 'public') return { runnable: false, reason: 'browser' };
  if (entry.access !== 'read') return { runnable: false, reason: 'write' };
  const denied = WEB_DENY_SITES.get(entry.site);
  if (denied) return { runnable: false, reason: /** @type {BlockReason} */ (denied) };
  return { runnable: true };
}

/** @param {ManifestEntry} entry */
export function isWebRunnable(entry) {
  return webRunState(entry).runnable;
}

// ── Argument limits ──────────────────────────────────────────────────────────

/** Longest single argument value accepted from the web. */
export const MAX_ARG_LENGTH = 400;

/**
 * Rate-limit tokens a run spends. Most commands make a request or two; these
 * make many on the visitor's behalf, so they count for more.
 * @type {Map<string, number>}
 */
const RUN_COSTS = new Map([
  ['rss/find', 5], // up to 14 requests to probe a website for feeds
]);

/** @param {{ site: string, name: string }} entry */
export function runCost(entry) {
  return RUN_COSTS.get(`${entry.site}/${entry.name}`) ?? 1;
}

/**
 * Upper bounds for numeric arguments that control how much work a command does.
 * A command's own default always stays reachable, even when it is above the cap.
 * @type {Array<[RegExp, number]>}
 */
const INT_CAPS = [
  [/limit$/i, 100],          // limit, comments-limit, answers-limit, contentLimit
  [/^max-length$/, 20000],
  [/^fragment-size$/, 500],
  [/^replies$/, 50],
  [/^paragraphs$/, 50],
  [/^depth$/, 5],
  [/^days$/, 10],
];

/**
 * @param {{name:string,type?:string,default?:unknown}} argDef
 * @returns {number|null} the largest value honamweb accepts, or null when uncapped
 */
export function intCapFor(argDef) {
  if (argDef.type !== 'int' && argDef.type !== 'number') return null;
  for (const [pattern, cap] of INT_CAPS) {
    if (!pattern.test(argDef.name)) continue;
    const dflt = typeof argDef.default === 'number' ? argDef.default : 0;
    return Math.max(cap, dflt);
  }
  return null;
}

export class PolicyError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {string} [hint]
   * @param {number} [status]
   */
  constructor(code, message, hint, status = 400) {
    super(message);
    this.name = 'PolicyError';
    this.code = code;
    this.hint = hint;
    this.status = status;
  }
}

/**
 * Turn raw web input into kwargs for OpenCLI, rejecting anything outside policy.
 * Values stay strings; OpenCLI's own `coerceAndValidateArgs` does the typing.
 *
 * @param {{args?: Array<{name:string,type?:string,default?:unknown}>}} entry
 * @param {Record<string, string>} raw  argument name → raw string value
 * @returns {Record<string, string>}
 */
export function screenArgs(entry, raw) {
  const defs = new Map((entry.args ?? []).map((a) => [a.name, a]));
  /** @type {Record<string, string>} */
  const out = {};
  for (const [name, value] of Object.entries(raw)) {
    const def = defs.get(name);
    if (!def) {
      const known = [...defs.keys()].join(', ') || '(lệnh này không có tham số)';
      throw new PolicyError('ARGUMENT', `Lệnh này không có tham số "${name}".`, `Tham số hợp lệ: ${known}`);
    }
    if (typeof value !== 'string') {
      throw new PolicyError('ARGUMENT', `Tham số "${name}" phải là một chuỗi.`);
    }
    if (value.length > MAX_ARG_LENGTH) {
      throw new PolicyError('ARGUMENT', `Tham số "${name}" dài quá ${MAX_ARG_LENGTH} ký tự.`, 'Rút gọn giá trị rồi chạy lại.');
    }
    const cap = intCapFor(def);
    if (cap !== null && value.trim() !== '') {
      const num = Number(value);
      if (Number.isFinite(num) && num > cap) {
        throw new PolicyError(
          'ARGUMENT',
          `Trên web, --${name} tối đa là ${cap}.`,
          `Giảm --${name} xuống ${cap} hoặc thấp hơn. Cần nhiều hơn thì chạy OpenCLI trên máy của bạn.`,
        );
      }
    }
    out[name] = value;
  }
  return out;
}
