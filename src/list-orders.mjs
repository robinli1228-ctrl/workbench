import {mergeListOrder} from '../public/list-order.js';

const MAX_IDS=5000;
const clean=values=>Array.isArray(values)?[...new Set(values.filter(id=>typeof id==='string'&&id.length>0&&id.length<=1000))].slice(0,MAX_IDS):[];
const fail=message=>{throw Object.assign(new Error(message),{status:400});};

/**
 * The order the user dragged the sidebar lists into, one per list for every device: the group chats, the sessions, and each
 * project's roles. The workspace state carries only the stamp; a page reads the orders when its own stamp differs.
 */
export class ListOrders {
  constructor(db,{now=Date.now}={}) {this.db=db;this.now=now;this.latest=null;}
  /** The project a list belongs to, null for the two lists of the whole workspace, undefined for an unknown list. */
  projectOf(scope) {
    if(scope==='projects'||scope==='native-sessions')return null;
    const projectId=typeof scope==='string'&&scope.startsWith('roles:')?scope.slice(6):'';
    return projectId&&this.db.get('projects',projectId)?projectId:undefined;
  }
  stamp() {
    if(this.latest===null)this.latest=Math.max(0,...this.db.list('listOrders').map(order=>order.at));
    return this.latest;
  }
  read() {return {stamp:this.stamp(),orders:Object.fromEntries(this.db.list('listOrders').map(order=>[order.id,order.ids]))};}
  write(scope,projectId,ids) {
    const at=Math.max(this.now(),this.stamp()+1);
    this.db.put('listOrders',{id:scope,projectId,ids,at});this.latest=at;
  }
  /** One drag: what the page showed before and after it. Entries the page did not show keep their places. */
  move(input) {
    const scope=input?.scope,projectId=this.projectOf(scope),before=clean(input?.before),after=clean(input?.after);
    if(projectId===undefined)fail('Unknown list');
    if(!after.length||after.length!==before.length||after.some(id=>!before.includes(id)))fail('The new order must contain the same entries');
    this.write(scope,projectId,clean(mergeListOrder(this.db.get('listOrders',scope)?.ids||[],before,after)));
    return this.read();
  }
  /** The orders a computer kept in its browser before Home had any. An order Home already has stays. */
  seed(input) {
    for(const [scope,value] of Object.entries(input?.orders||{})){
      const projectId=this.projectOf(scope),ids=clean(value);
      if(projectId!==undefined&&ids.length&&!this.db.get('listOrders',scope))this.write(scope,projectId,ids);
    }
    return this.read();
  }
}
