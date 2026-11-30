// Runs only in a disposable helper process, with its own filesystem thread pool.
import {stat,mkdir,writeFile,readdir,readFile,readlink,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
const [action,path,pid,pending]=process.argv.slice(2);
async function command(name,args,target){
 const output=await new Promise(resolve=>{const child=spawn(name,args,{stdio:['ignore','pipe','pipe']});let text='';for(const stream of [child.stdout,child.stderr])stream.on('data',b=>{if(text.length<2*1024*1024)text+=b;});child.on('error',e=>resolve(e.message));child.on('close',()=>resolve(text));});await writeFile(target,output,{mode:0o600});
}
if(action==='stat')await stat(path);
else if(action==='collect'){
 await mkdir(path,{recursive:true,mode:0o700});await writeFile(join(path,'pending.json'),pending,{mode:0o600});
 if(process.platform==='darwin'){await command('sample',[pid,'5','-file',join(path,'sample.txt')],join(path,'sample-command.txt'));await command('lsof',['-p',pid],join(path,'lsof.txt'));}
 else if(process.platform==='linux'){
  for(const name of ['status',...(await readdir(`/proc/${pid}/task`)).map(t=>`task/${t}/wchan`)]){try{await writeFile(join(path,name.replaceAll('/','-')),await readFile(`/proc/${pid}/${name}`),{mode:0o600});}catch{}}
  const lines=await Promise.all((await readdir(`/proc/${pid}/fd`)).map(async fd=>`${fd}: ${await readlink(`/proc/${pid}/fd/${fd}`).catch(e=>e.code)}`));await writeFile(join(path,'fd.txt'),lines.join('\n'),{mode:0o600});
 }
}else if(action==='cleanup'){
 const names=(await readdir(path).catch(()=>[])).filter(n=>/^fs-stall-[\dTZ-]+$/.test(n)).sort().reverse();for(const name of names.slice(5))await rm(join(path,name),{recursive:true,force:true});
}
