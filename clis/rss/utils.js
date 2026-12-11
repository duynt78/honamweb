// Shared helpers for the rss adapter: a bounded fetch, a small tolerant XML
// reader, RSS / Atom / JSON Feed parsing, and feed discovery on a web page.
//
// Added by honamweb (2026-12-11); not part of upstream OpenCLI.
//
// Everything here reads text that an arbitrary website sent, so every scanner
// is a single forward pass (no backtracking regular expressions over the whole
// body) and every loop is bounded by a size, node or request cap.
import { ArgumentError, CommandExecutionError } from '@jackwener/opencli/errors';

const UA = 'opencli-rss-adapter (+https://github.com/duynt78/honamweb)';
export const FEED_ACCEPT = 'application/rss+xml, application/atom+xml, application/feed+json, application/xml;q=0.9, text/xml;q=0.9, application/json;q=0.8, */*;q=0.5';
export const PAGE_ACCEPT = 'text/html, application/xhtml+xml, application/rss+xml;q=0.9, application/atom+xml;q=0.9, application/xml;q=0.8, */*;q=0.5';

/** A feed larger than this is read up to the cap; the items that fit are still returned. */
export const MAX_FEED_BYTES = 4_000_000;
/** Feed links live in a page's head and navigation; one megabyte of HTML is plenty. */
export const MAX_PAGE_BYTES = 1_000_000;
export const FETCH_TIMEOUT_MS = 12_000;
export const SUMMARY_LENGTH = 280;

const MAX_XML_NODES = 300_000;
const MAX_XML_DEPTH = 64;

// ── Arguments ────────────────────────────────────────────────────────────────

/**
 * Turn what a person typed (`example.com`, `https://example.com/feed.xml`) into a URL.
 * @param {unknown} raw
 * @param {string} label used in error messages, e.g. `rss read url`
 * @returns {URL}
 */
export function normalizeAddress(raw, label) {
    const text = String(raw ?? '').trim();
    const example = 'For example: example.com or https://example.com/feed.xml';
    if (!text) throw new ArgumentError(`${label} is required`, example);
    if (/\s/.test(text)) throw new ArgumentError(`${label} "${text}" is not a web address`, example);
    let candidate = text.replace(/^feed:(?=https?:\/\/)/i, '').replace(/^feed:\/\//i, 'https://');
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) candidate = `https://${candidate.replace(/^\/\//, '')}`;
    let url;
    try {
        url = new URL(candidate);
    }
    catch {
        throw new ArgumentError(`${label} "${text}" is not a web address`, example);
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
        throw new ArgumentError(`${label} must start with http:// or https://`, example);
    }
    if (url.username || url.password) {
        throw new ArgumentError(`${label} must not contain a user name or password`);
    }
    const host = url.hostname;
    const isIp = /^\[.*\]$/.test(host) || /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
    if (!host.includes('.') && host !== 'localhost' && !isIp) {
        throw new ArgumentError(`${label} "${text}" is not a full web address`, `Include the ending of the domain, for example ${host}.com`);
    }
    url.hash = '';
    return url;
}

export function requireBoundedInt(value, defaultValue, maxValue, label) {
    const raw = value ?? defaultValue;
    const n = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isInteger(n) || n <= 0) {
        throw new ArgumentError(`${label} must be a positive integer`);
    }
    if (n > maxValue) {
        throw new ArgumentError(`${label} must be <= ${maxValue}`);
    }
    return n;
}

// ── Fetching ─────────────────────────────────────────────────────────────────

/**
 * GET a URL and return its body as text, reading at most `maxBytes`.
 * @param {URL|string} url
 * @param {{ accept: string, maxBytes: number, label: string, timeoutMs?: number }} options
 * @returns {Promise<{ text: string, truncated: boolean, finalUrl: string, contentType: string }>}
 */
export async function fetchBody(url, options) {
    const { accept, maxBytes, label, timeoutMs = FETCH_TIMEOUT_MS } = options;
    const target = String(url);
    let resp;
    try {
        resp = await fetch(target, {
            headers: { 'user-agent': UA, accept },
            redirect: 'follow',
            signal: AbortSignal.timeout(timeoutMs),
        });
    }
    catch (err) {
        throw requestError(label, target, err, timeoutMs);
    }
    if (!resp.ok) {
        try { await resp.body?.cancel(); } catch { /* nothing to release */ }
        const error = new CommandExecutionError(`${label} returned HTTP ${resp.status} (${target})`, httpHint(resp.status));
        error.httpStatus = resp.status;
        throw error;
    }
    let body;
    try {
        body = await readCapped(resp, maxBytes);
    }
    catch (err) {
        throw requestError(label, target, err, timeoutMs);
    }
    const contentType = resp.headers.get('content-type') ?? '';
    return {
        text: decodeBody(body.bytes, contentType),
        truncated: body.truncated,
        finalUrl: resp.url || target,
        contentType: contentType.toLowerCase(),
    };
}

function httpHint(status) {
    if (status === 401 || status === 403) return 'The site refuses this request. It may block automated readers, or the address may need a login.';
    if (status === 404 || status === 410) return 'Nothing is published at this address. Check it, or run `opencli rss find <website>` to look the feed up.';
    if (status === 429) return 'The site is rate limiting requests. Try again in a few minutes.';
    if (status >= 500) return 'The site had a problem answering. Try again later.';
    return undefined;
}

function requestError(label, target, err, timeoutMs) {
    const cause = err?.cause ?? err;
    const code = String(cause?.code ?? err?.code ?? '');
    if (code === 'NET_BLOCKED') {
        // The host refuses this destination (a private address, an unusual port). Say which rule applied.
        const reason = typeof cause?.message === 'string' && cause.message ? ` (${cause.message})` : '';
        return new ArgumentError(`${label}: ${target} is not a public web address`, `Only addresses on the public internet, on the standard web ports, can be read here${reason}.`);
    }
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError' || code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'ETIMEDOUT') {
        const error = new CommandExecutionError(`${label} got no answer within ${Math.round(timeoutMs / 1000)}s (${target})`, 'The site is slow or does not answer from this network. Try again later.');
        error.network = 'timeout';
        return error;
    }
    const reason = cause?.message && cause.message !== err?.message ? `${err.message}: ${cause.message}` : String(err?.message ?? err);
    const hint = code === 'ENOTFOUND' || code === 'EAI_AGAIN'
        ? 'No such host. Check the spelling of the address.'
        : 'Check that the site is reachable from this network.';
    const error = new CommandExecutionError(`${label} request failed: ${reason} (${target})`, hint);
    error.network = code || 'failed';
    return error;
}

async function readCapped(resp, maxBytes) {
    if (!resp.body) return { bytes: Buffer.alloc(0), truncated: false };
    const reader = resp.body.getReader();
    const chunks = [];
    let total = 0;
    let truncated = false;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (total + value.byteLength > maxBytes) {
            chunks.push(value.subarray(0, maxBytes - total));
            truncated = true;
            try { await reader.cancel(); } catch { /* the connection is going away anyway */ }
            break;
        }
        chunks.push(value);
        total += value.byteLength;
    }
    return { bytes: Buffer.concat(chunks), truncated };
}

/** Decode a response body: byte-order mark, then the HTTP charset, then the document's own declaration. */
export function decodeBody(bytes, contentType = '') {
    let charset = '';
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) charset = 'utf-8';
    else if (bytes[0] === 0xff && bytes[1] === 0xfe) charset = 'utf-16le';
    else if (bytes[0] === 0xfe && bytes[1] === 0xff) charset = 'utf-16be';
    if (!charset) charset = /charset\s*=\s*["']?([\w.:-]+)/i.exec(contentType)?.[1] ?? '';
    if (!charset) {
        const head = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, 1024)).toString('latin1');
        charset = /<\?xml[^>]*\bencoding\s*=\s*["']([\w.:-]+)["']/i.exec(head)?.[1]
            ?? /<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/i.exec(head)?.[1]
            ?? '';
    }
    try {
        return new TextDecoder(charset || 'utf-8').decode(bytes);
    }
    catch {
        // An encoding label this runtime does not know: UTF-8 is the best remaining guess.
        return new TextDecoder('utf-8').decode(bytes);
    }
}

// ── Text ─────────────────────────────────────────────────────────────────────

const LATIN1 = ('nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 '
    + 'acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig '
    + 'Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave '
    + 'Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave '
    + 'iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml').split(' ');

/** @type {Record<string, string>} */
const NAMED_ENTITIES = Object.assign(Object.create(null), {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
    ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”',
    bdquo: '„', hellip: '…', bull: '•', prime: '′', Prime: '″', lsaquo: '‹', rsaquo: '›',
    euro: '€', trade: '™', larr: '←', uarr: '↑', rarr: '→', darr: '↓', harr: '↔',
    minus: '−', le: '≤', ge: '≥', ne: '≠', asymp: '≈', infin: '∞', dagger: '†',
    Dagger: '‡', permil: '‰', ensp: ' ', emsp: ' ', thinsp: ' ', zwnj: '‌', zwj: '‍',
    lrm: '‎', rlm: '‏', OElig: 'Œ', oelig: 'œ', Scaron: 'Š', scaron: 'š', Yuml: 'Ÿ',
    fnof: 'ƒ', circ: 'ˆ', tilde: '˜',
});
LATIN1.forEach((name, i) => { NAMED_ENTITIES[name] = String.fromCharCode(160 + i); });

/** Decode numeric and named character references; unknown ones are left as written. */
export function decodeEntities(text) {
    const source = String(text ?? '');
    if (!source.includes('&')) return source;
    return source.replace(/&(#[xX][0-9a-fA-F]{1,6}|#\d{1,7}|[A-Za-z][A-Za-z0-9]{1,30});/g, (whole, body) => {
        if (body[0] === '#') {
            const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
            const valid = code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
            return valid ? String.fromCodePoint(code) : whole;
        }
        return NAMED_ENTITIES[body] ?? whole;
    });
}

function squash(text) {
    return text.replace(/[\s ​﻿]+/g, ' ').trim();
}

const BLOCK_TAGS = new Set(['p', 'div', 'br', 'li', 'ul', 'ol', 'tr', 'td', 'th', 'table', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'blockquote', 'section', 'article', 'figure', 'figcaption', 'pre', 'hr', 'dd', 'dt', 'img']);

function isNameStart(code) {
    return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 58 || code > 127;
}

function isSpace(code) {
    return code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
}

/**
 * Reduce an HTML fragment to its text. One forward pass; an unfinished tag at
 * the end is dropped, a lone `<` in running text is kept.
 */
export function htmlToText(html, maxInput = 40_000) {
    let source = String(html ?? '');
    if (!source) return '';
    if (source.length > maxInput) source = source.slice(0, maxInput);
    if (!source.includes('<')) return squash(decodeEntities(source));
    const n = source.length;
    let lower = '';
    let out = '';
    let i = 0;
    while (i < n) {
        const lt = source.indexOf('<', i);
        if (lt === -1) { out += source.slice(i); break; }
        out += source.slice(i, lt);
        if (source.startsWith('<!--', lt)) {
            const end = source.indexOf('-->', lt + 4);
            if (end === -1) break;
            i = end + 3;
            continue;
        }
        let at = lt + 1;
        const closing = source[at] === '/';
        if (closing) at++;
        if (at >= n || !(isNameStart(source.charCodeAt(at)) || source[at] === '!' || source[at] === '?')) {
            out += '<';
            i = lt + 1;
            continue;
        }
        const gt = source.indexOf('>', at);
        if (gt === -1) break;
        let nameEnd = at;
        while (nameEnd < gt && !isSpace(source.charCodeAt(nameEnd)) && source[nameEnd] !== '/') nameEnd++;
        const name = source.slice(at, nameEnd).toLowerCase();
        if (!closing && (name === 'script' || name === 'style')) {
            lower ||= source.toLowerCase();
            const close = lower.indexOf(`</${name}`, gt + 1);
            if (close === -1) break;
            const closeEnd = source.indexOf('>', close);
            if (closeEnd === -1) break;
            i = closeEnd + 1;
            continue;
        }
        if (BLOCK_TAGS.has(name)) out += ' ';
        i = gt + 1;
    }
    return squash(decodeEntities(out));
}

/** Feed titles are meant to be plain text, but many carry inline markup or doubly escaped entities. */
export function cleanInline(text) {
    const source = String(text ?? '');
    if (/<\/?(?:b|i|em|strong|span|a|u|br|sup|sub|font|code|mark|small|cite|q|abbr)\b[^>]{0,200}>/i.test(source)) {
        return htmlToText(source, 4000);
    }
    return squash(decodeEntities(source));
}

export function truncate(text, max = SUMMARY_LENGTH) {
    if (text.length <= max) return text;
    let cut = text.slice(0, max - 1);
    const last = cut.charCodeAt(cut.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
    return `${cut.trimEnd()}…`;
}

// ── Dates ────────────────────────────────────────────────────────────────────

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const ZONES = { ut: 0, utc: 0, gmt: 0, z: 0, est: -300, edt: -240, cst: -360, cdt: -300, mst: -420, mdt: -360, pst: -480, pdt: -420 };

function offsetMinutes(text) {
    if (!text) return null;
    const lower = text.toLowerCase();
    if (lower in ZONES) return ZONES[lower];
    // `+0700`, `+07:00`, and the `GMT+7` / `UTC+07:00` forms some publishers write.
    const m = /^(?:gmt|utc|ut)?([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(lower);
    if (!m) return null;
    const hours = Number(m[2]);
    const mins = Number(m[3] ?? 0);
    if (hours > 14 || mins > 59) return null;
    const minutes = hours * 60 + mins;
    return m[1] === '-' ? -minutes : minutes;
}

const pad = (value, width = 2) => String(value).padStart(width, '0');

/**
 * Read the two date formats feeds use (RFC 822 and ISO 8601) and write ISO 8601
 * that keeps the feed's own UTC offset. Anything else is passed through as written:
 * guessing at `11/12/2026` would silently produce wrong dates.
 *
 * @returns {{ text: string, time: number | null } | null} null when there is no date
 */
export function normalizeDate(raw) {
    const text = squash(String(raw ?? ''));
    if (!text) return null;
    if (text.length > 80) return { text: text.slice(0, 60), time: null };
    let parts = null;
    const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:[.,]\d+)?)?\s*([Zz]|[+-]\d{2}(?::?\d{2})?)?)?$/.exec(text);
    if (iso) {
        parts = {
            year: Number(iso[1]), month: Number(iso[2]), day: Number(iso[3]),
            hasTime: iso[4] !== undefined,
            hour: Number(iso[4] ?? 0), minute: Number(iso[5] ?? 0), second: Number(iso[6] ?? 0),
            offset: offsetMinutes(iso[7] ?? ''),
        };
    }
    else {
        const rfc = /^(?:[^\d\s,]{2,12},?\s+)?(\d{1,2})[\s-]+([A-Za-z]{3,9})\.?[\s-]+(\d{2,4})(?:[\s,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?(?:\s*((?:GMT|UTC|UT)?[+-]\d{1,2}(?::?\d{2})?|[A-Za-z]{1,5}))?$/i.exec(text);
        const month = rfc ? MONTHS[rfc[2].slice(0, 3).toLowerCase()] : undefined;
        if (rfc && month) {
            let year = Number(rfc[3]);
            if (rfc[3].length <= 2) year += year < 50 ? 2000 : 1900;
            const zone = rfc[7] ?? '';
            const offset = offsetMinutes(zone);
            // A zone name this table does not know would be silently read as UTC; leave such dates alone.
            if (zone === '' || offset !== null) {
                parts = {
                    year, month, day: Number(rfc[1]),
                    hasTime: rfc[4] !== undefined,
                    hour: Number(rfc[4] ?? 0), minute: Number(rfc[5] ?? 0), second: Number(rfc[6] ?? 0),
                    offset,
                };
            }
        }
    }
    if (!parts) return { text: text.slice(0, 60), time: null };
    const { year, month, day, hasTime, hour, minute, second, offset } = parts;
    const valid = month >= 1 && month <= 12 && day >= 1 && day <= 31 && hour <= 23 && minute <= 59 && second <= 60;
    if (!valid) return { text: text.slice(0, 60), time: null };
    const time = Date.UTC(year, month - 1, day, hour, minute, Math.min(second, 59)) - (offset ?? 0) * 60_000;
    const date = `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
    if (!hasTime) return { text: date, time };
    let zone = '';
    if (offset === 0) zone = 'Z';
    else if (offset !== null) {
        const abs = Math.abs(offset);
        zone = `${offset < 0 ? '-' : '+'}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
    }
    return { text: `${date}T${pad(hour)}:${pad(minute)}:${pad(second)}${zone}`, time };
}

// ── XML ──────────────────────────────────────────────────────────────────────

/**
 * Read one start tag beginning at `source[lt] === '<'`.
 * @returns {{ name: string, attrs: Record<string, string>, selfClosing: boolean, end: number } | null}
 *   null when the `<` does not start a tag (for example `a < b`)
 */
export function readTag(source, lt) {
    const n = source.length;
    let i = lt + 1;
    if (i >= n || !isNameStart(source.charCodeAt(i))) return null;
    let j = i;
    while (j < n) {
        const c = source.charCodeAt(j);
        if (isSpace(c) || c === 47 || c === 62) break;
        j++;
    }
    const name = source.slice(i, j).toLowerCase();
    /** @type {Record<string, string>} */
    const attrs = Object.create(null);
    i = j;
    for (;;) {
        while (i < n && isSpace(source.charCodeAt(i))) i++;
        if (i >= n) return { name, attrs, selfClosing: false, end: n };
        const ch = source.charCodeAt(i);
        if (ch === 62) return { name, attrs, selfClosing: false, end: i + 1 };
        if (ch === 47) {
            if (source.charCodeAt(i + 1) === 62) return { name, attrs, selfClosing: true, end: i + 2 };
            i++;
            continue;
        }
        j = i;
        while (j < n) {
            const c = source.charCodeAt(j);
            if (isSpace(c) || c === 61 || c === 62 || c === 47) break;
            j++;
        }
        if (j === i) { i++; continue; } // a stray "=": skip it
        const attrName = source.slice(i, j).toLowerCase();
        i = j;
        while (i < n && isSpace(source.charCodeAt(i))) i++;
        let value = '';
        if (source.charCodeAt(i) === 61) {
            i++;
            while (i < n && isSpace(source.charCodeAt(i))) i++;
            const quote = source[i];
            if (quote === '"' || quote === "'") {
                const close = source.indexOf(quote, i + 1);
                value = source.slice(i + 1, close === -1 ? n : close);
                i = close === -1 ? n : close + 1;
            }
            else {
                j = i;
                while (j < n) {
                    const c = source.charCodeAt(j);
                    if (isSpace(c) || c === 62) break;
                    j++;
                }
                value = source.slice(i, j);
                i = j;
            }
        }
        if (!(attrName in attrs)) attrs[attrName] = decodeEntities(value);
    }
}

/**
 * @typedef {{ name: string, attrs: Record<string, string>, children: Array<XmlNode | string> }} XmlNode
 */

/**
 * A small non-validating XML reader. Element and attribute names are lowercased.
 * It never throws: a document that stops halfway (a feed cut at the size cap)
 * yields the elements read so far, and stray end tags are ignored.
 * @param {string} source
 * @returns {XmlNode} a `#document` node
 */
export function parseXml(source) {
    /** @type {XmlNode} */
    const root = { name: '#document', attrs: Object.create(null), children: [] };
    const stack = [root];
    const n = source.length;
    let nodes = 0;
    let i = 0;
    const top = () => stack[stack.length - 1];
    while (i < n && nodes < MAX_XML_NODES) {
        const lt = source.indexOf('<', i);
        if (lt === -1) { addText(top(), source.slice(i)); break; }
        if (lt > i) addText(top(), source.slice(i, lt));
        if (source.startsWith('<!--', lt)) {
            const end = source.indexOf('-->', lt + 4);
            i = end === -1 ? n : end + 3;
            continue;
        }
        if (source.startsWith('<![CDATA[', lt)) {
            const end = source.indexOf(']]>', lt + 9);
            top().children.push(source.slice(lt + 9, end === -1 ? n : end));
            i = end === -1 ? n : end + 3;
            continue;
        }
        if (source.startsWith('<?', lt)) {
            const end = source.indexOf('?>', lt + 2);
            i = end === -1 ? n : end + 2;
            continue;
        }
        if (source.startsWith('<!', lt)) {
            // DOCTYPE, possibly with an internal subset in brackets.
            const gt = source.indexOf('>', lt + 2);
            const bracket = source.indexOf('[', lt + 2);
            if (gt !== -1 && bracket !== -1 && bracket < gt) {
                const end = source.indexOf(']>', bracket);
                i = end === -1 ? n : end + 2;
            }
            else {
                i = gt === -1 ? n : gt + 1;
            }
            continue;
        }
        if (source.charCodeAt(lt + 1) === 47) {
            const gt = source.indexOf('>', lt + 2);
            const name = source.slice(lt + 2, gt === -1 ? n : gt).trim().toLowerCase();
            for (let depth = stack.length - 1; depth > 0; depth--) {
                if (stack[depth].name === name) { stack.length = depth; break; }
            }
            i = gt === -1 ? n : gt + 1;
            continue;
        }
        const tag = readTag(source, lt);
        if (!tag) {
            addText(top(), '<');
            i = lt + 1;
            continue;
        }
        /** @type {XmlNode} */
        const node = { name: tag.name, attrs: tag.attrs, children: [] };
        top().children.push(node);
        nodes++;
        if (!tag.selfClosing && stack.length < MAX_XML_DEPTH) stack.push(node);
        i = tag.end;
    }
    return root;
}

function addText(parent, raw) {
    if (raw === '') return;
    parent.children.push(decodeEntities(raw));
}

const isElement = (child) => typeof child !== 'string';

/** @returns {XmlNode | undefined} */
function child(node, name) {
    return node.children.find((c) => isElement(c) && c.name === name);
}

/** @returns {XmlNode[]} */
function childrenNamed(node, name) {
    return node.children.filter((c) => isElement(c) && c.name === name);
}

/**
 * All the text inside an element, markup of nested elements dropped.
 * `separator` is written around each nested element, so `<p>One.</p><p>Two.</p>` does not read "One.Two.".
 */
export function textOf(node, separator = '') {
    if (!node) return '';
    let out = '';
    const pending = [...node.children].reverse();
    while (pending.length) {
        const current = pending.pop();
        if (typeof current === 'string') { out += current; continue; }
        if (separator) {
            out += separator;
            pending.push(separator);
        }
        for (let k = current.children.length - 1; k >= 0; k--) pending.push(current.children[k]);
    }
    return out;
}

/** Text of the first of the named children that has any. */
function pick(node, ...names) {
    for (const name of names) {
        for (const candidate of childrenNamed(node, name)) {
            const text = textOf(candidate).trim();
            if (text) return text;
        }
    }
    return '';
}

// ── Feeds ────────────────────────────────────────────────────────────────────

/**
 * @typedef {{ title: string, url: string, date: string | null, time: number | null, summary: string }} FeedItem
 * @typedef {{ type: 'rss' | 'atom' | 'json', title: string, link: string, updated: string | null, items: FeedItem[] }} Feed
 */

/** A guess at what a response body is, from its first bytes. */
export function sniffKind(text) {
    let head = text.slice(0, 8192).replace(/^\ufeff/, '').trimStart();
    if (head.startsWith('{')) return 'json';
    // Skip the XML declaration, processing instructions, comments and the doctype.
    for (let guard = 0; guard < 16; guard++) {
        let end = -1;
        if (head.startsWith('<?')) end = head.indexOf('?>') === -1 ? -1 : head.indexOf('?>') + 2;
        else if (head.startsWith('<!--')) end = head.indexOf('-->') === -1 ? -1 : head.indexOf('-->') + 3;
        else if (/^<!doctype\s+html/i.test(head)) return 'html';
        else if (/^<!doctype/i.test(head)) end = head.indexOf('>') === -1 ? -1 : head.indexOf('>') + 1;
        else break;
        if (end === -1) return 'unknown';
        head = head.slice(end).trimStart();
    }
    const root = /^<([A-Za-z_][\w:.-]*)/.exec(head)?.[1].toLowerCase() ?? '';
    const local = root.includes(':') ? root.slice(root.lastIndexOf(':') + 1) : root;
    if (local === 'rss' || local === 'rdf') return 'rss';
    if (local === 'feed') return 'atom';
    if (local === 'html' || local === 'head' || local === 'body') return 'html';
    return root ? 'xml' : 'unknown';
}

function absoluteUrl(href, base) {
    const text = String(href ?? '').trim();
    if (!text) return '';
    try {
        const url = new URL(text, base);
        return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : '';
    }
    catch {
        return '';
    }
}

function makeItem(title, link, rawDate, summaryHtml, base) {
    const summary = truncate(htmlToText(summaryHtml));
    const date = normalizeDate(rawDate);
    return {
        title: cleanInline(title) || truncate(summary, 100),
        url: absoluteUrl(link, base),
        date: date?.text ?? null,
        time: date?.time ?? null,
        summary,
    };
}

function finishFeed(type, title, link, feedDate, items, base) {
    const kept = items.filter((item) => item.title || item.url);
    let newest = null;
    for (const item of kept) {
        if (item.time !== null && (newest === null || item.time > newest.time)) newest = item;
    }
    return {
        type,
        title: cleanInline(title),
        link: absoluteUrl(link, base),
        updated: newest?.date ?? normalizeDate(feedDate)?.text ?? null,
        items: kept,
    };
}

function atomLink(node, prefix) {
    const links = childrenNamed(node, `${prefix}link`).filter((link) => link.attrs.href);
    const rel = (link) => (link.attrs.rel ?? 'alternate').toLowerCase();
    const page = links.find((link) => rel(link) === 'alternate' && (!link.attrs.type || /html/i.test(link.attrs.type)))
        ?? links.find((link) => rel(link) === 'alternate')
        ?? links.find((link) => rel(link) !== 'self' && rel(link) !== 'enclosure' && rel(link) !== 'replies');
    return page?.attrs.href ?? '';
}

function fromRss(root, base) {
    const channel = child(root, 'channel') ?? root;
    // RSS 2.0 nests items in the channel; RSS 1.0 (RDF) lists them beside it.
    let entries = childrenNamed(channel, 'item');
    if (entries.length === 0) entries = childrenNamed(root, 'item');
    const channelLink = absoluteUrl(pick(channel, 'link'), base);
    const itemBase = channelLink || base;
    const items = entries.map((entry) => {
        let link = pick(entry, 'link', 'feedburner:origlink');
        if (!link) link = atomLink(entry, 'atom:') || atomLink(entry, '');
        if (!link) {
            const guid = child(entry, 'guid');
            const text = textOf(guid).trim();
            if (guid && guid.attrs.ispermalink !== 'false' && /^https?:\/\//i.test(text)) link = text;
        }
        return makeItem(
            pick(entry, 'title'),
            link,
            pick(entry, 'pubdate', 'dc:date', 'date', 'published', 'updated', 'atom:published', 'atom:updated'),
            pick(entry, 'description', 'summary', 'content:encoded', 'content'),
            itemBase,
        );
    });
    return finishFeed('rss', pick(channel, 'title'), channelLink, pick(channel, 'lastbuilddate', 'pubdate', 'dc:date'), items, base);
}

function fromAtom(root, base) {
    const prefix = root.name.slice(0, root.name.length - 'feed'.length);
    const feedBase = absoluteUrl(root.attrs['xml:base'], base) || base;
    const items = childrenNamed(root, `${prefix}entry`).map((entry) => makeItem(
        textOf(child(entry, `${prefix}title`)),
        atomLink(entry, prefix),
        pick(entry, `${prefix}published`, `${prefix}updated`, `${prefix}issued`, `${prefix}modified`, 'dc:date'),
        textOf(child(entry, `${prefix}summary`), ' ') || textOf(child(entry, `${prefix}content`), ' '),
        absoluteUrl(entry.attrs['xml:base'], feedBase) || feedBase,
    ));
    return finishFeed('atom', textOf(child(root, `${prefix}title`)), atomLink(root, prefix), pick(root, `${prefix}updated`, `${prefix}modified`), items, feedBase);
}

function fromJsonFeed(text, base) {
    let data;
    try {
        data = JSON.parse(text);
    }
    catch {
        return null;
    }
    if (!data || typeof data !== 'object' || !Array.isArray(data.items)) return null;
    if (typeof data.version !== 'string' || !/jsonfeed/i.test(data.version)) return null;
    const str = (value) => (typeof value === 'string' ? value : '');
    const items = data.items.filter((item) => item && typeof item === 'object').map((item) => makeItem(
        str(item.title),
        str(item.url) || str(item.external_url),
        str(item.date_published) || str(item.date_modified),
        str(item.summary) || str(item.content_text) || str(item.content_html),
        str(data.home_page_url) || base,
    ));
    return finishFeed('json', str(data.title), str(data.home_page_url), '', items, base);
}

/**
 * Parse a response body as a feed.
 * @param {string} text
 * @param {string} baseUrl the address the body came from, for relative links
 * @returns {Feed | null} null when the body is not an RSS, Atom or JSON feed
 */
export function parseFeed(text, baseUrl) {
    const kind = sniffKind(text);
    if (kind === 'json') return fromJsonFeed(text, baseUrl);
    if (kind === 'html' || kind === 'unknown') return null;
    const doc = parseXml(text);
    const root = doc.children.find(isElement);
    if (!root) return null;
    const local = root.name.includes(':') ? root.name.slice(root.name.lastIndexOf(':') + 1) : root.name;
    if (local === 'rss' || local === 'rdf') return fromRss(root, baseUrl);
    if (local === 'feed') return fromAtom(root, baseUrl);
    return null;
}

// ── Discovery ────────────────────────────────────────────────────────────────

const FEED_LINK_TYPES = new Set(['application/rss+xml', 'application/atom+xml', 'application/feed+json', 'application/rdf+xml',
    'text/xml', 'application/xml']);

/** A path that names a feed file: `/rss/the-thao.rss`, `/feed.xml`, `/blog/atom`. */
function looksLikeFeedFile(url) {
    let path;
    try { path = new URL(url).pathname.toLowerCase(); } catch { return false; }
    if (/\.(rss|atom|rdf)$/.test(path)) return true;
    if (/\.xml$/.test(path)) return /(rss|feed|atom)/.test(path) && !/sitemap/.test(path);
    return /(^|\/)(feed|feeds|rss|atom)\/?$/.test(path) || /\/(feed|rss|atom)\/[^/]+\/?$/.test(path) || /\/feeds\/posts\/default$/.test(path);
}

const GENERAL_FEED = /(^|[/._-])(tin-moi-nhat|moi-nhat|tin-moi|trang-chu|home|index|latest|newest|all|main|frontpage|top-?stories)([/._-]|$)/;
const COMMENT_FEED = /comment|bình luận|binh-luan/;

/**
 * Order feed candidates the way a person would pick them: a site-wide feed
 * ("latest", "home", "tin mới nhất") first, sections next, comment feeds last.
 * Keeps the page's own order within each group.
 * @template {string | { url: string, title?: string }} T
 * @param {T[]} entries
 * @returns {T[]}
 */
export function rankFeeds(entries) {
    const score = (entry) => {
        const url = typeof entry === 'string' ? entry : entry.url;
        const title = typeof entry === 'string' ? '' : entry.title ?? '';
        let path = '';
        try { path = new URL(url).pathname.toLowerCase(); } catch { path = String(url).toLowerCase(); }
        const text = `${path} ${title.toLowerCase()}`;
        if (COMMENT_FEED.test(text)) return 2;
        if (GENERAL_FEED.test(path) || /tin mới nhất|trang chủ|latest|all posts/.test(title.toLowerCase())) return 0;
        // A feed at the top of the site (`/feed`, `/rss.xml`) is the site-wide one.
        if (/^\/(feed|rss|atom|feeds)(\.xml|\.rss)?\/?$/.test(path) || /^\/(rss|feed|atom|index)\.(xml|rss|atom)$/.test(path)) return 0;
        return 1;
    };
    return entries.map((entry, i) => ({ entry, i, s: score(entry) })).sort((a, b) => a.s - b.s || a.i - b.i).map((x) => x.entry);
}

/** A link that most likely leads to a page listing the site's feeds: `/rss.htm`, `/rss`, an anchor that says "RSS". */
function looksLikeFeedPage(url, text) {
    let path;
    try { path = new URL(url).pathname.toLowerCase(); } catch { return false; }
    if (/(^|\/)(rss|feeds?)(\.html?|\.aspx|\.php)?\/?$/.test(path)) return true;
    return /^(rss|atom|feeds?|rss feeds?)$/i.test(text.trim());
}

/**
 * Pull what feed discovery needs out of an HTML page, in document order.
 * @param {string} html
 * @param {string} pageUrl
 * @returns {{ title: string, declared: Array<{ url: string, title: string }>, files: string[], pages: string[] }}
 *   `declared`: `<link rel="alternate">` feeds; `files`: anchors that point at feed files;
 *   `pages`: anchors that point at a page listing feeds
 */
export function scanHtml(html, pageUrl) {
    const n = html.length;
    let lower = '';
    let base = pageUrl;
    let title = '';
    let siteName = '';
    const declared = [];
    const files = [];
    const pages = [];
    const seen = new Set();
    let i = 0;
    while (i < n) {
        const lt = html.indexOf('<', i);
        if (lt === -1) break;
        if (html.startsWith('<!--', lt)) {
            const end = html.indexOf('-->', lt + 4);
            if (end === -1) break;
            i = end + 3;
            continue;
        }
        const tag = readTag(html, lt);
        if (!tag) { i = lt + 1; continue; }
        i = tag.end;
        const { name, attrs } = tag;
        if (name === 'script' || name === 'style') {
            lower ||= html.toLowerCase();
            const close = lower.indexOf(`</${name}`, i);
            if (close === -1) break;
            i = close + name.length + 2;
        }
        else if (name === 'base' && attrs.href && base === pageUrl) {
            base = absoluteUrl(attrs.href, pageUrl) || pageUrl;
        }
        else if (name === 'title' && !title) {
            lower ||= html.toLowerCase();
            const close = lower.indexOf('</title', i);
            if (close !== -1) title = truncate(squash(decodeEntities(html.slice(i, Math.min(close, i + 600)))), 120);
        }
        else if (name === 'meta' && !siteName && (attrs.property ?? attrs.name ?? '').toLowerCase() === 'og:site_name') {
            siteName = truncate(squash(attrs.content ?? ''), 120);
        }
        else if (name === 'link' && attrs.href) {
            const rel = (attrs.rel ?? '').toLowerCase().split(/\s+/);
            const type = (attrs.type ?? '').toLowerCase().split(';')[0].trim();
            if (rel.includes('alternate') && FEED_LINK_TYPES.has(type)) {
                const url = absoluteUrl(attrs.href, base);
                if (url && !seen.has(url)) {
                    seen.add(url);
                    declared.push({ url, title: squash(attrs.title ?? '') });
                }
            }
        }
        else if (name === 'a' && attrs.href && files.length + pages.length < 60) {
            const url = absoluteUrl(attrs.href, base);
            if (!url || seen.has(url)) continue;
            if (looksLikeFeedFile(url)) {
                seen.add(url);
                files.push(url);
                continue;
            }
            // Only short anchors can be an "RSS" label; read a little of what follows the tag.
            const textEnd = html.indexOf('<', i);
            const text = textEnd !== -1 && textEnd - i <= 40 ? html.slice(i, textEnd) : '';
            if (looksLikeFeedPage(url, text)) {
                seen.add(url);
                pages.push(url);
            }
        }
    }
    return { title: siteName || title, declared: rankFeeds(declared), files: rankFeeds(files), pages };
}

/** Whether a fetched body is an HTML page, going by its first bytes or by what the server called it. */
export function isWebPage(body) {
    return sniffKind(body.text) === 'html' || /\b(?:text\/html|application\/xhtml\+xml)\b/.test(body.contentType);
}

/** Addresses where sites commonly publish a feed, most common first. */
export const COMMON_FEED_PATHS = ['/feed', '/rss', '/rss.xml', '/feed.xml', '/atom.xml', '/index.xml',
    '/rss/home.rss', '/rss/tin-moi-nhat.rss', '/home.rss', '/feeds/posts/default'];

export const DISCOVERY_MAX_REQUESTS = 14;
const DISCOVERY_BUDGET_MS = 18_000;
const DISCOVERY_PARALLEL = 3;
const DISCOVERY_FETCH_TIMEOUT_MS = 7_000;

/**
 * Find the feeds of a website.
 *
 * Looks, in order, at the address itself, at the feeds the page declares, at
 * links that point to feed files or to a page listing them, and finally at the
 * addresses where sites commonly publish a feed. Stops as soon as it has
 * `limit` feeds, after {@link DISCOVERY_MAX_REQUESTS} requests, or when its time budget is spent.
 *
 * @param {URL} address
 * @param {{ limit: number, label: string, now?: () => number }} options
 * @returns {Promise<{ feeds: Array<{ url: string, feed: Feed }>, requests: number, siteTitle: string }>}
 */
export async function discoverFeeds(address, options) {
    const { limit, label, now = Date.now } = options;
    const deadline = now() + DISCOVERY_BUDGET_MS;
    /** @type {Array<{ url: string, feed: Feed }>} */
    const feeds = [];
    const tried = new Set();
    const signatures = new Set();
    let requests = 0;

    const canonical = (url) => url.replace(/\/+$/, '');
    const accept = (url, feed) => {
        const first = feed.items[0];
        const signature = `${feed.title}\n${feed.items.length}\n${first?.url ?? ''}\n${first?.title ?? ''}`;
        if (signatures.has(signature) || feeds.length >= limit) return;
        signatures.add(signature);
        feeds.push({ url, feed });
    };

    /**
     * Fetch candidates a few at a time, in order.
     * @param {string[]} candidates
     * @param {{ followPages: boolean, stopAtFirst: boolean }} mode
     *   `followPages`: a candidate that turns out to be a web page is scanned for links to feed files;
     *   `stopAtFirst`: stop after the first batch that finds anything (for guessed addresses)
     * @returns {Promise<string[]>} feed files linked from pages among the candidates
     */
    const probe = async (candidates, mode) => {
        const linked = [];
        const queue = [...candidates];
        while (queue.length && feeds.length < limit && requests < DISCOVERY_MAX_REQUESTS) {
            const remaining = deadline - now();
            if (remaining < 500) break;
            // An address counts as tried only once it is actually requested: a batch that
            // stops early must not hide the addresses behind it from a later pass.
            const batch = [];
            const size = Math.min(DISCOVERY_PARALLEL, DISCOVERY_MAX_REQUESTS - requests);
            while (queue.length && batch.length < size) {
                const url = queue.shift();
                const key = canonical(url);
                if (tried.has(key)) continue;
                tried.add(key);
                batch.push(url);
            }
            if (batch.length === 0) break;
            requests += batch.length;
            const found = feeds.length + linked.length;
            const results = await Promise.all(batch.map((url) => fetchBody(url, {
                accept: FEED_ACCEPT,
                maxBytes: MAX_FEED_BYTES,
                label,
                timeoutMs: Math.min(DISCOVERY_FETCH_TIMEOUT_MS, remaining),
            }).then((body) => ({ url, body }), () => ({ url, body: null }))));
            for (const { url, body } of results) {
                if (!body) continue; // a candidate that does not answer is simply not a feed
                const feed = parseFeed(body.text, body.finalUrl);
                if (feed) {
                    if (feed.items.length) accept(body.finalUrl || url, feed);
                }
                else if (mode.followPages && isWebPage(body)) {
                    linked.push(...scanHtml(body.text.slice(0, MAX_PAGE_BYTES), body.finalUrl).files.slice(0, 6));
                }
            }
            if (mode.stopAtFirst && feeds.length + linked.length > found) break;
        }
        return linked;
    };

    // 1. The address itself: a feed, or a page that says where its feeds are.
    requests++;
    tried.add(canonical(address.href));
    let page = null;
    let siteTitle = '';
    try {
        page = await fetchBody(address, { accept: PAGE_ACCEPT, maxBytes: MAX_FEED_BYTES, label, timeoutMs: FETCH_TIMEOUT_MS });
    }
    catch (err) {
        // A page that answers with an error can still have a feed at a common address;
        // a host that cannot be reached at all cannot.
        if (!err?.httpStatus) throw err;
    }
    if (page) {
        const feed = parseFeed(page.text, page.finalUrl);
        if (feed) {
            // The person pointed straight at a feed: report it even when it is empty.
            feeds.push({ url: page.finalUrl, feed });
            return { feeds, requests, siteTitle: feed.title };
        }
        if (isWebPage(page)) {
            const scan = scanHtml(page.text.slice(0, MAX_PAGE_BYTES), page.finalUrl);
            siteTitle = scan.title;
            // 2. Feeds the page declares, then links to feed files, then pages that list feeds.
            const candidates = [...scan.declared.slice(0, 6).map((entry) => entry.url), ...scan.files.slice(0, 6), ...scan.pages.slice(0, 2)];
            const linked = await probe(candidates, { followPages: true, stopAtFirst: false });
            await probe(linked.slice(0, 6), { followPages: false, stopAtFirst: false });
        }
    }

    // 3. Nothing declared: try the usual addresses, next to the page first and then at the site's root.
    if (feeds.length === 0) {
        const origin = new URL(page?.finalUrl ?? address.href);
        const guesses = [];
        const dir = origin.pathname.replace(/[^/]*$/, '');
        if (dir !== '/') {
            for (const name of ['feed', 'rss.xml', 'index.xml', 'atom.xml']) guesses.push(new URL(dir + name, origin).href);
        }
        for (const path of COMMON_FEED_PATHS) guesses.push(new URL(path, origin).href);
        const linked = await probe(guesses, { followPages: true, stopAtFirst: true });
        await probe(linked.slice(0, 6), { followPages: false, stopAtFirst: false });
    }
    return { feeds, requests, siteTitle };
}
