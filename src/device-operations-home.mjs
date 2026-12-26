import {randomUUID} from 'node:crypto';
import {deviceAccessFor,deviceAccessList,deviceRunAllowed,deviceScope,DEVICE_COPY_BYTES,DEVICE_TEXT_BYTES} from './device-access.mjs';
import {tr} from './i18n.mjs';

/**
 * wb device ls / read / write / run for roles and Sessions-page CLIs: the device's levels in the project or session
 * settings decide the scope the Worker gets (src/device-access.mjs). At most two file requests and two commands per device
 * run at a time; writes and copies go in 48 KB parts, so a slow link keeps carrying the chat's own messages between them.
 * `sendFile` takes a file to the user's WeChat (src/assistant-files.mjs); it has places of its own, as an upload may take long.
 * Text writes take at most 1 MB; whole files copied either way (read with "to", write with "file") at most 10 MB, as bytes.
 */
export const DEVICE_PART_BYTES=48*1024;
export const DEVICE_RUN_TIMEOUT=Object.freeze({default:60,max:600});
const BASE64=/^[A-Za-z0-9+/]*={0,2}$/;
const textParts=text=>{const parts=[];let part='',bytes=0;for(const ch of text){const size=Buffer.byteLength(ch);if(bytes+size>DEVICE_PART_BYTES){parts.push(part);part='';bytes=0;}part+=ch;bytes+=size;}parts.push(part);return parts;};
const byteParts=bytes=>{const parts=[];for(let at=0;at<bytes.length;at+=DEVICE_PART_BYTES)parts.push(bytes.subarray(at,at+DEVICE_PART_BYTES).toString('base64'));return parts.length?parts:[''];};

export function createDeviceOperations({db,online,query,data,runWaitMs=15000}){
  const slots=new Map();
  // `wait` bounds how long a request waits for a place: a command that would start long after its caller gave up is refused.
  async function slot(key,work,{wait=null,busy=null}={}){
    const entry=slots.get(key)||{busy:0,waiting:[]};slots.set(key,entry);
    // A finished request hands its place straight to the next waiter, so no newcomer slips in between.
    if(entry.busy>=2)await new Promise((resolve,reject)=>{
      const waiter=()=>{clearTimeout(timer);resolve();};entry.waiting.push(waiter);
      const timer=wait===null?null:setTimeout(()=>{entry.waiting.splice(entry.waiting.indexOf(waiter),1);reject(busy());},wait);
    });else entry.busy++;
    try{return await work();}
    finally{const next=entry.waiting.shift();if(next)next();else{entry.busy--;if(!entry.busy)slots.delete(key);}}
  }
  return async function deviceOperation(b,{owner,projectId=null,folder=null,usage,keys,route=null,sendFile=null,pageLinks=null}){
    // Each kind has its own endpoint (body size and waiting time differ): read for ls and read, write, run.
    if(route&&route!==(['write','run'].includes(b.action)?b.action:'read'))throw new Error(usage);
    const allowed=[...keys,'action','device','path','tail','offset','limit','match','depth','name','content','append','data','download','delete','moveTo','command','cwd','timeout','send','link'];
    // ls without a device lists the devices and what this caller may do on each, so a model never has to guess names.
    if(b.action==='ls'&&(b.device===undefined||b.device==='')&&Object.keys(b).every(k=>[...keys,'action','device'].includes(k)))return {devices:deviceAccessList(db,owner,{projectId,folder,online})};
    if(Object.keys(b).some(k=>!allowed.includes(k))||!['ls','read','write','run'].includes(b.action)||typeof b.device!=='string'||!b.device.trim())throw new Error(usage);
    const name=b.device.trim(),devices=db.list('workers');
    const named=devices.find(w=>w.id===name)?[devices.find(w=>w.id===name)]:devices.filter(w=>w.name===name),worker=named[0];
    if(named.length>1)throw new Error(tr('wbCli.deviceAmbiguous',{device:name,ids:named.map(w=>w.id).join(', ')}));
    if(!worker)throw new Error(tr('wbCli.deviceUnknown',{device:name,devices:devices.map(w=>w.name||w.id).join(', ')||'-'}));
    const label=worker.name||worker.id;
    // A link to a page can be ended with its device away.
    if(b.action==='read'&&b.link===false&&pageLinks&&typeof b.path==='string')return pageLinks.revoke({nodeId:worker.id,device:label,path:b.path});
    if(!online(worker.id))throw new Error(tr('wbCli.deviceOffline',{device:label}));
    const version=worker.capabilities?.deviceRead||0;
    // Commands, copies, deletes and moves need a Worker that knows them.
    const newer=b.action==='run'||b.download===true||b.link!==undefined||b.data!==undefined||b.delete!==undefined||b.moveTo!==undefined;
    if(version<3||newer&&version<4||b.send!==undefined&&!worker.capabilities?.deviceSend)throw new Error(tr('wbCli.deviceUpgrade',{device:label}));
    const levels=deviceAccessFor(owner,worker.id),at=typeof folder==='function'?folder(worker.id):folder;
    const target={nodeId:worker.id,...(projectId?{projectId}:{})};
    if(b.action==='run'){
      if(!deviceRunAllowed(levels))throw new Error(tr('wbCli.deviceRunDenied',{device:label}));
      const timeout=b.timeout??DEVICE_RUN_TIMEOUT.default;
      if(typeof b.command!=='string'||!b.command.trim()||!Number.isSafeInteger(timeout)||timeout<1||timeout>DEVICE_RUN_TIMEOUT.max||b.cwd!==undefined&&typeof b.cwd!=='string'
        ||Object.keys(b).some(k=>!['action','device','command','cwd','timeout',...keys].includes(k)))throw new Error(usage);
      const scope=deviceScope(db,'all',{projectId,nodeId:worker.id,folder:at});
      // The Worker stops the command at its timeout; the answer is given time for the stop and the output on top.
      return slot(`${worker.id}:run`,async()=>({device:label,...await query(target,'device_run',{scope,command:b.command,...(b.cwd!==undefined?{cwd:b.cwd}:{}),timeout},(timeout+30)*1000)}),
        {wait:runWaitMs,busy:()=>new Error(tr('wbCli.deviceRunBusy',{device:label}))});
    }
    const write=b.action==='write';
    if(['content','append','data','delete','moveTo','command','cwd','timeout'].some(k=>!write&&b[k]!==undefined)||['command','cwd','timeout','download','send','link'].some(k=>write&&b[k]!==undefined))throw new Error(usage);
    const level=levels[write?'write':'read'];
    const scope=deviceScope(db,level,{projectId,nodeId:worker.id,folder:at});
    if(!scope)throw new Error(tr(write?'wbCli.deviceWriteDenied':'wbCli.deviceReadDenied',{device:label}));
    // Home's own data stays out on the machine Home runs on, whatever kind its Worker reports (elsewhere the path is harmless).
    scope.deny=[data];
    if(b.send!==undefined){
      // To the user's WeChat, for the assistant only; as a picture or video by its content, or "file" for the original as it is.
      if(!sendFile)throw new Error(tr('assistant.only'));
      if(b.action!=='read'||![true,'file'].includes(b.send)||typeof b.path!=='string'||!b.path||Object.keys(b).some(k=>!['action','device','path','send',...keys].includes(k)))throw new Error(usage);
      return sendFile({nodeId:worker.id,device:label,scope,path:b.path,as:b.send==='file'?'file':null,slot:work=>slot(`${worker.id}:send`,work)});
    }
    // A whole file as bytes, page by page; it must not change between pages.
    const copy=path=>slot(worker.id,async()=>{
      const chunks=[];let first=null,offset=0;
      for(;;){
        const page=await query(target,'device_read',{scope,path,raw:true,offset,limit:DEVICE_PART_BYTES},15000);
        if(!first){first=page;if(page.size>DEVICE_COPY_BYTES)throw new Error(tr('wbCli.deviceCopyTooLarge'));}
        else if(page.size!==first.size||page.modifiedAt!==first.modifiedAt||page.path!==first.path)throw new Error('device_read: changed_while_reading');
        chunks.push(Buffer.from(page.data||'','base64'));
        if(page.nextOffset===null||page.nextOffset===undefined)break;
        offset=page.nextOffset;
      }
      const bytes=Buffer.concat(chunks);
      if(bytes.length!==first.size)throw new Error('device_read: changed_while_reading');
      return {device:label,level,path:first.path,size:first.size,modifiedAt:first.modifiedAt,data:bytes.toString('base64')};
    });
    if(b.link!==undefined){
      // A copy of an HTML page behind a link the phone can open, for the assistant only.
      if(!pageLinks)throw new Error(tr('assistant.only'));
      if(b.action!=='read'||b.link!==true||typeof b.path!=='string'||!b.path||Object.keys(b).some(k=>!['action','device','path','link',...keys].includes(k)))throw new Error(usage);
      return pageLinks.create({nodeId:worker.id,device:label,path:b.path,read:copy});
    }
    if(!write&&b.download===true){
      if(b.action!=='read'||['tail','offset','limit','match'].some(k=>b[k]!==undefined))throw new Error(usage);
      return copy(b.path);
    }
    if(!write)return slot(worker.id,async()=>({device:label,level,...await query(target,'device_read',{...pick(b,['path','tail','offset','limit','match','depth','name']),scope,list:b.action==='ls'},15000)}));
    if(b.delete!==undefined||b.moveTo!==undefined){
      if(b.delete!==undefined&&b.delete!==true||b.moveTo!==undefined&&(typeof b.moveTo!=='string'||b.delete!==undefined)
        ||['content','data','append'].some(k=>b[k]!==undefined))throw new Error(usage);
      // No project folder bound on that device, nor the session's own folder, is deleted or moved away whole, whatever the level.
      scope.keep=[...new Set([...db.list('workspaces'),...db.list('repositoryWorkspaces')].filter(w=>w.nodeId===worker.id&&typeof w.localRoot==='string'&&w.localRoot).map(w=>w.localRoot).concat(at?[at]:[]))];
      // A move also needs to read what it moves: moving a file into reach must not get around the read level.
      const readScope=b.moveTo!==undefined?deviceScope(db,levels.read,{projectId,nodeId:worker.id,folder:at}):null;
      if(b.moveTo!==undefined&&!readScope)throw new Error(tr('wbCli.deviceReadDenied',{device:label}));
      return slot(worker.id,async()=>({device:label,level,...await query(target,b.delete?'device_remove':'device_move',{scope,path:b.path,...(b.moveTo!==undefined?{moveTo:b.moveTo,readScope}:{})},30000)}));
    }
    const encoding=b.data!==undefined?'base64':'utf8';
    if(b.data!==undefined){
      if(b.content!==undefined||typeof b.data!=='string'||b.data.length%4||!BASE64.test(b.data))throw new Error(usage);
      if(b.data.length/4*3-(b.data.endsWith('==')?2:b.data.endsWith('=')?1:0)>DEVICE_COPY_BYTES)throw new Error(tr('wbCli.deviceCopyTooLarge'));
    }else if(typeof b.content!=='string'||Buffer.byteLength(b.content)>DEVICE_TEXT_BYTES)throw new Error(tr('wbCli.deviceWriteTooLarge'));
    return slot(worker.id,async()=>{
      // Split only once it is this request's turn, so writes waiting for a place hold just their body.
      const parts=encoding==='base64'?byteParts(Buffer.from(b.data,'base64')):textParts(b.content);
      const uploadId=randomUUID();let result=null;
      try{for(let i=0;i<parts.length;i++)result=await query(target,'device_write',{scope,path:b.path,content:parts[i],encoding,append:b.append===true,uploadId:parts.length>1?uploadId:null,part:i,last:i===parts.length-1},30000);}
      catch(error){
        // A write in parts that did not finish leaves no temporary file behind (an append keeps what already arrived).
        if(parts.length>1&&b.append!==true)await query(target,'device_write',{scope,path:b.path,content:'',uploadId,abort:true},15000).catch(()=>{});
        throw error;
      }
      return {device:label,level,...result};
    });
  };
}
const pick=(value,keys)=>Object.fromEntries(keys.filter(k=>value[k]!==undefined).map(k=>[k,value[k]]));
