import OpenCC from 'opencc-js';
import { tr } from './i18n.mjs';

const convert = OpenCC.Converter({from:'cn',to:'t'});
const protectedText = /(`+)[^\n]*?\1|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\u201c[^\u201d]*\u201d|\u2018[^\u2019]*\u2019|\u300c[^\u300d]*\u300d|\u300e[^\u300f]*\u300f|https?:\/\/[^\s<>]+|\]\([^\n)]*\)/g;
const token = /[^\s\u3000\u3001\u3002\uff0c\uff1b\uff01\uff1f<>`]+/g;
const command = /^\s*(?:[$>]\s+|(?:\.{1,2}\/|~\/|\/|[A-Za-z]:\\)|(?:sudo|env|git|cat|rg|grep|find|sed|awk|echo|printf|python\d*|node|npm|npx|pnpm|yarn|bash|sh|zsh|curl|wget|ssh|scp|rsync|docker|kubectl|systemctl|apt(?:-get)?|pip\d*|claude|grok|agy|codex|mkdir|rm|mv|cp|chmod|chown|touch|ls|cd|pwd|test|export|source|make|cmake|gradle|gradlew|mvn|cargo|go|dotnet|composer|uv|java|javac|ruby|perl|powershell|pwsh|pytest|const|let|var|function|class|import)\b|[A-Za-z_][\w]*=|[{}\[\]]|#!)/;
// A bare ASCII executable followed by Chinese arguments is ambiguous; preserve it rather than rename a build target.
const ambiguousCommand = /^\s*[A-Za-z_][\w.-]*\s+(?=[^\n]*\p{Script=Han})/u;

/** Model-facing maintained text follows the language pack Home runs in (Chinese is sent as Traditional); interpolation keeps user values intact. */
export function executionText(key,params) {
  return tr(key,params);
}

/**
 * Platform text in the script it is sent in: the template is converted first and the values (paths, file and role
 * names, commands) are inserted afterwards, exactly as they are, so neither side changes the other.
 */
export function sentText(key,params={}) {
  return traditionalInput(tr(key)).replace(/\{(\w+)\}/g,(match,name)=>Object.hasOwn(params,name)?String(params[name]??''):match);
}

/**
 * Records a CLI reads through wb tools (chat tasks, chat history) as it reads its turn input: the prose fields people wrote
 * in Simplified come back in Traditional. Ids, paths, versions and every other field stay exactly as stored.
 */
const PROSE_FIELDS=new Set(['title','description','resultSummary','reason','summary','content','text','question','answer','note','hint']);
export function traditionalRecord(value,depth=0){
  if(depth>8||!value||typeof value!=='object')return value;
  if(Array.isArray(value))return value.map(item=>traditionalRecord(item,depth+1));
  return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,typeof item==='string'&&PROSE_FIELDS.has(key)?traditionalInput(item):traditionalRecord(item,depth+1)]));
}

/** A question's answers as the CLI gets them: typed text in Traditional like any other input (picked labels are the CLI's own). */
export function traditionalAnswers(answers){
  if(!answers||typeof answers!=='object')return answers;
  return Object.fromEntries(Object.entries(answers).map(([key,value])=>[key,Array.isArray(value)?value.map(v=>typeof v==='string'?traditionalInput(v):v):typeof value==='string'?traditionalInput(value):value]));
}

/** Convert a send-only prose copy, not executable text or strings that must match files and tools exactly. */
export function traditionalInput(text) {
  if(typeof text!=='string'||!text)return text;
  let fence=null;
  const prose=value=>value.replace(token,value=>/[._/@=\\]/.test(value)?value:convert(value));
  return text.match(/[^\n]*\n|[^\n]+$/g).map(line=>{
    const marker=line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if(marker) {
      const value=marker[1];
      if(!fence)fence=value;
      else if(value[0]===fence[0]&&value.length>=fence.length)fence=null;
      return line;
    }
    if(fence||/^(?: {4}|\t)/.test(line)||command.test(line)||ambiguousCommand.test(line))return line;
    let offset=0,result='';
    for(const match of line.matchAll(protectedText)) {
      result+=prose(line.slice(offset,match.index))+match[0];
      offset=match.index+match[0].length;
    }
    return result+prose(line.slice(offset));
  }).join('');
}
