/**
 * Preview of a web page on its card: a small picture of the page's top, drawn once. A card draws without anyone opening it
 * and the file may be hostile, so the page never becomes a live document: its markup is drawn as an SVG image, in which
 * browsers run no script, load nothing and follow no link. The only requests are the ones made here, for styles and pictures
 * in the page's own folder. Only the drawn pixels are kept.
 */
export const PAGE_BYTES=2*1024*1024;
const WIDTH=1024,HEIGHT=640,SCALE=320/WIDTH;
// The top of a page is all that shows: a long report is not laid out, nor all its pictures sent over the device link, for it.
const ELEMENTS=4000,FILES=8,FILE_BYTES=1024*1024,KEPT=40;
// Laying out happens on the page's own thread. Two things take seconds from a tiny file: copies of copies in an SVG, and :has().
const COPIES='svg[id] use,svg [id] use,use[id]',RELATIONS=60;

const folder=url=>url.slice(0,url.lastIndexOf('/')+1);
/** The full address of a file in the page's own folder, or null for anything else. */
export function ownFile(address,url) {
  try{const to=new URL(address,url).href;return to.startsWith(folder(url))&&!/%2f|%5c/i.test(to)?to:null;}catch{return null;}
}
/** What an XML document cannot hold: such characters and attribute names (@click, :class) would spoil the whole picture. */
export const xmlText=text=>String(text).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g,'');
export const xmlName=name=>/^[a-z_][\w.-]*$/i.test(name);

async function read(url,as) {
  const response=await fetch(url);
  if(as!=='page'&&[400,404].includes(response.status))return '';// Missing for the page itself too.
  if(!response.ok)throw Error(`HTTP ${response.status}`);
  if(as!=='page'&&Number(response.headers.get('content-length'))>FILE_BYTES){void response.body?.cancel();return null;}
  if(as!=='picture')return response.text();
  const blob=await response.blob();if(!blob.type.startsWith('image/'))return null;
  return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(reader.error);reader.readAsDataURL(blob);});
}

/** The page as one self-contained SVG, or null when it would not look like the page. */
async function pageSvg(url) {
  const doc=new DOMParser().parseFromString(await read(url,'page'),'text/html'),{body}=doc;
  const sheets=[...doc.querySelectorAll('link[rel~="stylesheet"][href]')].filter(link=>!/^https:\/\/fonts\.googleapis\.com\//.test(link.getAttribute('href')));// Web fonts only change the lettering.
  if(sheets.length>FILES||sheets.some(link=>!ownFile(link.getAttribute('href'),url)))return null;
  for(const link of sheets){const text=await read(ownFile(link.getAttribute('href'),url),'style');if(text===null)return null;const style=doc.createElement('style');style.media=link.media;style.textContent=text;link.replaceWith(style);}
  const css=[...doc.querySelectorAll('style')].map(style=>style.textContent).join('');
  if(css.length>FILE_BYTES||css.split(':has(').length>RELATIONS||doc.querySelector(COPIES))return null;
  for(const node of doc.querySelectorAll('script,noscript,template,link,meta,base,title,source,iframe,frame,object,embed,video,audio'))node.remove();
  for(const node of [...body.querySelectorAll('*')].slice(ELEMENTS))node.remove();
  let files=0;
  for(const image of doc.querySelectorAll('img')){
    const source=image.getAttribute('src')||'',own=/^data:/i.test(source)?null:ownFile(source,url);
    for(const name of ['srcset','sizes','loading'])image.removeAttribute(name);
    if(/^data:/i.test(source))continue;
    const data=own&&files++<FILES?await read(own,'picture').catch(()=>null):null;if(data)image.setAttribute('src',data);else image.removeAttribute('src');
  }
  const words=body.cloneNode(true);words.querySelectorAll('style').forEach(node=>node.remove());
  if(!words.textContent.trim()&&!words.querySelector('img[src],svg'))return null;// Built by its scripts.
  const walker=doc.createTreeWalker(doc,NodeFilter.SHOW_COMMENT),comments=[];while(walker.nextNode())comments.push(walker.currentNode);comments.forEach(node=>node.remove());
  for(const node of doc.querySelectorAll('*')){
    for(const {name,prefix} of [...node.attributes])if(!prefix&&!xmlName(name)||/^(?:on|xmlns$)/i.test(name))node.removeAttribute(name);
    if(!xmlName(node.localName))node.replaceWith(...node.childNodes);// Word's <o:p> and the like: only their content counts.
  }
  // Motion is ended, not removed: a page that fades its content in shows the end of the fade.
  const still=doc.createElement('style');still.textContent=`html{display:block;width:${WIDTH}px;height:${HEIGHT}px;overflow:hidden}body{min-height:100%;box-sizing:border-box}*,*::before,*::after{animation-duration:1ms!important;animation-delay:-1s!important;animation-iteration-count:1!important;transition:none!important}`;
  doc.head.append(still);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}"><foreignObject width="100%" height="100%">${xmlText(new XMLSerializer().serializeToString(doc.documentElement))}</foreignObject></svg>`;
}

const canvasOf=(source,scale=SCALE)=>{const canvas=document.createElement('canvas');canvas.width=WIDTH*scale;canvas.height=HEIGHT*scale;const pen=canvas.getContext('2d');pen.fillStyle='#fff';pen.fillRect(0,0,canvas.width,canvas.height);pen.imageSmoothingQuality='high';pen.drawImage(source,0,0,canvas.width,canvas.height);return canvas;};
/** One flat colour: the page shows nothing without its scripts. A browser that keeps the pixels to itself gets the benefit of the doubt. */
function flat(canvas) {
  try{const pixels=new Uint32Array(canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data.buffer);return pixels.every(pixel=>pixel===pixels[0]);}catch{return false;}
}
async function draw(url) {
  const file=/\.svg$/i.test(new URL(url).pathname),svg=file?await read(url,'page'):await pageSvg(url);if(!svg||file&&/<(?:[\w-]+:)?use\b|<!ENTITY/i.test(svg))return null;
  const image=new Image();image.alt='';image.src=`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  try{await image.decode();}catch{return null;}
  if(file)return image;// Drawn by the browser at its own proportions; still a picture, in which nothing runs.
  // Safari only decodes the pictures inside when it first draws them, so that first drawing lacks them.
  if(svg.includes('src="data:')){canvasOf(image,1);await new Promise(resolve=>setTimeout(resolve,200));}
  // Full size first: Firefox lays the page out for the size it is drawn at, and a small one would show its phone layout.
  // Halved on the way down, which keeps small text smooth.
  const canvas=canvasOf(canvasOf(canvasOf(image,1),.5));return flat(canvas)?null:canvas;
}

/** Drawn pages by file version (`key`), so a reply that is redrawn while it is being written shows them again at once. */
const drawn=new Map(),drawing=new Map();
/** The picture for one card, null when the page has nothing to show, undefined when it has not been drawn yet. */
export function drawnPage(key) {const kept=drawn.get(key);return kept?kept.tagName==='IMG'?kept.cloneNode():canvasOf(kept):kept;}
export async function drawPage(url,key) {
  if(!drawn.has(key)){
    if(!drawing.has(key))drawing.set(key,draw(new URL(url,location.href).href).finally(()=>drawing.delete(key)));
    drawn.set(key,await drawing.get(key));if(drawn.size>KEPT)drawn.delete(drawn.keys().next().value);
  }
  return drawnPage(key);
}
