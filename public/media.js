import {copyText,showCopySuccess} from './role-icons.js';
import {t} from './i18n.js';
import {timeText} from './time-text.js';
import {setActionIcon} from './role-icons.js';
import {canOpenSide,openSide} from './side-preview.js';
import {resolveToolFile} from './native-transcript.js';
import {wildcardPath} from './markdown.js';
import {drawPage,drawnPage,PAGE_BYTES} from './page-thumbnail.js';

/**
 * One media card and one in-page viewer for group chat and native sessions. A file stays on the device that produced
 * it: the card only asks Home for metadata, and the viewer streams the byte ranges the browser needs through a short
 * signed ticket, so a file of any size can be watched while it is still arriving. Downloads stream to disk on demand.
 */
const EXT='mp4|m4v|mov|webm|mkv|ogv|mp3|m4a|aac|wav|ogg|oga|opus|flac|png|jpe?g|gif|webp|pdf|html?|svg|zip|tar|tgz|gz|7z';
const STOP='\\s`<>"\'，。；：！？、()\\[\\]';
const PATTERN=new RegExp(`(?:\\/|\\.\\.?\\/)?(?:[^${STOP}\\/]+\\/)*[^${STOP}\\/]+\\.(?:${EXT})(?=$|[\\s，。；：！？、()\\[\\]])`,'gi');
const EXACT=new RegExp(`^[^${STOP}]+\\.(?:${EXT})$`,'i');
const ICON={video:'▶',audio:'♪',image:'▣',pdf:'PDF',web:'WEB',file:'⬇'};
/** File types by extension, for the colour of a file glyph's label. */
const FILE_TYPES=[['text',/^(md|markdown|txt|log|rtf)$/],['code',/^(js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|php|sh|bash|zsh|sql|json|yaml|yml|toml|xml|html|css|scss|vue)$/],
 ['archive',/^(zip|tar|gz|tgz|bz2|xz|7z|rar)$/],['pdf',/^pdf$/],['sheet',/^(csv|tsv|xls|xlsx|numbers)$/],['doc',/^(doc|docx|pages|odt)$/],['slides',/^(ppt|pptx|key|odp)$/],['image',/^(png|jpe?g|gif|webp|svg|heic|bmp)$/],['media',/^(mp4|mov|webm|mkv|mp3|wav|m4a|flac)$/]];
/**
 * A file as a page with a folded corner and its extension on a coloured label (MD, ZIP, PDF…), so a sent or attached file
 * reads at a glance; the colour follows the kind of file (text, code, archive, PDF, sheet…).
 */
export function fileGlyph(name='',className='native-file-icon'){
  const ext=(String(name).match(/\.([a-z0-9]{1,8})$/i)?.[1]||'').toLowerCase(),type=FILE_TYPES.find(([,re])=>re.test(ext))?.[0]||'other';
  const label=(ext||'FILE').slice(0,4).toUpperCase(),node=el('span',`${className} file-glyph`);node.dataset.type=type;node.setAttribute('aria-hidden','true');
  node.innerHTML=`<svg viewBox="0 0 36 40" xmlns="http://www.w3.org/2000/svg"><path class="file-glyph-page" d="M7 1.5h15.5L32.5 11.5V36a2.5 2.5 0 0 1-2.5 2.5H7A2.5 2.5 0 0 1 4.5 36V4A2.5 2.5 0 0 1 7 1.5z"/><path class="file-glyph-fold" d="M22.5 1.5V9a2.5 2.5 0 0 0 2.5 2.5h7.5"/><rect class="file-glyph-label" x="1" y="21" width="${label.length>3?30:26}" height="12" rx="2.5"/><text x="${label.length>3?16:14}" y="30" text-anchor="middle">${label}</text></svg>`;
  return node;
}
const REASONS={source_offline:'Source device offline',worker_upgrade:'Device needs a Worker upgrade',media_missing:'File not found',media_not_file:'Not a file',invalid_media_path:'Path is outside the allowed folders',file_ambiguous:'Multiple files in this turn have this name.',file_unresolved:'File location not found in this turn.',file_lookup_failed:'Could not load this turn\'s file locations.'};

export function mediaKindFromName(name) {
  const ext=String(name).split('.').at(-1).toLowerCase();
  if(/^(?:mp4|m4v|mov|webm|mkv|ogv)$/.test(ext))return 'video';
  if(/^(?:mp3|m4a|aac|wav|ogg|oga|opus|flac)$/.test(ext))return 'audio';
  if(/^(?:png|jpe?g|gif|webp)$/.test(ext))return 'image';
  // HTML and SVG open as pages in the viewer (Home serves them under /preview/ with their relative files).
  if(/^(?:html?|svg)$/.test(ext))return 'web';
  return ext==='pdf'?'pdf':'file';
}
export function formatBytes(bytes) {
  if(!Number.isFinite(bytes))return '';
  const units=['B','KB','MB','GB','TB'];let value=bytes,unit=0;
  while(value>=1024&&unit<units.length-1){value/=1024;unit++;}
  return `${value>=10||unit===0?Math.round(value):value.toFixed(1)} ${units[unit]}`;
}
const el=(tag,className='',text)=>{const node=document.createElement(tag);if(className)node.className=className;if(text!==undefined)node.textContent=text;return node;};
const baseName=path=>String(path).split(/[\\/]/).at(-1)||path;

const cache=new Map(),queue=[];let active=0;
/**
 * Metadata reads share a small queue so long chats never crowd out state and message requests. A description is reused
 * for a minute (30 s when unavailable), so a file regenerated at the same path shows its new version soon; the link
 * itself names one file version and stays the same all day, so re-describing does not re-download unchanged bytes.
 * `maxAge` lets a caller (the viewer) ask for a fresher description.
 */
const DESCRIBED_MS=60000,UNAVAILABLE_MS=30000;
function describeQueued(context,path,{fresh=false,maxAge=DESCRIBED_MS}={}) {
  const key=`${context.key}\n${path}`,cached=cache.get(key);
  if(!fresh&&cached&&Date.now()-cached.at<Math.min(maxAge,cached.available===false?UNAVAILABLE_MS:DESCRIBED_MS))return cached.promise;
  const entry={at:Date.now(),available:null};
  entry.promise=new Promise((resolve,reject)=>{
    queue.push({run:()=>context.describe(path),resolve,reject});
    const drain=()=>{while(active<2&&queue.length){const next=queue.shift();active++;Promise.resolve().then(next.run).then(next.resolve,next.reject).finally(()=>{active--;drain();});}};drain();
  }).then(info=>{entry.available=Boolean(info?.available);return info;}).catch(error=>{if(cache.get(key)===entry)cache.delete(key);throw error;});
  cache.set(key,entry);return entry.promise;
}

// A path never spans the stop characters, so text is cut into words first and only a word that ends in a media extension is
// matched. Unanchored over a long word without spaces but with many "/" (base64), PATTERN backtracks quadratically: a 7,400
// character evidence part took about 60 ms, and a chat of such parts froze the page for seconds on every redraw.
const WORD=new RegExp(`[^${STOP}]+`,'g'),MEDIA_END=new RegExp(`\\.(?:${EXT})$`,'i'),AFTER_PATH=/[\s，。；：！？、()\[\]]/;
// No real file path is longer (macOS PATH_MAX); longer words are data, not paths.
const MAX_PATH=1024;

/** Paths in prose that name media or large binary files; URLs and parts of longer tokens are skipped. Linear in the text. */
export function mediaPathMatches(text) {
  const value=String(text||''),found=[];
  for(const word of value.matchAll(WORD)){
    const end=word.index+word[0].length;
    if(word[0].length>MAX_PATH||!MEDIA_END.test(word[0])||end<value.length&&!AFTER_PATH.test(value[end])||wildcardPath(word[0]))continue;
    // Within one word PATTERN finds exactly what it finds in the whole text: no part of it can cross a stop character.
    for(const match of word[0].matchAll(PATTERN)){const index=word.index+match.index;if(index>0&&/[\w:/.]/.test(value[index-1]))continue;found.push({index,path:match[0]});}
  }
  return found;
}

/**
 * Addresses of development and test services open in the viewer like a file: loopback and .local names, IP addresses and
 * any address with an explicit port. Other sites (GitHub and the like) mostly refuse to be embedded, so their links keep
 * opening a new tab; so does Home's own origin. Returns the normalised address, or null.
 */
export function previewableUrl(raw,home=globalThis.location?.origin) {
  let url;try{url=new URL(String(raw||''));}catch{return null;}
  if(!/^https?:$/.test(url.protocol)||url.username||url.password||home&&url.origin===home)return null;
  const host=url.hostname;
  return /^(?:localhost|[\w.-]+\.localhost|[\w-]+(?:\.[\w-]+)*\.local|\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-f:.]+\])$/i.test(host)||url.port?url.href:null;
}
// The host may be a bracketed IPv6 address; brackets elsewhere end the address, as do spaces, quotes and CJK punctuation.
const URL_TEXT=/https?:\/\/(?:\[[0-9a-f:.]+\]|[^\s<>"'`，。；：！？、（）()[\]{}\/])[^\s<>"'`，。；：！？、（）()[\]{}]*/gi;
/** Development and test service addresses written in text, without trailing punctuation: [{index,address,href}]. */
export function webAddresses(text,home=globalThis.location?.origin) {
  const found=[];
  for(const match of String(text||'').matchAll(URL_TEXT)){const address=match[0].replace(/[.,;:!?]+$/,''),href=previewableUrl(address,home);if(href)found.push({index:match.index,address,href});}
  return found;
}
function openWebOnClick(link,href){
  if(link.dataset.webPreview!==undefined)return;link.dataset.webPreview='';
  // A plain click opens the viewer; modified and middle clicks keep the browser's own new-tab behaviour.
  link.addEventListener('click',event=>{if(event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;event.preventDefault();event.stopPropagation();openUrlViewer(href);});
}
/** Links, bare addresses and inline-code addresses of development and test services open in the viewer. */
function linkWebPages(root) {
  for(const link of root.querySelectorAll('a[href]')){const href=previewableUrl(link.getAttribute('href'));if(href)openWebOnClick(link,href);}
  const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT),nodes=[];let node;
  while((node=walker.nextNode()))if(node.textContent.includes('://')&&!node.parentElement.closest('a,pre,button,.media-card'))nodes.push(node);
  for(const text of nodes){
    const value=text.textContent,fragment=document.createDocumentFragment();let cursor=0;
    for(const {index,address,href} of webAddresses(value)){
      const link=el('a','',address);link.href=href;link.target='_blank';link.rel='noopener noreferrer';openWebOnClick(link,href);
      fragment.append(document.createTextNode(value.slice(cursor,index)),link);cursor=index+address.length;
    }
    if(!cursor)continue;
    fragment.append(document.createTextNode(value.slice(cursor)));text.replaceWith(fragment);
  }
}

/** Inline code that is exactly one media or page path (a web address such as https://…/index.html is not one), or null. */
export function inlineCodeMediaPath(value) {
  const path=String(value||'').trim();
  if(EXACT.test(path))return !/^[a-z][a-z0-9+.-]*:/i.test(path)&&!wildcardPath(path)?path:null;
  return spacedCodePath(path);
}
/**
 * A path in inline code may hold spaces (a folder named "TMS AI"): the whole span is one path when it starts like a path
 * (/, ~/, ./, ../ or a drive letter), has a separator, ends in a media extension and reads as one argument: no later word
 * starts a new path or an option (`open /tmp/a.png` and `cp a.png -v` stay commands, their own paths matched as usual).
 */
const SPACED_CODE=new RegExp(`^(?:/|~/|\\.{1,2}/|[A-Za-z]:[\\\\/])[^\\n\\r\\t\`<>"]*[\\\\/][^\\n\\r\\t\`<>"/\\\\]+\\.(?:${EXT})$`,'i');
function spacedCodePath(path){
  if(!/ /.test(path)||path.length>MAX_PATH||!SPACED_CODE.test(path)||wildcardPath(path))return null;
  return path.split(/ +/).slice(1).some(word=>/^(?:[-/~]|[A-Za-z]:[\\/]|\.{1,2}\/)/.test(word))?null:path;
}

/**
 * Folders of the file paths written in one message (".workbench/docs/plan/PLAN.md"). A bare file name that the turn's
 * tools never touched is then looked up in them ("PLAN.md section 6 and TMS-REPORT.html in the same folder"); only a
 * single existing match is used. URLs, wildcards and data-like words are not paths.
 */
export function messageFolders(text) {
  const folders=new Set();
  for(const [word] of String(text||'').matchAll(WORD)){
    if(word.length>MAX_PATH||/^[a-z][a-z0-9+.-]*:\/\//i.test(word)||wildcardPath(word))continue;
    const cut=Math.max(word.lastIndexOf('/'),word.lastIndexOf('\\'));
    if(cut>0&&/^[^.\\/][^\\/]*\.[a-z0-9]{1,8}$/i.test(word.slice(cut+1)))folders.add(word.slice(0,cut));
  }
  return [...folders];
}

/** Replace file paths that name media or large binary files with cards; code blocks, links and buttons are left alone. */
export function linkMedia(root,context) {
  if(!root)return root;
  linkWebPages(root);
  if(!context?.describe)return root;
  root.normalize();
  const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT),nodes=[];let node;
  while((node=walker.nextNode()))if(!node.parentElement.closest('a,pre,button,.media-card'))nodes.push(node);
  let described=0;
  const hrefs=[...root.querySelectorAll('a[href]')].map(link=>{const raw=link.getAttribute('href')||'';try{return decodeURIComponent(raw);}catch{return raw;}});
  // Up to four folders: more than that is a listing, not a hint where a bare name lives.
  const folders=[...new Set([...messageFolders(root.textContent),...hrefs.filter(href=>!href.includes(' ')).flatMap(messageFolders),
    ...hrefs.filter(href=>href.includes(' ')&&/[\\/]/.test(href)&&!/^[a-z][a-z0-9+.-]*:/i.test(href)).map(href=>href.replace(/[\\/][^\\/]*$/,'')).filter(Boolean)])];
  const cardContext=folders.length&&folders.length<=4?{...context,folders}:context;
  // Cards in a message show a preview (the picture, or a web page drawn small) once the file is described.
  const card=path=>{const item=mediaCard(path,cardContext,{describe:described++<12,preview:true});return item;};
  for(const text of nodes){
    const value=text.textContent,exact=text.parentElement.tagName==='CODE'&&Boolean(inlineCodeMediaPath(value));
    const matches=exact?[{index:value.indexOf(value.trim()),path:value.trim()}]:mediaPathMatches(value);if(!matches.length)continue;
    const fragment=document.createDocumentFragment();let cursor=0;
    for(const match of matches){fragment.append(document.createTextNode(value.slice(cursor,match.index)),card(match.path));cursor=match.index+match.path.length;}
    if(!cursor)continue;
    fragment.append(document.createTextNode(value.slice(cursor)));
    (exact?text.parentElement:text).replaceWith(fragment);
  }
  for(const link of [...root.querySelectorAll('a[href]')]){
    const raw=link.getAttribute('href');
    // Web links and the platform's own pages (document viewer, media tickets, API) are not device paths.
    if(!raw||/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(raw)||/^\/(?:api|media|document\.html)(?:[/?#]|$)/.test(raw)||raw.includes('?'))continue;
    let href=raw;try{href=decodeURIComponent(raw);}catch{}
    if(/[\u0000-\u001f\u007f]/.test(href)||href.length>MAX_PATH||wildcardPath(href))continue;
    // A link's target may hold spaces (macOS screenshots: "截屏2026-11-03 17.50.12.png"); free text cannot.
    if(MEDIA_END.test(href)){link.replaceWith(card(href));continue;}
    // Any other local path (a folder, a log, a JSON file) opens in the page; documents are left to the document preview.
    if(context.openPath&&!/\.(?:md|markdown|txt)$/i.test(href)){
      link.removeAttribute('href');link.setAttribute('role','link');link.tabIndex=0;link.classList.add('local-path-link');link.title=href;
      const open=event=>{event.preventDefault();void context.openPath(href);};
      link.addEventListener('click',open);link.addEventListener('keydown',event=>{if(event.key==='Enter')open(event);});
    }
  }
  return root;
}

export function mediaCard(path,context,{describe=true,preview=false}={}) {
  const kind=mediaKindFromName(path),card=el('button','media-card');card.type='button';card.dataset.kind=kind;card.title=path;card.setAttribute('translate','no');
  const icon=el('span','media-card-icon',ICON[kind]),text=el('span','media-card-text'),name=el('span','media-card-name',baseName(path)),meta=el('span','media-card-meta',t(kind==='file'?'Click to download or send':'Click to open'));
  text.append(name,meta);card.append(icon,text);
  const bare=!/[\\/]/.test(path),folders=bare?context.folders||[]:[];let found=null;
  const resolvePath=()=>{const ref=found?{path:found,matched:true}:resolveToolFile(path,context.filePaths?.()||[]);card.title=ref.path;return ref;};
  // A bare name the turn never touched: the one folder of this message that holds a file of that name.
  const inFolders=async()=>{
    const hits=(await Promise.all(folders.map(async folder=>{const candidate=`${folder}${folder.includes('/')||!folder.includes('\\')?'/':'\\'}${path}`;
      try{const info=await describeQueued(context,candidate);return info?.available?{candidate,info}:null;}catch{return null;}}))).filter(Boolean);
    if(hits.length!==1)return null;found=hits[0].candidate;card.title=found;return hits[0].info;
  };
  const show=info=>{
    if(!info.available){card.dataset.state=info.reason;meta.textContent=t(REASONS[info.reason]||'Unavailable');return;}
    card.dataset.state=info.copyOf?'copy':'ready';card.dataset.kind=info.kind;icon.textContent=ICON[info.kind]||ICON.file;markImageOpener(card,info.kind==='image');
    meta.textContent=[formatBytes(info.size),info.copyOf?t('Local copy'):''].filter(Boolean).join(' · ');
    // Pictures and web pages show a thumbnail; a video's first frame is not fetched until it is opened (on a slow link every
    // card would otherwise start a ranged read of its video).
    if(preview&&info.url&&(info.kind==='image'||info.kind==='web'&&info.previewUrl&&info.size<=PAGE_BYTES))attachPreview(card,info,()=>describeQueued(context,resolvePath().path,{fresh:true}));
  };
  const describePath=async()=>{const ref=resolvePath();if(ref.reason)return {available:false,reason:ref.reason};const info=await describeQueued(context,ref.path);
    if(!bare||ref.matched||info.reason!=='media_missing')return info;
    return await inFolders()||{...info,reason:'file_unresolved'};};
  const ref=resolvePath();
  if(ref.reason)show({available:false,reason:ref.reason});
  else if(bare&&context.loadFilePaths&&!context.filePaths?.().length){card.dataset.state='pending';meta.textContent=t('Click to locate file');}
  else if(describe){
    // The answer can be lost on a slow link; without another try the card would never show its size or preview.
    const look=(waits=[4000,20000])=>void describePath().then(show).catch(()=>{if(waits.length)setTimeout(()=>{if(card.isConnected&&!card.dataset.state)look(waits.slice(1));},waits[0]);});
    look();
  }
  card.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();void (async()=>{
    try{if(bare)await context.loadFilePaths?.();}catch{show({available:false,reason:'file_lookup_failed'});return;}
    let ref=resolvePath();if(ref.reason){show({available:false,reason:ref.reason});return;}
    if(bare&&!ref.matched&&folders.length){const info=await describePath().catch(()=>null);if(info&&!info.available){show(info);return;}ref=resolvePath();}
    // Open immediately; the shared viewer owns loading and metadata errors, which are not path-lookup failures.
    try{show(await openMediaViewer(ref.path,context,{at:messageTime(card),from:card}));}catch{ /* The viewer shows the original metadata error. */ }
  })();});
  markImageOpener(card,kind==='image');
  return card;
}

/** The description each card's thumbnail was made from. A file's link is renewed every day; its size and time name the version. */
const thumbnails=new WeakMap(),sameVersion=(a,b)=>a.size===b.size&&a.modifiedAt===b.modifiedAt&&a.sourceNodeId===b.sourceNodeId;
/**
 * Thumbnail in place of the card's icon and name: the picture itself, or a small picture of a web page with its file name
 * below (pages look alike). It loads only once the card is near the viewport, through the same ticket URL as the viewer,
 * which then opens the picture from the browser's own copy. A failure falls back to the icon.
 */
function attachPreview(card,info,renew=null) {
  const before=thumbnails.get(card);if(before&&sameVersion(before,info)){thumbnails.set(card,info);return;}
  const web=info.kind==='web',known=web?drawnPage(info.url):undefined;
  card.querySelector('.media-card-preview')?.remove();thumbnails.set(card,info);
  const box=el('span','media-card-preview');box.dataset.kind=info.kind;box.dataset.icon=ICON[info.kind];box.setAttribute('aria-hidden','true');
  // A page with nothing to show stays a plain card; anything else may load the next time the card is opened.
  const drop=(blank=false)=>{if(!box.parentNode)return;box.remove();card.classList.remove('has-preview');if(!blank)thumbnails.delete(card);};
  if(known===null){card.classList.remove('has-preview');return;}
  if(web)box.append(el('span','media-card-caption',info.name));
  card.classList.add('has-preview');card.prepend(box);
  const ready=node=>{if(node.parentNode!==box)box.prepend(node);box.classList.add('is-ready');};
  if(known){ready(known);return;}
  // The file may have changed since it was described (its old link then fails), or the slow link gave up partway (Home kept
  // what arrived): describe it again and read once more, then give up.
  const load=(of=info,last=!renew)=>{
    const failed=()=>{if(last){drop();return;}void renew().then(fresh=>{if(!fresh?.available||!fresh.url){drop();return;}if(box.parentNode)thumbnails.set(card,fresh);load(fresh,true);}).catch(()=>drop());};
    if(web){void drawPage(of.previewUrl,of.url).then(picture=>{if(picture)ready(picture);else drop(true);},failed);return;}
    const image=el('img');image.alt='';image.decoding='async';image.addEventListener('load',()=>ready(image));image.addEventListener('error',()=>{image.remove();failed();});
    image.src=of.url;box.prepend(image);
  };
  if('IntersectionObserver' in window){const watch=new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting)){watch.disconnect();load();}},{rootMargin:'240px'});watch.observe(card);}
  else load();
}

/** The time of the message a card sits in: a Sessions row carries data-at, a group-chat row its <time datetime>. */
function messageTime(node){return node.closest('[data-at]')?.dataset.at||node.closest('.chat-row')?.querySelector('time[datetime]')?.getAttribute('datetime')||null;}
const stamp=value=>timeText(value);
/** Copy puts the picture itself on the clipboard (as PNG); anything else, or a browser without image clipboard, copies the text. */
async function toPng(blob){if(blob.type==='image/png')return blob;const bitmap=await createImageBitmap(blob),canvas=document.createElement('canvas');canvas.width=bitmap.width;canvas.height=bitmap.height;canvas.getContext('2d').drawImage(bitmap,0,0);return new Promise((resolve,reject)=>canvas.toBlob(png=>png?resolve(png):reject(Error('PNG')),'image/png'));}
export function copyAction(button,{url,kind,text}){
  button.hidden=false;
  button.onclick=async()=>{
    try{if(kind==='image'&&url&&window.ClipboardItem&&navigator.clipboard?.write){await navigator.clipboard.write([new ClipboardItem({'image/png':fetch(url).then(r=>r.blob()).then(toPng)})]);showCopySuccess(button);return;}}catch{}
    try{await copyText(button,text);}catch{}
  };
}

let viewer=null,viewerVersion=0,viewerFrom=null;
/**
 * Neighbouring pictures: every element that opens a picture in this viewer carries data-image-open (picture cards in
 * replies, picture attachments). The viewer remembers which one opened it; left and right open the previous and next one
 * in the same conversation, in page order, by triggering that element's own open action.
 */
export function markImageOpener(node,on=true){if(on)node.dataset.imageOpen='';else delete node.dataset.imageOpen;return node;}
const NEIGHBOUR_SCOPE='.native-session-scroll,#chat-feed,.native-ask-body,.side-preview-body';
function neighbours(from){
  const scope=from?.isConnected?from.closest(NEIGHBOUR_SCOPE):null;if(!scope)return {list:[],index:-1};
  const list=[...scope.querySelectorAll('[data-image-open]')].filter(node=>!node.closest('[hidden]')&&node.getClientRects().length);
  return {list,index:list.indexOf(from)};
}
function step(delta){
  const {list,index}=neighbours(viewerFrom),next=index<0?null:list[index+delta];
  if(next){next.scrollIntoView({block:'nearest'});next.click();}
}
/**
 * One viewer for every image and video in the chats (media named in replies and attachments people send). One slim bar on
 * top: only the name on the left (size, "3 / 12" and the message time in its tooltip) and download, open on the right, copy
 * and close on the right; the picture takes the rest. On a phone the viewer is full screen, the bar floats over the picture, and a tap on the picture
 * hides or shows it.
 */
function lightbox({name,size=null,at=null,from=null}){
  const version=++viewerVersion;viewerFrom=from;
  if(!viewer){viewer=el('dialog','media-viewer media-lightbox');viewer.addEventListener('close',()=>{viewerVersion++;viewerFrom=null;viewer.querySelectorAll('video,audio').forEach(media=>{media.pause();media.removeAttribute('src');media.load();});
      // A web page keeps running (timers, polling, sockets) while the closed dialog holds it; "Open on the right" would run it twice.
      viewer.querySelectorAll('iframe').forEach(frame=>frame.remove());});
    // ← → step through neighbouring pictures (not while typing or while a video has focus, where arrows seek).
    viewer.addEventListener('keydown',event=>{if(!['ArrowLeft','ArrowRight'].includes(event.key)||event.altKey||event.ctrlKey||event.metaKey)return;if(event.target.closest?.('input,textarea,video,audio'))return;event.preventDefault();step(event.key==='ArrowLeft'?-1:1);});
    // A horizontal swipe on the picture does the same on touch screens.
    let touch=null;viewer.addEventListener('touchstart',event=>{touch=event.touches.length===1?{x:event.touches[0].clientX,y:event.touches[0].clientY}:null;},{passive:true});
    viewer.addEventListener('touchend',event=>{if(!touch)return;const t=event.changedTouches[0],dx=t.clientX-touch.x,dy=t.clientY-touch.y;touch=null;if(Math.abs(dx)>50&&Math.abs(dx)>Math.abs(dy)*1.5&&!event.target.closest?.('video,audio'))step(dx>0?-1:1);},{passive:true});
    document.body.append(viewer);}
  const actions=el('div','media-lightbox-actions'),download=setActionIcon(el('a','chat-icon-btn media-download'),'follow',t('Download'));download.hidden=true;download.setAttribute('download','');
  // Open on the right (Sessions page, desktop): pins this file beside the chat and closes the viewer.
  const side=setActionIcon(el('button','chat-icon-btn media-side'),'sideOpen',t('Open on the right'));side.type='button';side.hidden=true;
  const copy=setActionIcon(el('button','chat-icon-btn media-copy'),'copy',t('Copy'));copy.type='button';copy.hidden=true;
  const close=setActionIcon(el('button','chat-icon-btn'),'close',t('Close'));close.type='button';close.addEventListener('click',()=>viewer.close());close.autofocus=true;
  actions.append(download,side,copy,close);
  const stage=el('div','media-stage'),overlay=el('div','media-loading',t('Loading…')),status=el('p','workspace-note media-status');status.setAttribute('role','status');status.hidden=true;stage.append(overlay);
  const bar=el('div','media-lightbox-bar'),label=el('div','media-lightbox-label'),title=el('strong','media-lightbox-name',name),bytes=el('span','media-lightbox-size',size==null?'':formatBytes(size)),when=el('time','media-lightbox-time');
  const setTime=value=>{when.textContent=stamp(value);if(when.textContent)when.dateTime=value;};setTime(at);
  label.append(title,bytes);
  // Previous / next picture in this conversation, with "3 / 12" beside the name; hidden at either end and for a single picture.
  const {list,index}=neighbours(from);
  if(index>=0&&list.length>1){
   const arrow=(delta,label,path)=>{const b=el('button',`media-nav media-nav-${delta<0?'prev':'next'}`);b.type='button';b.title=t(label);b.setAttribute('aria-label',t(label));
    b.innerHTML=`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
    b.hidden=!list[index+delta];b.addEventListener('click',()=>step(delta));return b;};
   stage.append(arrow(-1,'Previous picture','m15 18-6-6 6-6'),arrow(1,'Next picture','m9 18 6-6-6-6'));
   label.append(el('span','media-lightbox-count',`${index+1} / ${list.length}`));
  }
  label.append(when);bar.append(label,actions);
  // Size, position and time stay out of the bar; the name's tooltip carries them (they can arrive after the viewer opens).
  label.addEventListener('pointerenter',()=>{title.title=[name,bytes.textContent,label.querySelector('.media-lightbox-count')?.textContent,when.textContent].filter(Boolean).join(' \u00b7 ');});
  viewer.classList.remove('is-immersive');
  // Phone: a tap on the picture (not on a control or a playing video) hides or shows the bar.
  stage.addEventListener('click',event=>{if(!matchMedia('(max-width: 720px)').matches||event.target.closest('button,a,video,audio,iframe'))return;viewer.classList.toggle('is-immersive');});
  viewer.setAttribute('aria-label',name);viewer.replaceChildren(bar,stage,status);
  if(!viewer.open)viewer.showModal();
  // Switching pictures replaces the focused arrow; keep keyboard navigation inside the still-open dialog.
  else close.focus({preventScroll:true});
  return {version,download,side,copy,stage,overlay,status,title,bytes,when,setTime};
}
/** Show "Open on the right" once the file is ready, when the Sessions page can take it. */
function offerSide(v,item){if(v.version!==viewerVersion||!canOpenSide())return;v.side.hidden=false;v.side.onclick=()=>{viewer.close();openSide(item);};}

/** A picture people sent (an attachment): the same viewer as media in replies. `url` may be a promise of an object URL. */
export function openImageLightbox({name,size=null,at=null,url,from=null}){
  const v=lightbox({name,size,at,from});
  void Promise.resolve(url).then(src=>{
    if(v.version!==viewerVersion)return;
    const image=el('img','media-image');image.alt=name;image.decoding='async';
    image.addEventListener('load',()=>{v.overlay.hidden=true;});image.addEventListener('error',()=>{v.overlay.hidden=true;v.status.hidden=false;v.status.textContent=t('Unable to open: {message}',{message:name});});
    image.src=src;v.stage.prepend(image);v.download.href=src;v.download.setAttribute('download',name);v.download.hidden=false;copyAction(v.copy,{url:src,kind:'image',text:name});
    offerSide(v,{kind:'image',title:name,size,at,src});
  }).catch(error=>{if(v.version!==viewerVersion)return;v.overlay.hidden=true;v.status.hidden=false;v.status.textContent=t('Unable to open: {message}',{message:error.message});});
}

/** A video people sent (an attachment): played in the same viewer. `url` may be a promise of an object URL. */
export function openVideoLightbox({name,size=null,at=null,url,from=null}){
  const v=lightbox({name,size,at,from});
  void Promise.resolve(url).then(src=>{
    if(v.version!==viewerVersion)return;
    const video=el('video');video.controls=true;video.autoplay=true;video.setAttribute('playsinline','');
    video.addEventListener('loadeddata',()=>{v.overlay.hidden=true;});video.addEventListener('error',()=>{v.overlay.hidden=true;v.status.hidden=false;v.status.textContent=t('Unable to open: {message}',{message:name});});
    video.src=src;v.stage.prepend(video);v.download.href=src;v.download.setAttribute('download',name);v.download.hidden=false;
  }).catch(error=>{if(v.version!==viewerVersion)return;v.overlay.hidden=true;v.status.hidden=false;v.status.textContent=t('Unable to open: {message}',{message:error.message});});
}

/** A text attachment (pasted text, Markdown, plain text) in the same viewer: the text as written, download, copy the text, close. */
export function openTextLightbox({name,size=null,at=null,url}){
  const v=lightbox({name,size,at});v.stage.classList.add('is-text');
  void Promise.resolve(url).then(async src=>{
    const response=await fetch(src);if(!response.ok)throw Error(`HTTP ${response.status}`);
    const text=await response.text();if(v.version!==viewerVersion)return;
    v.overlay.hidden=true;const body=el('pre','media-text',text);body.translate=false;v.stage.prepend(body);
    v.download.href=src;v.download.setAttribute('download',name);v.download.hidden=false;copyAction(v.copy,{text});
    offerSide(v,{kind:'text',title:name,size,at,text});
  }).catch(error=>{if(v.version!==viewerVersion)return;v.overlay.hidden=true;v.status.hidden=false;v.status.textContent=t('Unable to open: {message}',{message:error.message});});
}

/** A development or test service's page in the same viewer: no download, so that button opens it in a new tab instead. */
export function openUrlViewer(url) {
  const v=lightbox({name:url}),{download,stage,overlay,status}=v;
  download.removeAttribute('download');download.href=url;download.target='_blank';download.rel='noopener noreferrer';setActionIcon(download,'link',t('Open in new tab'));download.hidden=false;
  copyAction(v.copy,{text:url});
  // A site that refuses to be embedded leaves the frame blank, and the page cannot tell; say where to go instead.
  status.hidden=false;status.textContent=t('If the page stays blank, the site may not allow embedding; open it in a new tab.');
  const frame=el('iframe','media-pdf media-web');frame.title=url;frame.referrerPolicy='no-referrer';frame.addEventListener('load',()=>{overlay.hidden=true;});frame.src=url;stage.prepend(frame);
  offerSide(v,{kind:'web',title:url,src:url,download:url,external:true});
}

/** The viewer streams through the ticket URL: playback starts with the first ranges, seeking fetches only what is needed. */
export async function openMediaViewer(path,context,{at=null,from=null}={}) {
  const v=lightbox({name:baseName(path),at,from}),{version,download,stage,overlay,status,title,bytes}=v;
  const show=info=>{
    title.textContent=info.name||baseName(path);bytes.textContent=formatBytes(info.size);if(!at)v.setTime(info.modifiedAt);
    const web=info.kind==='web'&&info.previewUrl;
    download.href=info.downloadUrl;download.hidden=false;download.title=t('Download to this computer · {size}',{size:formatBytes(info.size)});
    // A page is for viewing (and the browser's own tools in a full tab), so that place opens it in a new tab, as for addresses.
    if(web){download.removeAttribute('download');download.href=info.previewUrl;download.target='_blank';download.rel='noopener';setActionIcon(download,'link',t('Open in new tab'));}
    copyAction(v.copy,{url:info.url,kind:info.kind,text:info.copyOf?info.name:path});
    if(info.kind!=='file'&&(info.kind!=='web'||web))offerSide(v,{kind:info.kind,title:info.name||baseName(path),subtitle:path,size:info.size,at:at||info.modifiedAt||null,src:web?info.previewUrl:info.url,download:web?info.previewUrl:info.downloadUrl,external:Boolean(web),...(web?{copyText:path}:{}),renew:()=>describeQueued(context,path,{fresh:true}).then(fresh=>fresh.available?(web?fresh.previewUrl:fresh.url):null)});
  };
  // The thumbnail is the whole picture, already here: show it at once, and check the file behind it. A lost answer changes
  // nothing; a newer version of the file replaces the picture.
  const known=from?.querySelector?.('.media-card-preview.is-ready[data-kind="image"]')?thumbnails.get(from):null;
  if(known){const image=el('img','media-image');image.alt=known.name;image.src=from.querySelector('.media-card-preview > img').src;stage.prepend(image);overlay.hidden=true;show(known);}
  let info;
  // A description from the last 30 s is reused (the link the thumbnail just loaded); an older one is renewed, so a file
  // regenerated at the same path or a device that went offline is noticed. Unchanged files keep their link either way.
  try{info=await describeQueued(context,path,{maxAge:30000});}
  catch(error){if(known)return known;if(version===viewerVersion){overlay.hidden=true;status.hidden=false;status.textContent=t('Unable to open: {message}',{message:error.message});}throw error;}
  if(version!==viewerVersion)return info;
  if(known&&info.available&&sameVersion(known,info)&&stage.querySelector('.media-image')?.naturalWidth){show(info);return info;}
  if(known){stage.querySelector('.media-image')?.remove();overlay.hidden=false;}
  if(!info.available){title.textContent=info.name||baseName(path);for(const action of [download,v.side,v.copy])action.hidden=true;overlay.hidden=true;status.hidden=false;status.textContent=t(REASONS[info.reason]||'Unavailable');stage.append(el('p','media-unavailable',info.reason==='source_offline'?t('The device that holds this file is offline, and there is no complete local copy to play.'):t(REASONS[info.reason]||'Unavailable')));return info;}
  show(info);
  const summary=[info.copyOf?t('Playing the local copy on {device}; the source device is offline.',{device:info.sourceName}):t('From {device}',{device:info.sourceName}),formatBytes(info.size)].join(' · ');
  renderStage(stage,overlay,status,info,summary,path,context,version);
  return info;
}
function renderStage(stage,overlay,status,info,summary,path,context,version) {
  const fail=async media=>{
    overlay.hidden=true;slow.stop();
    // Home recorded why its relay failed; asking it reads no file bytes and does not reach the device (another read would wait
    // behind the same slow link). An expired ticket is renewed once; with no failure on record the browser could not decode it.
    let reason=media.error?.code===2?'network':'format';
    try{const response=await fetch(`${info.url.split('?')[0]}/status`,{cache:'no-store'}),result=await response.json().catch(()=>({}));
      reason=!response.ok?result.code||`HTTP ${response.status}`:result.device||result.failures?.at(-1)?.code||reason;}catch{reason='network';}
    if(version!==viewerVersion)return;
    if(['media_ticket_invalid','file_changed','source_offline'].includes(reason)&&!media.dataset.renewed){
      const fresh=await describeQueued(context,path,{fresh:true}).catch(()=>null);
      if(fresh?.available){media.dataset.renewed='1';info.url=fresh.url;media.src=fresh.url;overlay.hidden=false;return;}
    }
    status.hidden=false;status.textContent=t({format:'This browser cannot play this format. Download it to open locally.',file_changed:'The file changed since this message; reopen it to see the current version.',source_offline:'Source device offline',media_busy:'The source device is busy; try again shortly.',worker_upgrade:'Device needs a Worker upgrade',network:'Network error while loading.',
      media_timeout:'The source device did not send the file in time; its link may be slow. Try again, or download it.',media_idle:'The transfer stopped partway; the link may be slow. Try again, or download it.',media_interrupted:'The transfer stopped partway; the link may be slow. Try again, or download it.'}[reason]||'Unable to load: {reason}',{reason});
  };
  // A slow link: after a while of loading or buffering, point at the download button, which keeps going however slow it is.
  const slow={timer:null,start(){if(this.timer)return;this.timer=setTimeout(()=>{if(version!==viewerVersion||overlay.hidden)return;overlay.textContent=`${overlay.textContent} ${t('The link is slow; you can download the file with the button above and open it when it is done.')}`;},10000);},
    stop(){clearTimeout(this.timer);this.timer=null;}};
  if(info.kind==='video'||info.kind==='audio'){
    const media=el(info.kind);media.controls=true;media.preload='metadata';media.setAttribute('playsinline','');
    const buffered=()=>{if(!media.duration||!media.buffered.length)return;let end=0;for(let i=0;i<media.buffered.length;i++)end=Math.max(end,media.buffered.end(i));status.textContent=`${summary} · ${t('Buffered {percent}%',{percent:Math.min(100,Math.round(end/media.duration*100))})}`;};
    media.addEventListener('loadstart',()=>{overlay.textContent=t('Loading… streaming from the source device');overlay.hidden=false;slow.start();});
    media.addEventListener('waiting',()=>{overlay.textContent=t('Buffering…');overlay.hidden=false;slow.start();});
    for(const ready of ['canplay','playing','seeked'])media.addEventListener(ready,()=>{overlay.hidden=true;slow.stop();});
    media.addEventListener('progress',buffered);media.addEventListener('loadedmetadata',buffered);
    media.addEventListener('error',()=>void fail(media));
    media.src=info.url;stage.prepend(media);return;
  }
  if(info.kind==='image'){
    const image=el('img','media-image');image.alt=info.name;image.decoding='async';
    image.addEventListener('load',()=>{overlay.hidden=true;slow.stop();});image.addEventListener('error',()=>void fail(image));slow.start();
    image.src=info.url;stage.prepend(image);return;
  }
  if(info.kind==='web'&&info.previewUrl){
    const frame=el('iframe','media-pdf media-web');frame.title=info.name;
    frame.addEventListener('load',()=>{overlay.hidden=true;
      // Same origin, so the page can be inspected: a build that loads /assets/… from the site root cannot work here.
      let absolute=null;try{absolute=frame.contentDocument?.querySelector('script[src^="/"]:not([src^="//"]),link[rel~="stylesheet"][href^="/"]:not([href^="//"])');}catch{}
      if(absolute&&version===viewerVersion){status.hidden=false;status.textContent=t('This page loads files from the site root (such as /assets/…). Build it with relative paths (Vite: base: \'./\') to preview it here.');}
    });
    frame.src=info.previewUrl;stage.prepend(frame);return;
  }
  if(info.kind==='pdf'){
    const frame=el('iframe','media-pdf');frame.title=info.name;frame.addEventListener('load',()=>{overlay.hidden=true;});frame.src=info.url;stage.prepend(frame);return;
  }
  overlay.hidden=true;
  stage.append(el('p','media-unavailable',t('This file type cannot be previewed in the page. Download streams it to this computer as it arrives ({size}).',{size:formatBytes(info.size)})));
}
