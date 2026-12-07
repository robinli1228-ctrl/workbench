// wb device run, whole-file copies and delete / move: commands only where read and write are both the whole device, in a
// login shell without the Worker's variables, stopped at their timeout; any kind of file copied either way as bytes; deletes
// and moves stay inside the write scope and never take a credential, a writable folder or the home folder with them.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,symlink,rm,realpath,lstat} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../src/store.mjs';
import {deviceAccessList,deviceRunAllowed} from '../src/device-access.mjs';
import {deviceList,deviceRead,deviceWrite,deviceRemove,deviceMove,deviceRun,tidyOutput,secretName} from '../src/device-read.mjs';
import {createDeviceOperations,DEVICE_PART_BYTES} from '../src/device-operations-home.mjs';
import {startNativeBridges} from '../src/agent-bridge.mjs';

const code=async promise=>{try{await promise;return 'ok';}catch(error){return error.code||error.message;}};
async function layout(t){
  const base=await realpath(await mkdtemp(join(tmpdir(),'wb-devrun-'))),project=join(base,'project'),outside=join(base,'outside');
  await mkdir(project);await mkdir(outside);t.after(()=>rm(base,{recursive:true,force:true}));
  return {base,project,outside,scope:{all:false,roots:[project],base:project},all:{all:true,roots:[],base:project}};
}
const sh={shell:'/bin/sh',env:{PATH:process.env.PATH,HOME:process.env.HOME||'/tmp',WORKER_TOKEN:'xxxxx-secret',WB_BRIDGE:'/xxxxx',NODE_ID:'xxxxx-node',HOME_URL:'ws://xxxxx/worker',KEEP:'yes'}};

test('commands run only where read and write are both the whole device', () => {
  assert.equal(deviceRunAllowed({read:'all',write:'all'}),true);
  for(const levels of [{read:'all',write:'project'},{read:'platform',write:'all'},{read:'none',write:'all'},null])assert.equal(deviceRunAllowed(levels),false);
  const db=new Store(':memory:');
  db.put('workers',{id:'mac',name:'Mac',capabilities:{deviceRead:4}});db.put('workers',{id:'srv',name:'Server',capabilities:{deviceRead:4}});
  const list=deviceAccessList(db,{deviceAccess:{mac:{write:'all'}}},{online:()=>true});
  assert.deepEqual(list.map(d=>[d.id,d.run]),[['mac',true],['srv',false]],'unset read is the whole device: write all is enough');
});

test('a command runs in the shell from its folder, without the Worker variables, with its output and exit code', async t => {
  const {project,outside,scope,all}=await layout(t);
  const ran=await deviceRun({scope:all,command:'pwd; echo "token=${WORKER_TOKEN:-none} bridge=${WB_BRIDGE:-none} node=${NODE_ID:-none} home=${HOME_URL:-none} keep=$KEEP"; echo oops >&2; exit 3'},sh);
  assert.equal(ran.exitCode,3);assert.equal(ran.cwd,project,'the default folder is the one Home names');
  assert.equal(ran.output,`${project}\ntoken=none bridge=none node=none home=none keep=yes\noops\n`,'stdout and stderr together; the Worker token and identity stay out');
  assert.equal((await deviceRun({scope:all,command:'pwd',cwd:outside},sh)).output,`${outside}\n`);
  assert.equal((await deviceRun({scope:{...all,base:join(outside,'gone')},command:'true'},sh)).cwd,(await import('node:os')).homedir(),'a project folder missing on disk falls back to the home folder');
  assert.equal(await code(deviceRun({scope,command:'echo x'},sh)),'run_not_allowed','a folder scope never runs commands');
  assert.equal((await deviceRun({scope:all,command:'echo ok'},{env:{...sh.env,SHELL:'/usr/sbin/nologin'}})).output,'ok\n','a nologin shell falls back to a usable one');
  assert.equal(await code(deviceRun({scope:all,command:'echo x',cwd:'relative'},sh)),'absolute_path_required');
  assert.equal(await code(deviceRun({scope:all,command:'echo x',cwd:join(outside,'missing')},sh)),'not_a_folder');
  assert.equal(await code(deviceRun({scope:all,command:'  '},sh)),'invalid_command');
  assert.equal(await code(deviceRun({scope:all,command:'true',timeout:601},sh)),'invalid_timeout');
  // Colors and overwritten progress lines are left out; only the last 64 KB come back.
  const progress=await deviceRun({scope:all,command:String.raw`printf '\033[32mgreen\033[0m\n10%%\r50%%\r100%%\ndone\n'`},sh);
  assert.equal(progress.output,'green\n100%\ndone\n');
  // Real output survives: Windows line ends with doubled carriage returns, a last line ending in one; long lines stay cheap.
  assert.equal(tidyOutput('line1\r\r\nline2\r\r\n'),'line1\nline2\n');assert.equal(tidyOutput('result: 42\r'),'result: 42');
  let started=Date.now();tidyOutput('a'.repeat(200000)+'\r'+'b');tidyOutput('\r'.repeat(70000));tidyOutput('\x1b['+'1'.repeat(70000));
  assert.ok(Date.now()-started<500,'linear in the length of the output');
  const long=await deviceRun({scope:all,command:'i=0; while [ $i -lt 3000 ]; do echo "line $i ................................."; i=$((i+1)); done'},sh);
  assert.equal(long.outputCut,true);assert.ok(Buffer.byteLength(long.output)<=64*1024);assert.match(long.output,/line 2999 \.+\n$/);assert.ok(long.outputBytes>64*1024);
});

test('a command is stopped at its timeout, and a job left in the background does not hold the answer', async t => {
  const {outside,all}=await layout(t);
  let started=Date.now();
  const slow=await deviceRun({scope:all,command:'echo begun; sleep 30; echo never',timeout:1},sh);
  assert.equal(slow.timedOut,true);assert.equal(slow.output,'begun\n');assert.ok(Date.now()-started<8000,'stopped, not waited out');
  started=Date.now();
  const background=await deviceRun({scope:all,command:`nohup sh -c 'sleep 2; echo later > ${join(outside,'bg.txt')}' >/dev/null 2>&1 & echo started`},sh);
  assert.equal(background.exitCode,0);assert.equal(background.output,'started\n');assert.ok(Date.now()-started<1500,'the shell exit ends the run');
  await new Promise(resolve=>setTimeout(resolve,3000));
  assert.equal(await readFile(join(outside,'bg.txt'),'utf8'),'later\n','the background job kept running');
  started=Date.now();
  const held=await deviceRun({scope:all,command:'sleep 3 & echo quick'},sh);
  assert.equal(held.output,'quick\n');assert.ok(Date.now()-started<5000,'open pipes of a background job are let go');
});

test('any file is copied as bytes: raw pages out, base64 parts in', async t => {
  const {project,scope}=await layout(t);
  const bytes=Buffer.from(Array.from({length:70000},(_,i)=>i*7%256));bytes[3]=0;
  await writeFile(join(project,'shot.png'),bytes);
  assert.equal(await code(deviceRead({scope,path:'shot.png'})),'binary_file','a text read still refuses it');
  const first=await deviceRead({scope,path:'shot.png',raw:true,limit:64*1024});
  assert.equal(first.mode,'raw');assert.equal(first.nextOffset,64*1024);
  const second=await deviceRead({scope,path:'shot.png',raw:true,offset:first.nextOffset});
  assert.equal(second.nextOffset,null);
  assert.ok(Buffer.concat([Buffer.from(first.data,'base64'),Buffer.from(second.data,'base64')]).equals(bytes));
  assert.equal(await code(deviceRead({scope,path:'shot.png',raw:true,limit:64*1024+1})),'invalid_page');
  assert.equal(await code(deviceRead({scope,path:'.env',raw:true})),'secret_path','credentials stay out of copies too');
  // Copies skip the binary check, so binary credential stores are refused by name; ordinary names are not.
  for(const name of ['Login Data For Account','Login Data-journal','Cookies-wal','Local State','wallet.dat','NTUSER.DAT','vault.kdb','x.psafe3','Cookies.binarycookies'])assert.equal(secretName(name),true,name);
  for(const name of ['security','SecurityConfig.java','data.bin'])assert.equal(secretName(name),false,name);
  const half=bytes.length/2,id='0123456789abcdef';
  await deviceWrite({scope,path:'copy.png',content:bytes.subarray(0,half).toString('base64'),encoding:'base64',uploadId:id,part:0,last:false});
  await deviceWrite({scope,path:'copy.png',content:bytes.subarray(half).toString('base64'),encoding:'base64',uploadId:id,part:1,last:true});
  assert.ok((await readFile(join(project,'copy.png'))).equals(bytes));
  assert.equal(await code(deviceWrite({scope,path:'x.bin',content:'not base64!',encoding:'base64'})),'invalid_content');
});

test('delete and move stay inside the write scope and refuse credentials, writable folders and replacing anything', async t => {
  const {base,project,outside,scope,all}=await layout(t);
  await mkdir(join(project,'build','deep'),{recursive:true});await writeFile(join(project,'build','deep','a.txt'),'a');
  assert.deepEqual(await deviceRemove({scope,path:'build'}),{path:join(project,'build'),deleted:'folder'});
  assert.equal(existsSync(join(project,'build')),false);
  await writeFile(join(outside,'target.txt'),'kept');await symlink(join(outside,'target.txt'),join(project,'link'));
  assert.equal((await deviceRemove({scope,path:'link'})).deleted,'link');
  assert.equal(await readFile(join(outside,'target.txt'),'utf8'),'kept','a link goes, not what it points to');
  await mkdir(join(project,'conf'));await writeFile(join(project,'conf','.env'),'X=1');await writeFile(join(project,'conf','app.yml'),'a: 1');
  assert.equal(await code(deviceRemove({scope,path:'conf'})),'secret_path','a credential inside refuses the whole folder');
  assert.equal(existsSync(join(project,'conf','app.yml')),true,'nothing was taken');
  assert.equal(await code(deviceMove({scope,path:'conf',moveTo:'conf2'})),'secret_path');
  assert.equal(await code(deviceRemove({scope,path:project})),'folder_too_wide','the writable folder itself stays');
  assert.equal(await code(deviceRemove({scope:{...all,keep:[project]},path:base})),'folder_too_wide','nor, on the whole device, a folder holding a bound project folder');
  assert.equal(await code(deviceMove({scope:{...all,keep:[project]},path:project,moveTo:join(outside,'p')})),'folder_too_wide');
  assert.equal(await code(deviceRemove({scope,path:join(outside,'target.txt')})),'outside_allowed_folders');
  assert.equal(await code(deviceRemove({scope,path:'nothing.txt'})),'not_found');
  // Move: renames, creates folders on the way, never replaces, never into itself, never out of scope.
  await writeFile(join(project,'old.md'),'x');await writeFile(join(project,'taken.md'),'y');
  assert.deepEqual(await deviceMove({scope,path:'old.md',moveTo:'docs/new.md'}),{path:join(project,'docs','new.md'),from:join(project,'old.md'),moved:'file'});
  assert.equal(await code(deviceMove({scope,path:'taken.md',moveTo:'docs/new.md'})),'target_exists');
  assert.equal(await code(deviceMove({scope,path:'docs',moveTo:'docs/inner'})),'move_into_itself');
  assert.equal(await code(deviceMove({scope,path:'taken.md',moveTo:join(outside,'t.md')})),'outside_allowed_folders');
  assert.equal(await code(deviceMove({scope,path:'taken.md',moveTo:'.ssh/t.md'})),'secret_path');
  assert.equal(await readFile(join(project,'taken.md'),'utf8'),'y');
  // A move needs to read what it moves: with read limited to the project, a file elsewhere cannot be moved into reach.
  await writeFile(join(outside,'private.txt'),'p');
  assert.equal(await code(deviceMove({scope:all,readScope:scope,path:join(outside,'private.txt'),moveTo:join(project,'p.txt')})),'outside_allowed_folders');
  assert.equal((await deviceMove({scope:all,readScope:{all:true,roots:[]},path:join(outside,'private.txt'),moveTo:join(outside,'p2.txt')})).moved,'file');
});

/** Home's side over an in-process Worker: what reaches the device, and what the caller may do. */
function home({levels,version=4,deny=[],runWaitMs}={}){
  const db=new Store(':memory:'),calls=[];
  db.put('workers',{id:'mac',name:'Mac',capabilities:{deviceRead:version}});
  const worker={device_read:args=>args.list?deviceList(args):deviceRead(args),device_write:deviceWrite,device_remove:deviceRemove,device_move:deviceMove,device_run:args=>deviceRun(args,sh)};
  const query=async(target,action,payload,timeout)=>{calls.push({action,payload,timeout});return worker[action]({...payload,readRoots:[],denyRoots:deny});};
  const operate=createDeviceOperations({db,online:()=>true,query,data:'/xxxxx/home-data',runWaitMs});
  return {calls,run:(b,{folder=null,route}={})=>operate(b,{owner:{deviceAccess:{mac:levels}},folder,usage:'usage',keys:['caller'],route:route??(['write','run'].includes(b.action)?b.action:'read')})};
}

test('Home: run needs the whole device for both levels, a newer Worker and its own endpoint; it waits past the timeout', async t => {
  const {project}=await layout(t);
  const denied=home({levels:{read:'all',write:'project'}});
  assert.match(await code(denied.run({action:'run',device:'Mac',command:'echo hi'},{folder:project})),/Running commands on Mac is not allowed/);
  assert.equal(denied.calls.length,0,'nothing reaches the device');
  const old=home({levels:{read:'all',write:'all'},version:3});
  for(const b of [{action:'run',device:'Mac',command:'echo hi'},{action:'read',device:'Mac',path:'/xxxxx/a',download:true},{action:'write',device:'Mac',path:'/xxxxx/a',delete:true}])
    assert.match(await code(old.run(b)),/upgrade/i,`${b.action} needs deviceRead 4`);
  const ok=home({levels:{read:'all',write:'all'}});
  const result=await ok.run({action:'run',device:'Mac',command:'pwd',timeout:5},{folder:project});
  assert.equal(result.output,`${project}\n`);assert.equal(result.device,'Mac');
  assert.deepEqual([ok.calls[0].action,ok.calls[0].payload.scope.all,ok.calls[0].timeout],['device_run',true,35000]);
  assert.equal(await code(ok.run({action:'run',device:'Mac',command:'pwd'},{route:'read'})),'usage','a run sent to the read endpoint is refused');
  assert.equal(await code(ok.run({action:'run',device:'Mac',command:'pwd',path:'/xxxxx'})),'usage');
  assert.equal(await code(ok.run({action:'run',device:'Mac',command:'pwd',timeout:9999})),'usage');
  // Two commands at a time per device; a third that finds no place soon is refused, not started after its caller gave up.
  const busy=home({levels:{read:'all',write:'all'},runWaitMs:50});
  const first=busy.run({action:'run',device:'Mac',command:'sleep 1'}),second=busy.run({action:'run',device:'Mac',command:'sleep 1'});
  assert.match(await code(busy.run({action:'run',device:'Mac',command:'echo late'})),/already running on Mac/);
  await Promise.all([first,second]);assert.equal(busy.calls.length,2,'the refused command never reached the device');
  assert.equal((await busy.run({action:'run',device:'Mac',command:'echo again'})).output,'again\n','places free up again');
});

test('Home: whole files cross in 48 KB parts both ways; delete and move go to the device; mixed requests are refused', async t => {
  const {project}=await layout(t);
  const h=home({levels:{read:'all',write:'project'}});
  const bytes=Buffer.from(Array.from({length:DEVICE_PART_BYTES*2+100},(_,i)=>(i*31)%256));
  const written=await h.run({action:'write',device:'Mac',path:join(project,'pkg.apk'),data:bytes.toString('base64')},{folder:project});
  assert.equal(written.size,bytes.length);
  assert.deepEqual(h.calls.map(c=>[c.action,c.payload.encoding,c.payload.part,c.payload.last]),[['device_write','base64',0,false],['device_write','base64',1,false],['device_write','base64',2,true]]);
  h.calls.length=0;
  const copied=await h.run({action:'read',device:'Mac',path:join(project,'pkg.apk'),download:true},{folder:project});
  assert.ok(Buffer.from(copied.data,'base64').equals(bytes));assert.equal(copied.size,bytes.length);
  assert.deepEqual(h.calls.map(c=>[c.payload.raw,c.payload.offset]),[[true,0],[true,DEVICE_PART_BYTES],[true,DEVICE_PART_BYTES*2]]);
  await writeFile(join(project,'empty.bin'),'');
  assert.equal((await h.run({action:'read',device:'Mac',path:join(project,'empty.bin'),download:true},{folder:project})).data,'','an empty file copies too');
  assert.deepEqual(h.calls[0].payload.scope.deny,['/xxxxx/home-data'],'Home\'s data is denied on every device');
  assert.equal((await h.run({action:'write',device:'Mac',path:join(project,'pkg.apk'),moveTo:join(project,'dist','pkg.apk')},{folder:project})).moved,'file');
  assert.deepEqual([h.calls.at(-1).payload.readScope.all,h.calls.at(-1).payload.scope.keep],[true,[project]],'a move carries the read scope; the session folder is kept');
  assert.match(await code(home({levels:{read:'none',write:'project'}}).run({action:'write',device:'Mac',path:join(project,'a'),moveTo:join(project,'b')},{folder:project})),/Reading Mac is not allowed/);
  assert.equal((await h.run({action:'write',device:'Mac',path:join(project,'dist'),delete:true},{folder:project})).deleted,'folder');
  for(const b of [{action:'write',device:'Mac',path:join(project,'a'),delete:true,content:'x'},{action:'write',device:'Mac',path:join(project,'a'),delete:true,moveTo:join(project,'b')},
    {action:'write',device:'Mac',path:join(project,'a'),data:'x',content:'y'},{action:'write',device:'Mac',path:join(project,'a'),data:'@@@@'},{action:'read',device:'Mac',path:join(project,'a'),download:true,tail:5},
    {action:'read',device:'Mac',path:join(project,'a'),delete:true},{action:'write',device:'Mac',path:join(project,'a'),content:'x',command:'ls'}])
    assert.equal(await code(h.run(b,{folder:project})),'usage',JSON.stringify(b));
  // A file that changes between pages is refused rather than copied half old, half new.
  const db=new Store(':memory:');db.put('workers',{id:'mac',name:'Mac',capabilities:{deviceRead:4}});
  let page=0;const changing=createDeviceOperations({db,online:()=>true,data:'/xxxxx',query:async()=>({path:'/xxxxx/a',size:DEVICE_PART_BYTES*2,modifiedAt:page++?'2026-12-06T01:00:00.000Z':'2026-12-06T00:00:00.000Z',data:'',nextOffset:DEVICE_PART_BYTES})});
  assert.match(await code(changing({action:'read',device:'Mac',path:'/xxxxx/a',download:true},{owner:null,usage:'usage',keys:[]})),/changed_while_reading/);
  const huge=createDeviceOperations({db,online:()=>true,data:'/xxxxx',query:async()=>({path:'/xxxxx/a',size:11*1024*1024,modifiedAt:'x',data:'',nextOffset:1})});
  assert.match(await code(huge({action:'read',device:'Mac',path:'/xxxxx/a',download:true},{owner:null,usage:'usage',keys:[]})),/10 MB/);
});

test('the CLI copies files both ways, deletes, and prints a command\'s output with how it ended', async t => {
  const {base,project}=await layout(t);
  const root=join(base,'bridges'),local=join(base,'local');await mkdir(root);await mkdir(local);
  const h=home({levels:{read:'all',write:'all'}});
  const server=createServer((req,res)=>{let body='';req.on('data',chunk=>{body+=chunk;});req.on('end',async()=>{
    res.setHeader('Content-Type','application/json');
    try{const b=JSON.parse(body),route=req.url.split('-').pop();const {caller,...rest}=b;res.end(JSON.stringify(await h.run(rest,{folder:project,route})));}
    catch(error){res.statusCode=400;res.end(JSON.stringify({error:error.message}));}
  });});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const bridge=startNativeBridges({root,home:`http://127.0.0.1:${server.address().port}`,token:'worker-token',device:'n-srv'});
  t.after(async()=>{bridge.stop();server.close();});
  const folder=await bridge.open('claude','11111111-2222-3333-4444-555555555555');
  const cli=args=>new Promise(resolve=>{const child=spawn(process.execPath,[join(import.meta.dirname,'..','src','wb-cli.mjs'),...args],{cwd:local,env:{PATH:process.env.PATH,WB_NATIVE:'1',WB_BRIDGE:folder,LANG:'en'}});
    let stdout='',stderr='';child.stdout.on('data',chunk=>{stdout+=chunk;});child.stderr.on('data',chunk=>{stderr+=chunk;});child.on('close',status=>resolve({status,stdout,stderr}));});
  const bytes=Buffer.from(Array.from({length:120000},(_,i)=>(i*13)%256));await writeFile(join(local,'app.apk'),bytes);
  await writeFile(join(local,'notes.md'),'# 说明\n');h.calls.length=0;
  const text=await cli(['device','write',JSON.stringify({device:'Mac',path:join(project,'out','notes.md'),file:'notes.md'})]);
  assert.equal(text.status,0,text.stderr);assert.equal(h.calls[0].payload.encoding,'utf8','a small text file still goes as text, which older Workers take');
  assert.equal(await readFile(join(project,'out','notes.md'),'utf8'),'# 说明\n');
  const up=await cli(['device','write',JSON.stringify({device:'Mac',path:join(project,'out','app.apk'),file:'app.apk'})]);
  assert.equal(up.status,0,up.stderr);assert.ok((await readFile(join(project,'out','app.apk'))).equals(bytes),'a binary file arrives as it is');
  const down=await cli(['device','read',JSON.stringify({device:'Mac',path:join(project,'out','app.apk'),to:'copies/'})]);
  assert.equal(down.status,0,down.stderr);assert.equal(JSON.parse(down.stdout).savedTo,join(local,'copies','app.apk'));
  assert.ok((await readFile(join(local,'copies','app.apk'))).equals(bytes));assert.equal(JSON.parse(down.stdout).data,undefined,'the bytes are not printed');
  assert.deepEqual((await readdir(join(local,'copies'))),['app.apk'],'no temporary file left');
  const removed=await cli(['device','write',JSON.stringify({device:'Mac',path:join(project,'out'),delete:true})]);
  assert.equal(removed.status,0,removed.stderr);assert.equal(existsSync(join(project,'out')),false);
  const ran=await cli(['device','run',JSON.stringify({device:'Mac',command:'echo hello'})]);
  assert.equal(ran.status,0,ran.stderr);assert.match(ran.stdout,new RegExp(`^hello\\n\\[Mac ${project}: exit=0, \\d+\\.\\ds\\]\\n$`));
  const failed=await cli(['device','run',JSON.stringify({device:'Mac',command:'echo bad; exit 2'})]);
  assert.equal(failed.status,1,'a failed command fails wb');assert.match(failed.stdout,/^bad\n\[Mac .*: exit=2,/);
  assert.notEqual((await cli(['device','run'])).status,0,'run needs its JSON');
  assert.equal((await lstat(join(local,'app.apk'))).isFile(),true);
});
