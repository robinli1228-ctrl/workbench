import {constants} from 'node:fs';
import {open,opendir,realpath,stat,lstat,mkdir,rename,rm} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {homedir,userInfo} from 'node:os';
import {isAbsolute,join,relative,resolve,sep,parse,dirname,basename} from 'node:path';

/**
 * Files on this device for a role or session running elsewhere (wb device ls / read / write). Home sends the scope the
 * project or session settings allow on this device: the folders (a project's, or every project's on this device) or the
 * whole device; folders the owner lists in WORKER_READ_ROOTS stay readable too. Paths resolve through realpath and the
 * opened file is checked to be the one that was resolved, so a link cannot lead outside; credentials and keys and the
 * Worker's own data are refused; reads are bounded pages of text (or of bytes, for a copy), writes at most 1 MB per part
 * and land whole. Deleting and moving stay inside the write scope; running commands needs the whole device.
 */
export const DEVICE_READ_LIMITS=Object.freeze({bytes:64*1024,tailLines:1000,tailWindow:512*1024,entries:500,sniff:8192,depth:5,write:1024*1024,walk:20000,walkMs:10000,scan:512*1024*1024,scanMs:10000,scanLine:1024*1024});
// A deep ls does not go into these (they are listed, not walked): version-control internals, dependencies and caches would
// use up the walk before the files that matter. Pointing path inside one still lists it.
const NOT_WALKED=new Set(['.git','.hg','.svn','node_modules','.venv','venv','__pycache__','.gradle','.next','.nuxt','.terraform']);

// Credentials, keys, shell history, app databases and platform state stay unreadable even inside an allowed folder. Names
// are compared case-folded and NFKC-normalized (macOS folders are case-insensitive). Ordinary sources and logs stay readable:
// the word patterns (credential, secret, token, ...) do not apply to source files, which merely use those words in their names.
const SECRET_NAMES=[
  /^\.(?:git|ssh|gnupg|aws|azure|kube|docker|m2|gradle|config|password-store|data|local)$/,
  /^\.wb-(?:bridge|source-sync)-/,/^keychains$/,
  /^\.(?:netrc|npmrc|pypirc|yarnrc(?:\.yml)?|pgpass|git-credentials|gitconfig|envrc|htpasswd|my\.cnf|[a-z_]*history)$/,/^_netrc$/,
  /^\.env(?:\..*)?$/,/^kubeconfig$/,/^(?:worker-config|\.agent-workbench-project|auth(?:-profiles)?)\.json$/,
  /^id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?(?:[._-]|$)/,
  /\.(?:pem|key|p12|pfx|jks|keystore|kdbx|ppk|asc|gpg|tfstate|tfvars|sqlite\d?|db|keychain(?:-db)?)(?:[.-].*)?$/,
  /^(?:cookies|login data|login data for account|web data|local state|key\d\.db|logins\.json|cert\d\.db|wallet\.dat|ntuser\.dat(?:\..*)?)(?:-journal|-wal|-shm)?$/,
  /\.(?:kdb|psafe3|agilekeychain|opvault|keyring|binarycookies)$/,
  /^(?:credentials?|secrets?)(?:[._-].*)?\.(?:md|txt|json|ya?ml|toml)$/,
];
const SECRET_WORDS=[/^deploy[-_]?key/,/credential/,/serviceaccount/,/^\.?secrets?(?:[._-]|$)/,/^(?:api|access|refresh|worker|auth)?[-_]?tokens?(?:[._-]|$)/];
const SOURCE_FILE=/\.(?:java|kt|kts|groovy|scala|js|mjs|cjs|ts|tsx|jsx|vue|svelte|py|go|rs|rb|php|cs|swift|m|mm|c|cc|cpp|h|hpp|sh|bash|zsh|sql|md|html|css|scss|less|proto|graphql|dart|lua|pl|r|ex|exs|erl|clj)$/;
const PUBLIC_ENV=/^\.env\.(?:example|sample|template)$/;
const fold=part=>part.normalize('NFKC').toLowerCase();
export const secretName=name=>{const value=fold(name);return !PUBLIC_ENV.test(value)&&(SECRET_NAMES.some(pattern=>pattern.test(value))||!SOURCE_FILE.test(value)&&SECRET_WORDS.some(pattern=>pattern.test(value)));};
// Only credentials and keys are kept out; worktrees, CLI histories and handoffs are as readable as the scope allows.
const secretPath=parts=>parts.some(secretName)||parts.some((part,i)=>
  fold(part)==='.claude'&&/^settings(?:\.local)?\.json$/.test(fold(parts[i+1]||''))||fold(part)==='.codex'&&fold(parts[i+1]||'')==='config.toml');
/** The largest prefix of at most `limit` bytes that does not end inside a UTF-8 character (continuation bytes are 10xxxxxx). */
const wholeCharacters=(bytes,limit)=>{let end=Math.min(limit,bytes.length);while(end>0&&end<bytes.length&&(bytes[end]&0xc0)===0x80)end--;return end;};
const characters=(bytes,limit)=>bytes.subarray(0,wholeCharacters(bytes,limit)).toString('utf8');
const fail=code=>Object.assign(new Error(`device_read: ${code}`),{code});
const within=(root,path)=>path===root||path.startsWith(root.endsWith(sep)?root:root+sep);

/**
 * The root a path has on a whole device: its drive or network share, whichever drive the Worker runs from. Raw devices and a
 * way back to this machine's own disks through the network, which would get around the folders kept out, have none.
 */
export const wholeRoot=(path,rootOf=parse)=>{const {root}=rootOf(path);return /^\\\\(?:[?.]\\|localhost\\|127\.|\[?::1|[^\\]+\\[^\\]*\$)/i.test(root)?null:root||null;};
/** The allowed folder a path sits in, if any. */
const rootFor=(roots,whole,path)=>whole?wholeRoot(path):roots.find(r=>within(r,path));

/** A folder that is the filesystem root, the home folder or contains it would open everything; it is never readable. */
let homeReal=null;
async function tooWide(path){homeReal??=await realpath(homedir()).catch(()=>resolve(homedir()));return path===parse(path).root||within(path,homeReal);}

/** WORKER_READ_ROOTS: extra readable folders, separated like PATH; missing and too wide ones are skipped. */
export async function readRootsFrom(value,delimiter){
  const roots=[];
  for(const path of String(value||'').split(delimiter).map(p=>p.trim()).filter(Boolean))try{const real=await realpath(path);if(!await tooWide(real))roots.push(real);}catch{}
  return roots;
}

/**
 * The real target and the allowed folder it sits in; relative paths start at the project folder. The literal path is judged
 * first, so a refused or outside path reads the same whether or not it exists.
 */
async function locate(options,path){
  if(typeof path!=='string'||!path||path.length>4096||path.includes('\0'))throw fail('invalid_path');
  const {roots,whole,project,denyRoots}=await scopeOf(options);
  if(!roots.length)throw fail('no_readable_folders');
  if(!project&&!isAbsolute(path))throw fail('absolute_path_required');
  const literal=isAbsolute(path)?resolve(path):resolve(project,path);
  const check=candidate=>{
    const root=rootFor(roots,whole,candidate);if(!root||denyRoots.some(d=>within(d,candidate)))throw fail('outside_allowed_folders');
    if(secretPath(relative(root,candidate).split(sep).filter(Boolean)))throw fail('secret_path');
    return root;
  };
  const literalRoot=rootFor(roots,whole,literal);if(!literalRoot)throw fail('outside_allowed_folders');
  if(secretPath(relative(literalRoot,literal).split(sep).filter(Boolean)))throw fail('secret_path');
  let target;try{target=await realpath(literal);}catch(e){throw fail(e.code==='ENOENT'||e.code==='ENOTDIR'?'not_found':'unreadable');}
  return {target,root:check(target),project,check,denyRoots};
}

/**
 * The folders a request may touch. `scope` comes from Home's settings: `all` is the whole device, otherwise its folders
 * (the first is where relative paths start). Older Homes send `projectRoot`; a Sessions-page caller without a project has
 * only the owner's read roots, and only absolute paths.
 */
async function scopeOf({projectRoot=null,readRoots=[],denyRoots=[],scope=null},{write=false}={}){
  // Home may name folders that must stay out whatever the level (its own data on this device).
  const deny=[...denyRoots,...await Promise.all((scope?.deny||[]).filter(d=>typeof d==='string'&&isAbsolute(d)).map(d=>realpath(d).catch(()=>resolve(d))))];
  // Relative paths start only at the folder Home names as the base; without one, paths must be absolute.
  const base=scope?.base?await realpath(scope.base).catch(()=>null):null;
  if(scope?.all)return {roots:[parse(resolve('/')).root],whole:true,project:base,denyRoots:deny};
  const folders=scope?scope.roots||[]:projectRoot?[projectRoot]:[],roots=[];
  for(const folder of folders){const real=await realpath(folder).catch(()=>null);if(real&&!await tooWide(real))roots.push(real);}
  if(!scope&&projectRoot&&!roots.length)throw fail('outside_allowed_folders');
  // WORKER_READ_ROOTS are read-only extras: never written.
  return {roots:write?roots:[...roots,...readRoots],project:scope?(base&&roots.some(r=>within(r,base))?base:null):roots[0]||null,denyRoots:deny};
}

/** One folder level: names, kinds, sizes and times of the entries themselves (links are not followed), secret names left out. */
export async function deviceList(options){
  const {depth=1,name}=options;
  if(!Number.isSafeInteger(depth)||depth<1||depth>DEVICE_READ_LIMITS.depth)throw fail('invalid_depth');
  if(name!==undefined&&(typeof name!=='string'||!name||name.length>200))throw fail('invalid_name');
  // Without a project folder, listing nothing in particular names the folders that can be read.
  if(options.path===undefined||options.path==='.'){
    const {roots,project}=await scopeOf(options);
    if(!project){
      if(!roots.length)throw fail('no_readable_folders');
      return {path:null,root:null,projectRoot:null,readRoots:roots,items:roots.map(name=>({name,kind:'folder',size:null,modifiedAt:null})),partial:false};
    }
  }
  const {target,root,project,check,denyRoots}=await locate(options,options.path??'.');
  if(!(await stat(target)).isDirectory())throw fail('not_a_folder');
  // A name pattern (* and ?) with a depth looks several levels down in one request instead of one ls per folder.
  const wanted=name?new RegExp(`^${name.replace(/[.+^${}()|[\]\\]/g,'\\$&').replace(/\*/g,'.*').replace(/\?/g,'.')}$`,'i'):null;
  // The walk itself is bounded too (entries looked at and time), not only the matches: a pattern over a whole device stops.
  const items=[],skipped=new Set();let partial=false,visited=0;const until=Date.now()+DEVICE_READ_LIMITS.walkMs;
  const walk=async(folder,prefix,level)=>{
    // A directory swapped for a link during the walk cannot escape the checked scope or enter a denied folder.
    const current=await realpath(folder).catch(()=>null);if(current!==folder)return;
    try{check(current);}catch{return;}
    const dir=await opendir(folder).catch(()=>null);if(!dir)return;
    const folders=[];
    try{for await(const item of dir){
      if(++visited>DEVICE_READ_LIMITS.walk||Date.now()>until){partial=true;break;}
      if(secretPath(relative(root,join(folder,item.name)).split(sep).filter(Boolean))||denyRoots.some(d=>within(d,join(folder,item.name))))continue;
      const kind=item.isDirectory()?'folder':item.isFile()?'file':item.isSymbolicLink()?'link':'other';
      if(kind==='folder'&&level<depth){if(NOT_WALKED.has(item.name))skipped.add(item.name);else folders.push(item.name);}
      if(wanted&&!wanted.test(item.name))continue;
      if(items.length>=DEVICE_READ_LIMITS.entries){partial=true;break;}
      let info=null;try{info=await lstat(join(folder,item.name));}catch{}
      items.push({name:prefix+item.name,kind,size:info?.isFile()?info.size:null,modifiedAt:info&&!info.isSymbolicLink()?info.mtime.toISOString():null});
    }}finally{await dir.close().catch(()=>{});}
    for(const sub of folders){if(partial)return;await walk(join(folder,sub),`${prefix}${sub}/`,level+1);}
  };
  await walk(target,'',1);
  items.sort((a,b)=>Number(b.kind==='folder')-Number(a.kind==='folder')||a.name.localeCompare(b.name));
  return {path:target,root,projectRoot:project,items,partial,...(skipped.size?{skipped:[...skipped].sort()}:{})};
}

/**
 * Lines containing `match` (case-insensitive) anywhere in the file, not only near its end: the Worker reads the file once
 * (its last 512 MiB, for at most 10 seconds) and returns the last `tail` hits, each prefixed with the byte offset where its
 * line starts, so `offset` can read the lines around it. Only the hits cross the network.
 */
async function matchLines(read,size,match,tail){
  const lines=tail??200;if(!Number.isSafeInteger(lines)||lines<1||lines>DEVICE_READ_LIMITS.tailLines)throw fail('invalid_tail');
  const needle=match.toLowerCase(),start=Math.max(0,size-DEVICE_READ_LIMITS.scan),until=Date.now()+DEVICE_READ_LIMITS.scanMs;
  const hits=[];let total=0,position=start,rest=Buffer.alloc(0),restAt=start,skipFirst=start>0,partial=false;
  const keep=(at,line)=>{total++;hits.push([at,line]);if(hits.length>lines*2)hits.splice(0,hits.length-lines);};
  const scan=(body,at)=>{
    const text=body.toString('utf8'),lower=text.toLowerCase();
    // Lower-casing can change the length of a few characters; then go line by line to keep offsets right.
    if(lower.length!==text.length){let offset=at;for(const line of text.split('\n')){if(line.toLowerCase().includes(needle))keep(offset,line);offset+=Buffer.byteLength(line)+1;}return;}
    const ascii=text.length===body.length;let charBase=0,byteBase=at;
    for(let index=lower.indexOf(needle);index>=0;){
      const begin=text.lastIndexOf('\n',index)+1,next=text.indexOf('\n',index),end=next<0?text.length:next;
      if(!ascii){byteBase+=Buffer.byteLength(text.slice(charBase,begin));charBase=begin;}
      keep(ascii?at+begin:byteBase,text.slice(begin,end));
      index=next<0?-1:lower.indexOf(needle,end+1);
    }
  };
  while(position<size){
    if(Date.now()>until){partial=true;break;}
    const bytes=await read(position,Math.min(4*1024*1024,size-position));if(!bytes.length)break;position+=bytes.length;
    const data=rest.length?Buffer.concat([rest,bytes]):bytes,dataAt=restAt,last=position>=size;
    let end=last?data.length:data.lastIndexOf(10);
    // A line longer than 1 MiB is taken as it is rather than held back.
    if(end<0){if(data.length<=DEVICE_READ_LIMITS.scanLine){rest=data;continue;}end=data.length;}
    rest=data.subarray(Math.min(end+1,data.length));restAt=dataAt+Math.min(end+1,data.length);
    let body=data.subarray(0,end),bodyAt=dataAt;
    // Starting inside the file, the first (partial) line is dropped.
    if(skipFirst){const first=body.indexOf(10);if(first<0)continue;body=body.subarray(first+1);bodyAt+=first+1;skipFirst=false;}
    scan(body,bodyAt);
  }
  // From the last hit back while the page fits; a single hit over the page is cut to it.
  const picked=[];let bytes=0,cut=false;
  for(const [at,line] of hits.slice(-lines).reverse()){
    const text=`${at}: ${line}`,size=Buffer.byteLength(text)+(picked.length?1:0);
    if(bytes+size>DEVICE_READ_LIMITS.bytes){if(!picked.length){picked.unshift(characters(Buffer.from(text),DEVICE_READ_LIMITS.bytes));cut=true;}break;}
    picked.unshift(text);bytes+=size;
  }
  return {mode:'match',match,lines:picked.length,matches:total,scannedFrom:start,...(partial?{partial:true,scannedTo:position}:{}),...(cut?{lineCut:true}:{}),content:picked.join('\n')};
}

/** The file at a path of the scope, opened: {handle, target, info}. The caller closes it. */
export async function openDeviceFile(options){
  const {target,check}=await locate(options,options.path);
  // No link is followed and nothing blocks (a FIFO swapped in); the opened file must be the regular file that was checked.
  const handle=await open(target,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0)).catch(e=>{throw fail(e.code==='ENOENT'?'not_found':'unreadable');});
  try{
    const info=await handle.stat();if(!info.isFile())throw fail('not_a_file');
    const again=await realpath(target).catch(()=>null),now=again&&await stat(again).catch(()=>null);
    if(again!==target||!now||now.ino!==info.ino||now.dev!==info.dev)throw fail('changed_while_reading');
    check(again);
    return {handle,target,info};
  }catch(error){await handle.close().catch(()=>{});throw error;}
}

/**
 * A text page of one file: the last `tail` lines (within the last 512 KiB), the lines containing `match` anywhere in the
 * file (matchLines), or `limit` bytes from `offset`. A file whose first 8 KiB hold a NUL byte is binary and refused
 * whatever text page is asked for; `raw` pages carry any file's bytes (base64) for a copy.
 */
export async function deviceRead(options){
  const {tail,offset,limit,match,raw}=options;
  if(match!==undefined&&(typeof match!=='string'||!match||match.length>200))throw fail('invalid_match');
  const {handle,target,info}=await openDeviceFile(options);
  try{
    const read=async(start,length)=>{const buffer=Buffer.alloc(length),{bytesRead}=await handle.read(buffer,0,length,start);return buffer.subarray(0,bytesRead);};
    const common={path:target,size:info.size,modifiedAt:info.mtime.toISOString()};
    // A copy (wb device read with "to") takes the bytes as they are, any kind of file, one page at a time.
    if(raw===true){
      const from=offset??0,length=limit??DEVICE_READ_LIMITS.bytes;
      if(tail!==undefined||match!==undefined||!Number.isSafeInteger(from)||from<0||!Number.isSafeInteger(length)||length<1||length>DEVICE_READ_LIMITS.bytes)throw fail('invalid_page');
      const bytes=await read(from,Math.min(length,Math.max(0,info.size-from)));
      return {...common,mode:'raw',offset:from,data:bytes.toString('base64'),nextOffset:from+bytes.length<info.size&&bytes.length?from+bytes.length:null};
    }
    if((await read(0,Math.min(DEVICE_READ_LIMITS.sniff,info.size))).includes(0))throw fail('binary_file');
    const text=bytes=>{if(bytes.includes(0))throw fail('binary_file');return bytes.toString('utf8');};
    if(match!==undefined)return {...common,...await matchLines(read,info.size,match,tail)};
    if(offset===undefined&&limit===undefined||tail!==undefined){
      const lines=tail??200;if(!Number.isSafeInteger(lines)||lines<1||lines>DEVICE_READ_LIMITS.tailLines)throw fail('invalid_tail');
      const start=Math.max(0,info.size-DEVICE_READ_LIMITS.tailWindow);
      const window=await read(start,info.size-start);let first=0;
      // A bounded window can start inside a character; keep only complete UTF-8 characters.
      while(first<window.length&&(window[first]&0xc0)===0x80)first++;
      const all=text(window.subarray(first)).split('\n');
      if(all.at(-1)==='')all.pop();
      // Drop a partial first line only when later complete lines exist; a sole long line is still useful.
      const windowLineCut=start>0&&all.length===1;
      if(start>0&&all.length>1)all.shift();
      const candidates=all.slice(-lines);
      // From the end back while the page fits; a single line over the page is cut to it.
      const picked=[];let bytes=0,cut=windowLineCut&&candidates.length>0;
      for(let i=candidates.length-1;i>=0;i--){
        const size=Buffer.byteLength(candidates[i])+(picked.length?1:0);
        if(bytes+size>DEVICE_READ_LIMITS.bytes){
          if(!picked.length){picked.unshift(characters(Buffer.from(candidates[i]),DEVICE_READ_LIMITS.bytes));cut=true;}
          break;
        }
        picked.unshift(candidates[i]);bytes+=size;
      }
      return {...common,mode:'tail',lines:picked.length,...(cut?{lineCut:true}:{}),windowStart:start,content:picked.join('\n')};
    }
    const from=offset??0,length=limit??DEVICE_READ_LIMITS.bytes;
    if(!Number.isSafeInteger(from)||from<0||!Number.isSafeInteger(length)||length<1||length>DEVICE_READ_LIMITS.bytes)throw fail('invalid_page');
    // Three bytes past the page show whether it would end inside a multi-byte character; it then stops before it.
    const bytes=await read(from,Math.min(length+3,Math.max(0,info.size-from))),page=bytes.subarray(0,wholeCharacters(bytes,length));
    // Reject split-character offsets or undersized pages instead of returning a cursor that cannot advance.
    if(bytes.length&&(bytes[0]&0xc0)===0x80||!page.length&&from<info.size)throw fail('invalid_page');
    return {...common,mode:'range',offset:from,content:text(page),nextOffset:from+page.length<info.size?from+page.length:null};
  }finally{await handle.close();}
}

/**
 * The write scope for one path: `inside` checks a candidate against the writable folders, Home's denied folders and the
 * credential names; relative paths start at the base Home names.
 */
async function writable(options,path){
  if(typeof path!=='string'||!path||path.length>4096||path.includes('\0'))throw fail('invalid_path');
  const {roots,whole,project,denyRoots}=await scopeOf(options,{write:true});if(!roots.length)throw fail('no_writable_folders');
  if(!project&&!isAbsolute(path))throw fail('absolute_path_required');
  const literal=isAbsolute(path)?resolve(path):resolve(project,path);
  const inside=candidate=>{const root=rootFor(roots,whole,candidate);if(!root||denyRoots.some(d=>within(d,candidate)))throw fail('outside_allowed_folders');
    if(secretPath(relative(root,candidate).split(sep).filter(Boolean)))throw fail('secret_path');return root;};
  inside(literal);
  return {literal,inside,roots,project};
}

/** The real parent of `literal`, creating missing folders level by level from the nearest existing one; each must stay inside after links resolve. */
async function parentFolder(literal,inside){
  let folder=dirname(literal);const missing=[];
  while(!(await stat(folder).catch(()=>null))){missing.unshift(folder);const up=dirname(folder);if(up===folder)break;folder=up;}
  if(!(await stat(folder)).isDirectory())throw fail('not_a_folder');
  inside(await realpath(folder));
  for(const next of missing){await mkdir(next).catch(e=>{if(e.code!=='EEXIST')throw e;});inside(await realpath(next));}
  return realpath(dirname(literal));
}

/**
 * Write or append. The folders on the way are created inside the allowed scope; a whole write goes to a temporary file
 * first and replaces the target only once complete, so a dropped link never leaves half a file. Home sends a large write
 * in parts with one `uploadId`: the parts gather in the temporary file and `last` puts it in place. `encoding: "base64"`
 * carries the bytes of any file (a copy with wb device write "file"); otherwise `content` is UTF-8 text.
 */
export async function deviceWrite(options){
  const {content,append=false,uploadId=null,part=0,last=true,encoding='utf8'}=options;
  if(typeof content!=='string'||!['utf8','base64'].includes(encoding))throw fail('invalid_content');
  if(encoding==='base64'&&(content.length%4||!/^[A-Za-z0-9+/]*={0,2}$/.test(content)))throw fail('invalid_content');
  if(uploadId!==null&&!/^[a-zA-Z0-9-]{8,64}$/.test(String(uploadId))||!Number.isSafeInteger(part)||part<0)throw fail('invalid_upload');
  const bytes=Buffer.from(content,encoding);if(bytes.length>DEVICE_READ_LIMITS.write)throw fail('content_too_large');
  const {literal,inside}=await writable(options,options.path);
  const parent=await parentFolder(literal,inside),target=join(parent,basename(literal));inside(target);
  // An existing file is judged by its real name too (a short or differently cased name of a credential file).
  const present=await lstat(target).catch(()=>null);
  if(present&&!present.isSymbolicLink())inside(await realpath(target).catch(()=>target));
  const temp=join(parent,`.wb-write-${uploadId||randomUUID()}.tmp`);
  // Home gives up on a write in parts (a part failed or timed out): its temporary file goes.
  if(options.abort===true){if(uploadId)await rm(temp,{force:true});return {path:target,aborted:true};}
  const existing=await lstat(target).catch(()=>null);
  if(existing&&!existing.isFile())throw fail(existing.isSymbolicLink()?'link_not_written':'not_a_file');
  // Links are never followed into: appends open with O_NOFOLLOW; the first part creates a new temporary file, later parts
  // need the one it made (a lost first part fails instead of landing a file without it).
  const add=async(path,flags)=>{const handle=await open(path,flags|(constants.O_NOFOLLOW??0),existing?existing.mode&0o777:0o644).catch(e=>{throw fail(e.code==='ENOENT'?'upload_missing':e.code==='EEXIST'?'upload_exists':e.code==='ELOOP'?'link_not_written':'unwritable');});try{await handle.writeFile(bytes);}finally{await handle.close();}};
  if(append)await add(target,constants.O_WRONLY|constants.O_APPEND|constants.O_CREAT);
  else{
    try{
      await add(temp,part===0?constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL:constants.O_WRONLY|constants.O_APPEND);
      if(last)await rename(temp,target);
    }catch(error){if(error.code!=='upload_exists')await rm(temp,{force:true}).catch(()=>{});throw error;}
    if(!last)return {path:target,pending:true,received:bytes.length};
  }
  const info=await stat(target);
  return {path:target,size:info.size,modifiedAt:info.mtime.toISOString(),appended:Boolean(append)};
}

/**
 * The entry a delete or move acts on: its parent resolves through links, the entry itself does not (a link is removed or
 * moved as a link). A folder must not be the filesystem root, the home folder or hold it, nor be or hold one of the
 * writable folders or a project folder bound on this device (`scope.keep`, from Home); everything in it is checked first, so a credential inside, a denied folder or more than the walk limit refuses
 * the whole folder instead of taking part of it.
 */
async function entryOf(options,path){
  const {literal,inside,roots,project}=await writable(options,path);
  let parent;try{parent=await realpath(dirname(literal));}catch{throw fail('not_found');}
  let target=join(parent,basename(literal));inside(target);
  const info=await lstat(target).catch(()=>null);if(!info)throw fail('not_found');
  // The name as typed may be a short or differently cased form of another (ENV~1 for .env, App for app): the entry's
  // real name is judged too.
  if(!info.isSymbolicLink()){target=await realpath(target).catch(()=>{throw fail('not_found');});inside(target);}
  if(info.isDirectory()){
    const keep=await Promise.all((options.scope?.keep||[]).filter(k=>typeof k==='string'&&isAbsolute(k)).map(k=>realpath(k).catch(()=>resolve(k))));
    if(await tooWide(target)||[...roots,...keep].some(root=>within(target,root)))throw fail('folder_too_wide');
    const {denyRoots}=await scopeOf(options,{write:true}),until=Date.now()+DEVICE_READ_LIMITS.walkMs;let seen=0;
    const walk=async folder=>{
      const dir=await opendir(folder).catch(()=>{throw fail('unreadable');});
      const folders=[];
      try{for await(const item of dir){
        if(++seen>DEVICE_READ_LIMITS.walk||Date.now()>until)throw fail('folder_too_large');
        const path=join(folder,item.name);inside(path);if(denyRoots.some(d=>within(path,d)))throw fail('outside_allowed_folders');
        if(item.isDirectory())folders.push(path);
      }}finally{await dir.close().catch(()=>{});}
      for(const next of folders)await walk(next);
    };
    await walk(target);
  }
  return {target,info,inside,project};
}
const kindOf=info=>info.isDirectory()?'folder':info.isSymbolicLink()?'link':info.isFile()?'file':'other';

/** Delete a file, a link or a folder with everything in it (entryOf decides what may go). */
export async function deviceRemove(options){
  const {target,info}=await entryOf(options,options.path);
  await rm(target,{recursive:info.isDirectory(),force:false}).catch(e=>{throw fail(e.code==='ENOENT'?'not_found':'unwritable');});
  return {path:target,deleted:kindOf(info)};
}

/**
 * Move or rename inside the write scope: `moveTo` must not exist yet (nothing is replaced) and missing folders on its way
 * are created. Only a rename: a move to another filesystem would be a copy of unknown size, so it is refused.
 */
export async function deviceMove(options){
  const {target,info}=await entryOf(options,options.path);
  // Moving something into reach would get around the read level: the source must be inside what may be read too.
  if(options.readScope){const {roots,whole,denyRoots}=await scopeOf({scope:options.readScope});
    if(!rootFor(roots,whole,target)||denyRoots.some(d=>within(d,target)))throw fail('outside_allowed_folders');}
  const {literal,inside}=await writable(options,options.moveTo);
  const parent=await parentFolder(literal,inside),destination=join(parent,basename(literal));inside(destination);
  if(within(target,destination))throw fail('move_into_itself');
  if(await lstat(destination).catch(()=>null))throw fail('target_exists');
  await rename(target,destination).catch(error=>{throw fail(error.code==='EXDEV'?'other_filesystem':error.code==='ENOENT'?'not_found':'unwritable');});
  return {path:destination,from:target,moved:kindOf(info)};
}

/**
 * wb device run: one shell command on this device, only when Home sends the whole device as the scope (reading and writing
 * are both "all" there). It runs in the user's login shell (their PATH and tools) without the Worker's own variables, from
 * `cwd` (absolute; default the project or session folder Home names, else the home folder), with no input; stdout and
 * stderr come back together, the last 64 KB, with terminal colors and overwritten progress lines left out. After `timeout`
 * seconds the command and what it started in the foreground are stopped. Something meant to keep running is started in
 * the background with its output sent to a file (nohup CMD > FILE 2>&1 &), which the command does not wait for.
 */
const WORKER_VARIABLES=new Set(['API_TOKEN','HOME_URL','NODE_ID','NODE_NAME','NODE_KIND','WORKSPACE_ROOT','REMOTE_DESKTOP_URL']);
// An account without a usable login shell (nologin, false) runs commands with /bin/sh.
const usable=shell=>typeof shell==='string'&&shell&&!/(?:nologin|false)$/.test(shell)?shell:null;
const loginShell=env=>{try{return usable(env.SHELL)||usable(userInfo().shell);}catch{return usable(env.SHELL);}};
/**
 * The output as a reader wants it: terminal colors and titles left out, and of a line that redraws itself (progress shown
 * with carriage returns) only its last non-empty state. Line by line, so a long single line costs no more than its length.
 */
export function tidyOutput(text){
  return text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g,'').replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g,'')
    .split('\n').map(line=>{if(!line.includes('\r'))return line;const states=line.split('\r').filter(Boolean);return states.length?states[states.length-1]:'';}).join('\n');
}
// Commands still running when the Worker exits are stopped with it rather than left without their timeout.
const runningGroups=new Set();let stopOnExit=false;
export const DEVICE_RUN_LIMITS=Object.freeze({timeout:60,maxTimeout:600,command:16*1024,output:64*1024,stopGrace:5000,drain:2000});
export async function deviceRun(options,{env=process.env,platform=process.platform,shell=null}={}){
  const {command,cwd,timeout=DEVICE_RUN_LIMITS.timeout}=options;
  if(options.scope?.all!==true)throw fail('run_not_allowed');
  if(typeof command!=='string'||!command.trim()||command.includes('\0')||Buffer.byteLength(command)>DEVICE_RUN_LIMITS.command)throw fail('invalid_command');
  if(!Number.isSafeInteger(timeout)||timeout<1||timeout>DEVICE_RUN_LIMITS.maxTimeout)throw fail('invalid_timeout');
  if(cwd!==undefined&&(typeof cwd!=='string'||!isAbsolute(cwd)||cwd.includes('\0')))throw fail('absolute_path_required');
  const isFolder=async path=>typeof path==='string'&&isAbsolute(path)&&Boolean((await stat(path).catch(()=>null))?.isDirectory());
  // Without cwd: the folder Home names when it is there on disk, else the home folder.
  const folder=cwd!==undefined?cwd:await isFolder(options.scope.base)?options.scope.base:homedir();
  if(!await isFolder(folder))throw fail('not_a_folder');
  // The Worker's connection, identity and token stay with the Worker: a Worker or CLI the command starts must not take them.
  const clean=Object.fromEntries(Object.entries(env).filter(([key])=>!/^(?:WORKER_|WB_)/.test(key)&&!WORKER_VARIABLES.has(key)));
  const windows=platform==='win32',started=Date.now();
  const child=windows?spawn(command,{cwd:folder,env:clean,shell:true,windowsHide:true,stdio:['ignore','pipe','pipe']})
    :spawn(shell||loginShell(env)||'/bin/sh',['-lc',command],{cwd:folder,env:clean,detached:true,stdio:['ignore','pipe','pipe']});
  if(!windows&&child.pid){runningGroups.add(child.pid);if(!stopOnExit){stopOnExit=true;process.once('exit',()=>{for(const pid of runningGroups)try{process.kill(-pid,'SIGTERM');}catch{}});}}
  let kept=Buffer.alloc(0),total=0,timedOut=false;
  const keep=chunk=>{total+=chunk.length;kept=Buffer.concat([kept,chunk]);if(kept.length>DEVICE_RUN_LIMITS.output)kept=kept.subarray(kept.length-DEVICE_RUN_LIMITS.output);};
  child.stdout.on('data',keep);child.stderr.on('data',keep);
  const stop=signal=>{try{if(windows)spawn('taskkill',['/pid',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'}).on('error',()=>{});else process.kill(-child.pid,signal);}catch{}};
  const result=await new Promise((resolveRun,rejectRun)=>{
    let killer=null;
    const timer=setTimeout(()=>{timedOut=true;stop('SIGTERM');killer=setTimeout(()=>stop('SIGKILL'),DEVICE_RUN_LIMITS.stopGrace);killer.unref?.();},timeout*1000);
    child.on('error',error=>{clearTimeout(timer);clearTimeout(killer);runningGroups.delete(child.pid);rejectRun(fail(error.code==='ENOENT'?'shell_not_found':'run_failed'));});
    // The shell's exit ends the run; output still on its way is taken for a moment, then the pipes are let go (a background
    // job that kept them open does not hold the answer).
    child.on('exit',(exitCode,signal)=>{
      // A stopped command's leftovers still get the hard stop after the grace period.
      clearTimeout(timer);if(!timedOut)clearTimeout(killer);runningGroups.delete(child.pid);
      const done=()=>{child.stdout.destroy();child.stderr.destroy();resolveRun({exitCode,signal});};
      const drain=setTimeout(done,DEVICE_RUN_LIMITS.drain);child.on('close',()=>{clearTimeout(drain);done();});
    });
  });
  let start=0;while(start<kept.length&&(kept[start]&0xc0)===0x80)start++;
  const output=tidyOutput(kept.subarray(start).toString('utf8'));
  return {cwd:folder,exitCode:result.exitCode,...(result.signal?{signal:result.signal}:{}),...(timedOut?{timedOut:true,timeout}:{}),durationMs:Date.now()-started,
    output,outputBytes:total,...(total>kept.length?{outputCut:true}:{})};
}
