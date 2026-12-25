// A separate event loop is needed once process.exit() is blocked in libuv's thread join.
import {writeSync} from 'node:fs';

const worker=Number(process.argv[2]);
const stillParent=()=>worker>1&&process.ppid===worker;
if(process.platform!=='win32'&&stillParent()){
  // A normal exit reparents us. Never follow a service name or a recycled PID.
  const deadline=setTimeout(()=>{
    clearInterval(reap);
    if(!stillParent())return;
    try{
      process.kill(worker,'SIGKILL');
      writeSync(2,JSON.stringify({event:'worker_exit_timeout',pid:worker,signal:'SIGKILL'})+'\n');
    }catch(error){
      if(error.code!=='ESRCH')writeSync(2,JSON.stringify({event:'worker_exit_guard_failed',pid:worker,code:error.code})+'\n');
    }
  },20000);
  const reap=setInterval(()=>{
    if(!stillParent()){clearTimeout(deadline);clearInterval(reap);}
  },250);
}
