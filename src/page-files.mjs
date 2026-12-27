import { isUtf8 } from 'node:buffer';
import { posix } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { sniffMedia } from './media-files.mjs';
import { previewType } from './media-streams.mjs';

/** What an HTML page needs beside itself and how its files are served, for links to a copy of it (page-links.mjs). */

/** A page without an origin may not touch storage, cookies or service workers, and one try ends its script: it gets stand-ins that last as long as the page. */
const STAND_INS = `<script>(()=>{const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k),api={__proto__:Storage.prototype,getItem(k){return own(this,k)?this[k]:null},setItem(k,v){this[k]=v},removeItem(k){delete this[k]},clear(){for(const k of Object.keys(this))delete this[k]},key(i){return Object.keys(this)[i]??null},get length(){return Object.keys(this).length}};`
  + `const put=(o,k,value)=>Object.defineProperty(o,k,{value,configurable:true}),store=()=>new Proxy(Object.create(api),{set:(o,k,v)=>Reflect.defineProperty(o,k,{value:String(v),configurable:true,enumerable:true,writable:true})});`
  + `for(const name of['localStorage','sessionStorage'])try{window[name].length}catch{put(window,name,store())}`
  + `try{document.cookie}catch{const jar=new Map;Object.defineProperty(document,'cookie',{configurable:true,get:()=>[...jar].map(([k,v])=>k+'='+v).join('; '),set:v=>{const[,k,w]=/^\\s*([^=;]*)=?([^;]*)/.exec(v),age=/;\\s*max-age=(-?\\d+)/i.exec(v),end=/;\\s*expires=([^;]+)/i.exec(v);if(age?age[1]<=0:end&&Date.parse(end[1])<Date.now())jar.delete(k.trim());else jar.set(k.trim(),w.trim())}})}`
  + `try{navigator.serviceWorker}catch{put(navigator,'serviceWorker',{controller:null,ready:new Promise(()=>{}),addEventListener(){},getRegistration:async()=>undefined,getRegistrations:async()=>[],register:()=>Promise.reject(new Error('No service workers here'))})}`
  + `document.currentScript.remove()})()</script>`;
/** The page with the stand-ins at the start of its head: before the doctype they would change how the page is laid out. */
export function withStandIns(text) {
  const at = /^(?:\s+|<!--[\s\S]*?-->|<\?[^>]*>|<!doctype[^>]*>|<html(?:\s[^>]*)?>|<head(?:\s[^>]*)?>)*/i.exec(text)[0].length;
  return text.slice(0, at) + STAND_INS + text.slice(at);
}

// Browsers save a script as "x.js.download".
const plainName = name => name.replace(/\.download$/i, '');
/** 'html', 'css' or 'js' for a file that names others, by its name or else by the tag that loads it. */
export function kindOf(name, as = null) {
  const end = /\.(html?|css|m?js)$/i.exec(plainName(name))?.[1].toLowerCase(); return !end ? as : end.startsWith('htm') ? 'html' : end === 'mjs' ? 'js' : end;
}
/** What the file is served as. Text of a type no browser knows (a log, Markdown) is shown rather than downloaded. */
export function typeOf(name, kind, bytes) {
  const type = previewType(kind ? `x.${kind}` : plainName(name), sniffMedia(bytes.subarray(0, 64), name).mime), text = isUtf8(bytes);
  return type === 'application/octet-stream' ? text && !bytes.includes(0) ? 'text/plain; charset=utf-8' : type : text ? type : type.split(';')[0];
}

/** Text of a page, style sheet or script and its encoding: what it declares, else that of the page; an undeclared page that is not UTF-8 is taken as Chinese. */
export function decode(bytes, kind = 'html', page = null) {
  const wide = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : null;
  const head = bytes.subarray(0, 2048).toString('latin1'), declared = kind === 'html' ? /<meta[^>]{0,300}charset\s*=\s*["']?([\w-]{2,20})/i.exec(head)?.[1] : kind === 'css' ? /^@charset "([\w-]{2,20})"/i.exec(head)?.[1] : null;
  const read = encoding => ({ text: new TextDecoder(encoding).decode(bytes), encoding });
  if (wide || isUtf8(bytes)) return read(wide || 'utf-8');
  if (declared || page) try { return read((declared || page).toLowerCase()); } catch {}
  // A few broken characters do not make a UTF-8 page Chinese.
  const loose = read('utf-8'), broken = loose.text.split('\ufffd').length - 1; return broken * 3 < loose.text.replace(/[\x00-\x7f]+/g, '').length ? loose : read('gb18030');
}

const PICTURES = 'svg|png|jpe?g|gif|webp|avif|ico|mp4|webm|mp3|wav', KINDS = `html?|css|m?js|json|csv|tsv|txt|xml|woff2?|ttf|otf|wasm|${PICTURES}`;
const NAME = kinds => `(["'\`])([^"'\`\\n<>]{1,300}\\.(?:${kinds})(?:[?#][^"'\`\\n<>]{0,200})?)\\1`;
const PICTURE = new RegExp(NAME(PICTURES), 'gi');
// Where a script loads a file: a call that takes an address, or an import at the start of a statement.
const CALLS = [new RegExp(`(?:\\b(?:fetch|import|importScripts|Worker|URL|getJSON|ajax|axios|load|get|d3\\.\\w{2,12}|Papa\\.parse)\\s*\\(\\s*|\\burl\\s*:\\s*|\\bopen\\s*\\(\\s*["'\`]\\w{3,7}["'\`]\\s*,\\s*)${NAME(KINDS)}`, 'gi'),
  new RegExp(`(?:^|[;}])\\s*(?:import|export)\\b[^"'\`;()]{0,1000}${NAME('m?js')}`, 'gim')];
const ELSEWHERE = /^(?:https?|data|blob|mailto|tel|javascript|about|sms|weixin):|^\/\/|^[#?]/i, PUT_TOGETHER = /\$\{|\{\{|<%|["'`]\s*\+|\+\s*["'`]/;
const entities = value => value.replace(/&(?:amp|quot|apos|#(\d{1,7})|#x([0-9a-f]{1,6}));/gi, (all, dec, hex) => {
  const code = dec ? Number(dec) : hex ? parseInt(hex, 16) : 0; return code ? code <= 0x10ffff ? String.fromCodePoint(code) : all : { '&amp;': '&', '&quot;': '"', '&apos;': "'" }[all.toLowerCase()] ?? all;
});
/** Only tags, styles and scripts can load local files. Ordinary text and comments are not requests to publish them. */
function pageSources(html) {
  // A quoted value may hold a ">": alt="A -> B"
  const tags = /<!--|<([a-z][\w:-]*)\b(?:(?:[^<>"']|"[^"]*"|'[^']*')*>|[^<>]*>)/gi, parts = [], scripts = [];
  const closes = new Map(['script', 'style', 'title', 'textarea'].map(name => [name, new RegExp('</' + name + '\\s*>', 'gi')]));
  // A standalone CSS fragment can precede the first tag in a saved snippet.
  if (/^\s*(?:url\(|@import\b)/i.test(html)) parts.push(html.split('<', 1)[0]);
  for (let tag; (tag = tags.exec(html));) {
    if (!tag[1]) {
      const end = html.indexOf('-->', tags.lastIndex);
      if (end < 0) break;
      tags.lastIndex = end + 3; continue;
    }
    parts.push(tag[0]);
    const name = tag[1].toLowerCase(), close = closes.get(name);
    if (!close) continue;
    close.lastIndex = tags.lastIndex;
    const end = close.exec(html), body = html.slice(tags.lastIndex, end?.index ?? html.length);
    if (name === 'script') scripts.push(body);
    if (name === 'script' || name === 'style') parts.push(body);
    tags.lastIndex = end ? close.lastIndex : html.length;
  }
  return { text: parts.join('\n'), script: scripts.join('\n') };
}
/** Texts packed into the page itself: a Playwright report keeps the names of its screenshots in a zip inside its HTML. */
function packed(html) {
  const texts = [];
  for (const [, data] of html.matchAll(/data:application\/zip;base64,([A-Za-z0-9+/=]+)/g)) try {
    const zip = Buffer.from(data, 'base64'), end = zip.lastIndexOf('PK\x05\x06', undefined, 'latin1'); let at = zip.readUInt32LE(end + 16), room = 40 * 1024 * 1024;
    for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
      const size = zip.readUInt32LE(at + 20), local = zip.readUInt32LE(at + 42), start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28), body = zip.subarray(start, start + size);
      const bytes = zip.readUInt16LE(at + 10) === 8 ? inflateRawSync(body, { maxOutputLength: room }) : body; room -= bytes.length; texts.push(bytes.toString('utf8'));
      at += 46 + zip.readUInt16LE(at + 28) + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    }
  } catch {}
  return texts;
}

export const LOADS = 0, LINKS = 1, SHOWS = 2;
/**
 * Files that a page, style sheet or script names by a relative path. LOADS: a tag, a style or a call loads it; LINKS: a link
 * leads there; SHOWS: a picture, sound or video that a string names, which a script may put on the page. Other names in the
 * text are only words: a report that mentions "config/settings.json" must not publish it. `as` is the kind its tag expects.
 */
export function references(source, kind = 'html') {
  // Strings in scripts and data write a quote, a slash or a Chinese name with a backslash.
  const decoded = source.includes('\\') ? source.replace(/\\u([0-9a-f]{4})/gi, (_, code) => String.fromCharCode(parseInt(code, 16))).replace(/\\(["'`/])/g, '$1') : source;
  const { text, script } = kind === 'html' ? pageSources(decoded) : { text: decoded, script: decoded };
  const found = new Map(), add = (value, rank, as = null, bare = false) => {
    if (!value || value.length > 1000) return; const path = entities(value.trim()), name = path.replace(/[?#].*$/s, ''), known = found.get(path);
    if (!name || name.endsWith('/') || !bare && !/\.[a-z0-9]{1,8}$/i.test(name) || ELSEWHERE.test(path) || PUT_TOGETHER.test(path)) return;
    if (!known || rank < known.rank || as && !known.as) found.set(path, { path, rank: Math.min(rank, known?.rank ?? rank), as: as || known?.as || null });
  };
  for (const [, double, single, plain] of text.replace(/&quot;|&#39;/g, '"').matchAll(/\burl\(\s*(?:"([^"\n]{1,2000})"|'([^'\n]{1,2000})'|([^\s"'()]{1,2000}))\s*\)/gi)) add(double || single || plain, LOADS);
  for (const [, , value] of text.matchAll(/@import\s+(["'])(.*?)\1/gi)) add(value, LOADS, 'css');
  if (kind === 'css') return [...found.values()];
  for (const { 0: whole, 1: attribute, 3: quoted, 4: plain, index } of text.matchAll(/\b(src|href|poster|background)\s*=\s*(?:(["'])(.*?)\2|([^"'\s>`]+))/gis)) {
    const before = text.slice(Math.max(0, index - 500), index), open = before.lastIndexOf('<'), tag = open < 0 || before.includes('>', open) ? '' : /^<([a-z][\w:-]*)/i.exec(before.slice(open))?.[1].toLowerCase() || '';
    const name = attribute.toLowerCase(), style = tag === 'link' && /\bstylesheet\b/i.test(before.slice(open) + whole.slice(0, 1000) + text.slice(index + whole.length, index + whole.length + 300).split('>')[0]);
    // Without quotes and outside a tag it is code: src=item.path
    if (tag || quoted !== undefined && name !== 'background') add(quoted ?? plain, name === 'href' && (!tag || tag === 'a' || tag === 'area') ? LINKS : LOADS, style ? 'css' : tag === 'script' ? 'js' : null, style || name === 'src' && tag !== '');
  }
  for (const [, , value] of text.matchAll(/\bsrcset\s*=\s*(["'])(.*?)\1/gis)) for (const part of value.replace(/\s+/g, ' ').split(/ [\d.]+[wx] ?(?:,|$)|, /)) add(part, LOADS);
  for (const [, , value] of text.matchAll(/\bcontent\s*=\s*(["'])\s*\d+\s*[;,]\s*url\s*=\s*(.*?)\1/gi)) add(value.replace(/^["']|["']$/g, ''), LOADS);
  for (const call of CALLS) for (const [, , value] of script.matchAll(call)) add(value, LOADS);
  for (const part of kind === 'html' ? [script, ...packed(script)] : [script]) for (const [, , value] of part.matchAll(PICTURE)) add(value, SHOWS);
  return [...found.values()];
}
/** The place of a named file below the page's folder, or null: outside it, hidden, or an address only that device understands. */
export function below(from, path) {
  let plain = path.replace(/[?#].*$/s, ''); try { plain = decodeURIComponent(plain); } catch {}
  plain = plain.replace(/\\/g, '/'); if (!plain || /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(plain) || /[%\x00-\x1f\x7f]/.test(plain)) return null;
  const at = posix.normalize(posix.join(posix.dirname(from), plain)); return at.endsWith('/') || at.split('/').some(part => part.startsWith('.')) ? null : at;
}
/** The place a page's relative names start from: its own, or what its <base> says; null when that is on another site. */
export function startOf(name, text) {
  const base = /<base\s[^>]{0,500}?\bhref\s*=\s*["']?([^"'\s>]+)/i.exec(text.slice(0, 65536).replace(/<script[\s\S]*?(?:<\/script|$)|<!--[\s\S]*?(?:-->|$)/gi, ''))?.[1];
  return !base ? name : /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(base) ? null : posix.join(posix.dirname(name), base.replace(/[?#].*$/s, '') + (base.endsWith('/') ? 'x' : ''));
}
