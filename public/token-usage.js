import { t, dateLocale, getLanguage } from './i18n.js';
import { desktopSettings } from './settings-page.js';
import { stateBlock } from './role-icons.js';
const TYPES=[
  {key:'inputTokens',label:'Input',color:'#0866ff'},
  {key:'outputTokens',label:'Output',color:'#00a8e8'},
  {key:'cacheCreationTokens',label:'Cache write',color:'#6645ed'},
  {key:'cacheReadTokens',label:'Cache read',color:'#29c9c0'}
];
const MODEL_COLORS=['#0866ff','#00a8e8','#6645ed','#29a39a','#ed8b23','#d95082','#57872e','#8359aa','#b96a32','#c44242'];
// Agents are told apart by model name; ccusage records which agents ran on a day but not their amounts.
const AGENTS=[
  {name:'Claude',color:'#d97757',match:/claude|opus|sonnet|haiku|fable/},
  {name:'Codex',color:'#10a37f',match:/^(gpt|o\d|codex)|codex/},
  {name:'Agy',color:'#6645ed',match:/gemini/},
  {name:'Grok',color:'#b07f00',match:/grok/}
];
const RUNTIME_AGENTS={claude:'Claude',codex:'Codex',agy:'Agy',grok:'Grok'},TOP_RANKS=8;
const OTHER_COLOR='#94a3b8',UNCLASSIFIED_COLOR='#cbd5e1',DEVICE_COLORS=['#475569','#a8b3c4','#64748b','#cbd5e1','#334155','#94a3b8'],TOP_MODELS=5;
const tokens=value=>Number.isFinite(Number(value))&&Number(value)>0?Number(value):0;
const sum=items=>items.reduce((total,item)=>total+item.value,0);

/** The agent behind a model name; usage without a model breakdown stays unclassified. */
export function agentOf(modelName){
  if(modelName==='Unclassified')return 'Unclassified';
  const name=String(modelName||'').toLowerCase().split('/').at(-1);
  return AGENTS.find(agent=>agent.match.test(name))?.name||'Other';
}

/** Combine selected devices by date and model; unknown historical shares keep an explicit remainder. */
function modelDays(devices){
  const days=new Map();
  for(const device of devices)for(const row of device.daily||[]){
    const day=days.get(row.date)||{date:row.date,totalTokens:0,values:new Map()},amount=tokens(row.totalTokens);day.totalTokens+=amount;
    const values=new Map();for(const item of row.modelBreakdowns||[]){if(item.modelName&&tokens(item.totalTokens))values.set(item.modelName,(values.get(item.modelName)||0)+tokens(item.totalTokens));}
    // A single recorded model is unambiguous; do not split a multi-model total without measured amounts.
    if(!values.size&&row.models?.length===1&&amount)values.set(row.models[0],amount);
    const measured=[...values.values()].reduce((sum,value)=>sum+value,0);
    if(measured>amount)values.clear();
    const remainder=amount-(measured>amount?0:measured);if(remainder)values.set('Unclassified',(values.get('Unclassified')||0)+remainder);
    for(const[name,value]of values)day.values.set(name,(day.values.get(name)||0)+value);
    days.set(row.date,day);
  }
  const totals=new Map();for(const day of days.values())for(const[name,value]of day.values)totals.set(name,(totals.get(name)||0)+value);
  const models=[...totals].sort(([a],[b])=>a==='Unclassified'?1:b==='Unclassified'?-1:a.localeCompare(b)).map(([modelName,totalTokens],index)=>({modelName,totalTokens,color:modelName==='Unclassified'?UNCLASSIFIED_COLOR:MODEL_COLORS[index]||`hsl(${index*137.508%360} 65% 45%)`}));
  return {models,days:[...days.values()].sort((a,b)=>a.date.localeCompare(b.date)).map(day=>({date:day.date,totalTokens:day.totalTokens,segments:models.filter(model=>day.values.has(model.modelName)).map(model=>({...model,value:day.values.get(model.modelName)}))}))};
}

export function usageChartModel(report){
  const devices=(report.devices||[]).map(device=>{
    const total=Number(device.total?.totalTokens||0);
    const unavailable=device.state?.status!=='ready'&&!device.daily?.some(row=>row.collectedAt);
    return {...device,unavailable,segments:TYPES.map(type=>({...type,value:Number(device.total?.[type.key]||0),percent:total?Math.round(Number(device.total?.[type.key]||0)/total*1000)/10:0}))};
  });
  const {days,models}=modelDays(devices);
  return {devices,models,partial:devices.some(device=>device.unavailable),days,dailyMax:Math.max(1,...days.map(day=>day.totalTokens)),totalTokens:Number(report.total?.totalTokens||0),total:report.total||{}};
}

/**
 * Shares for the two donuts: devices on the inner ring and agents summed across devices on the outer ring; the five largest
 * models keep their daily-chart colours and the rest fold into Other.
 */
export function usageShares(model){
  const devices=model.devices.map((device,index)=>({name:device.name,value:tokens(device.total?.totalTokens),color:DEVICE_COLORS[index%DEVICE_COLORS.length]}));
  const byAgent=new Map();for(const item of model.models){const name=agentOf(item.modelName);byAgent.set(name,(byAgent.get(name)||0)+item.totalTokens);}
  const agents=[...AGENTS.map(({name,color})=>({name,color})).filter(agent=>byAgent.get(agent.name)).map(agent=>({...agent,value:byAgent.get(agent.name)})).sort((a,b)=>b.value-a.value),
    ...[{name:'Other',color:OTHER_COLOR},{name:'Unclassified',color:UNCLASSIFIED_COLOR}].filter(agent=>byAgent.get(agent.name)).map(agent=>({...agent,value:byAgent.get(agent.name)}))];
  const named=model.models.filter(item=>item.modelName!=='Unclassified').map(item=>({name:item.modelName,value:item.totalTokens,color:item.color})).sort((a,b)=>b.value-a.value||a.name.localeCompare(b.name));
  // A single model past the fifth is shown by name; Other only folds two or more.
  const shown=named.length>TOP_MODELS+1?TOP_MODELS:named.length,rest=named.slice(shown),unclassified=model.models.find(item=>item.modelName==='Unclassified');
  const models=[...named.slice(0,shown),...(rest.length?[{name:'Other',count:rest.length,value:sum(rest),color:OTHER_COLOR}]:[]),...(unclassified?[{name:'Unclassified',value:unclassified.totalTokens,color:UNCLASSIFIED_COLOR}]:[])];
  return {devices,agents,models,modelCount:named.length};
}

/** The largest roles or chats by name, the rest folded into one row (a single leftover keeps its own row). */
export function usageRanks(items,top=TOP_RANKS){
  const list=Array.isArray(items)?items.filter(item=>tokens(item.totalTokens)):[];
  if(list.length<=top+1)return {rows:list,rest:null,total:list.reduce((sum,item)=>sum+tokens(item.totalTokens),0)};
  const rest=list.slice(top),fold={count:rest.length,runs:0,inputTokens:0,outputTokens:0,cacheCreationTokens:0,cacheReadTokens:0,totalTokens:0};
  for(const item of rest)for(const key of ['runs','inputTokens','outputTokens','cacheCreationTokens','cacheReadTokens','totalTokens'])fold[key]+=tokens(item[key]);
  return {rows:list.slice(0,top),rest:fold,total:list.reduce((sum,item)=>sum+tokens(item.totalTokens),0)};
}

export function refreshMessage(report){
  const failed=(report.devices||[]).filter(device=>device.state?.status!=='ready'&&device.state?.error);
  return failed.length?t('Collection incomplete: {v}', { v: failed.map(device=>t('{name}: {error}', { name: device.name, error: device.state.error })).join(t('; ')) }):'Collection complete; offline devices keep their history and will backfill when back online.';
}

const SVG='http://www.w3.org/2000/svg';
const svg=(tag,attrs={})=>{const node=document.createElementNS(SVG,tag);for(const[key,value]of Object.entries(attrs))node.setAttribute(key,value);return node;};
// One annulus segment in a 200x200 box, clockwise from 12 o'clock. Each edge is drawn as two half arcs through the midpoint,
// so a near-full or full ring never has start and end on one point (SVG drops such an arc) and needs no seam.
const arc=(inner,outer,from,to)=>{const at=(r,a)=>`${(100+r*Math.sin(a)).toFixed(2)} ${(100-r*Math.cos(a)).toFixed(2)}`,mid=(from+to)/2;
  return `M${at(outer,from)}A${outer} ${outer} 0 0 1 ${at(outer,mid)}A${outer} ${outer} 0 0 1 ${at(outer,to)}L${at(inner,to)}A${inner} ${inner} 0 0 0 ${at(inner,mid)}A${inner} ${inner} 0 0 0 ${at(inner,from)}Z`;};

/** The platform token page reads aggregated data only; charts load no third-party scripts. Every registered device is read. */
export function tokenUsageUI({api,getData,create}){
  const form=document.querySelector('#token-usage-form'),feedback=document.querySelector('#token-usage-feedback');
  let loaded=false,requestedFor='',report=null,statusDrawn='',chartLanguage='';
  // 等可见布局完成后定位最新日期；用户随后仍可自由向左查看历史。
  const showLatest=()=>requestAnimationFrame(()=>{const chart=document.querySelector('#token-usage-daily');chart.scrollLeft=chart.scrollWidth;});
  const format=value=>Number(value||0).toLocaleString(dateLocale());
  const compact=value=>new Intl.NumberFormat(dateLocale(),{notation:'compact',maximumFractionDigits:1}).format(Number(value||0));
  const percent=(value,total)=>`${total?(value/total*100).toFixed(1):'0.0'}%`;
  const date=value=>{const d=new Date();d.setDate(d.getDate()+value);return new Intl.DateTimeFormat('en-CA',{year:'numeric',month:'2-digit',day:'2-digit'}).format(d);};
  form.elements.from.value ||= date(-29);form.elements.to.value ||= date(0);
  const workers=()=>{const all=getData().workers||[],usage=all.filter(worker=>worker.capabilities?.tokenUsage===1);return usage.length?usage:all;};
  const nodeIds=()=>workers().map(worker=>worker.id);
  const periods=form.querySelector('.usage-periods');
  let filtered=false,loading=false;
  function rangeButtons(){
    periods.hidden=!desktopSettings.matches;
    if(periods.hidden)return;
    const today=date(0);
    for(const button of periods.children)button.setAttribute('aria-pressed',String(
      form.elements.to.value===today && form.elements.from.value===date(1-Number(button.dataset.days))));
  }
  periods.addEventListener('click',event=>{
    const button=event.target.closest('button[data-days]');
    if(!button||button.getAttribute('aria-pressed')==='true')return;
    form.elements.from.value=date(1-Number(button.dataset.days));form.elements.to.value=date(0);
    void load(false);
  });
  // Do not query Home on window resize while another page is open.
  function layout(){
    rangeButtons();
    if(filtered && !desktopSettings.matches && !loading)void load(false,nodeIds());
    else if(report){statusDrawn='';deviceStatus();}
  }
  // Online state follows the live device list; collection progress from the last report sits in the tooltip.
  function deviceStatus(){
    const host=document.querySelector('#token-usage-total .usage-total-devices');if(!host)return;
    const states=new Map((report?.devices||[]).map(device=>[device.id,device]));
    // State refreshes arrive often; redraw only when a device, its online state or its collection state changed.
    const devices=workers();
    const drawn=JSON.stringify([getLanguage(),desktopSettings.matches,...devices.map(worker=>[worker.id,worker.name,worker.online,states.get(worker.id)?.state])]);
    if(drawn===statusDrawn&&host.childElementCount)return;statusDrawn=drawn;
    const selectable=desktopSettings.matches && devices.length>1;
    host.replaceChildren(...devices.map(worker=>{
      const device=states.get(worker.id),item=create(selectable?'button':'span',`usage-device-status ${worker.online?'is-online':'is-offline'}`);
      item.append(create('i',''),create('span','',`${worker.name} ${worker.online?t('Online'):t('Offline')}`));
      item.title=device?.state?.status==='ready'?t('Collected through {lastCollectedDate}',{lastCollectedDate:device.state.lastCollectedDate}):device?.state?.error||t('Not collected yet');
      if(selectable){
        if(!device)item.removeAttribute('title');
        item.type='button';item.setAttribute('aria-pressed',String(Boolean(device)));
        item.disabled=Boolean(device)&&states.size===1;
        item.addEventListener('click',()=>{
          if(loading||!form.reportValidity())return;
          const selected=new Set(states.keys());
          if(device)selected.delete(worker.id);else selected.add(worker.id);
          void load(false,[...selected]);
        });
      }
      return item;
    }));
  }
  function donut(rings,center,sub,label){
    const chart=svg('svg',{viewBox:'0 0 200 200',class:'usage-donut',role:'img','aria-label':label});
    for(const{items,inner,outer}of rings){
      const total=sum(items),drawn=items.filter(item=>item.value>0);
      if(!total){chart.append(svg('circle',{cx:100,cy:100,r:(inner+outer)/2,class:'usage-donut-empty','stroke-width':outer-inner}));continue;}
      let from=0;
      for(const item of drawn){
        const to=from+item.value/total*Math.PI*2;
        // A lone segment is the whole ring and needs no white gap.
        const path=svg('path',{d:arc(inner,outer,from,to),fill:item.color,...(drawn.length>1?{class:'usage-donut-gap'}:{})});
        const title=svg('title');title.textContent=`${item.label} · ${format(item.value)} tokens (${percent(item.value,total)})`;path.append(title);chart.append(path);from=to;
      }
    }
    const main=svg('text',{x:100,y:sub?98:106,class:'usage-donut-value'});main.textContent=center;
    const small=svg('text',{x:100,y:119,class:'usage-donut-unit'});small.textContent=sub;chart.append(main,small);
    return chart;
  }
  function legend(groups){
    const list=create('div','usage-chart-legend');
    for(const group of groups){
      if(group.title)list.append(create('span','usage-chart-legend-title',group.title));
      const total=sum(group.items);
      for(const item of group.items){const row=create('span','usage-chart-legend-row'),swatch=create('i','');swatch.style.background=item.color;const name=create('span','usage-chart-legend-name',item.label);name.translate=false;row.append(swatch,name,create('em','',`${compact(item.value)} · ${percent(item.value,total)}`));row.title=`${format(item.value)} tokens`;list.append(row);}
    }
    return list;
  }
  // Roles and chats ranked by tokens: one bar per row against the largest, the share of the listed total beside it.
  function rankCard(title,items,{label,detail,otherLabel,ariaLabel}){
    const card=create('article','usage-chart-card usage-rank-card'),{rows,rest,total}=usageRanks(items);
    card.append(create('h4','',title));
    if(!rows.length){card.append(create('p','workspace-note','No role turns with usage in this range.'));return card;}
    const list=create('ol','usage-rank-list');list.setAttribute('aria-label',ariaLabel);
    const max=Math.max(...rows.map(item=>item.totalTokens),rest?.totalTokens||0,1);
    for(const item of [...rows,...(rest?[{...rest,other:true}]:[])]){
      const row=create('li','usage-rank-row'),name=create('span','usage-rank-name',item.other?otherLabel(item.count):label(item));
      // Role, project and chat names are the user's own words: the page translator must not turn "Tester" into Chinese.
      name.translate=false;
      const sub=item.other?'':detail(item);if(sub)name.append(create('small','',sub));
      const track=create('span','usage-rank-track'),bar=create('span','usage-rank-bar');bar.style.width=`${Math.max(1,item.totalTokens/max*100)}%`;track.append(bar);
      row.title=t('{name}: {total} tokens in {runs} turns. Input {input} · Output {output} · Cache write {write} · Cache read {read}',{name:item.other?otherLabel(item.count):label(item),total:format(item.totalTokens),runs:format(item.runs),input:format(item.inputTokens),output:format(item.outputTokens),write:format(item.cacheCreationTokens),read:format(item.cacheReadTokens)});
      row.append(name,create('span','usage-rank-value',`${compact(item.totalTokens)} · ${percent(item.totalTokens,total)}`),track);list.append(row);
    }
    card.append(list);return card;
  }
  function renderRanks(data){
    const host=document.querySelector('#token-usage-ranks'),note=document.querySelector('#token-usage-ranks-note');
    host.replaceChildren(
      rankCard(t('By role'),data.byRole||[],{label:item=>item.name,detail:item=>[item.projectName,RUNTIME_AGENTS[item.runtime]||item.runtime].filter(Boolean).join(' · '),otherLabel:n=>t('Other {n} roles',{n}),ariaLabel:t('Tokens by role')}),
      rankCard(t('By chat'),data.byChat||[],{label:item=>item.title||item.projectName,detail:item=>item.title&&item.title!==item.projectName?item.projectName:'',otherLabel:n=>t('Other {n} chats',{n}),ariaLabel:t('Tokens by chat')}));
    const measured=Number(data.runsMeasured||0),unmeasured=Number(data.runsUnmeasured||0);
    note.hidden=!measured&&!unmeasured;
    note.textContent=[t('Counted from {n} role turns in group chats, as each CLI reported them. Sessions-page chats and side questions are not included, so these sums can be lower than the total above.',{n:format(measured)}),unmeasured?t('{n} more turns reported no usage.',{n:format(unmeasured)}):''].filter(Boolean).join(' ');
  }
  function chartCard(title,chart,list){const card=create('article','usage-chart-card'),body=create('div','usage-chart-body');body.append(chart,list);card.append(create('h4','',title),body);return card;}
  function render(data){
    report=data;chartLanguage=getLanguage();
    rangeButtons();
    const model=usageChartModel(data),shares=usageShares(model),summary=document.querySelector('#token-usage-total');
    const value=create('div','usage-total-value');value.append(create('strong','',format(model.totalTokens)),create('span','usage-total-unit','tokens'));
    summary.replaceChildren(create('span','usage-total-label',model.partial?'Total usage of collected devices (partial)':filtered?'Total usage of selected devices':'Total usage of all devices'),create('small','',t('Input {v} · Output {v2} · Cache {v3}', { v: format(model.total.inputTokens), v2: format(model.total.outputTokens), v3: format(Number(model.total.cacheCreationTokens||0)+Number(model.total.cacheReadTokens||0)) })),value,create('div','usage-total-devices'));
    deviceStatus();
    const named=item=>({...item,label:item.name==='Other'&&item.count?t('Other ({n} models)',{n:item.count}):item.name==='Other'||item.name==='Unclassified'?t(item.name):item.name});
    const devices=shares.devices.map(named),agents=shares.agents.map(named),models=shares.models.map(named);
    document.querySelector('#token-usage-pies').replaceChildren(
      chartCard(t('Devices and agents'),donut([{items:devices,inner:56,outer:68},{items:agents,inner:76,outer:96}],compact(model.totalTokens),'tokens',t('Devices and agents')),legend([{title:t('Devices (inner ring)'),items:devices},{title:t('Agents (outer ring)'),items:agents}])),
      chartCard(t('Tokens by model'),donut([{items:models,inner:64,outer:96}],String(shares.modelCount),t('models in range'),t('Tokens by model')),legend([{items:models}])));
    const key=document.querySelector('#token-usage-device-key');key.replaceChildren(...model.models.map(item=>{const label=create('span','',t(item.modelName));label.style.setProperty('--legend-color',item.color);label.title=`${format(item.totalTokens)} tokens`;return label;}));
    const chart=document.querySelector('#token-usage-daily');chart.replaceChildren();
    document.querySelector('#token-usage-model-note')?.remove();
    document.querySelector('#token-usage-model-empty')?.remove();
    if(!model.models.length){const empty=stateBlock('chart','No usage in this date range.');empty.id='token-usage-model-empty';chart.before(empty);}
    if(model.models.some(item=>item.modelName==='Unclassified')){const note=create('p','workspace-note','Some usage has no model breakdown; historical snapshots can be updated by collecting this range again.');note.id='token-usage-model-note';chart.before(note);}
    for(const day of model.days){
      const group=create('div','usage-day'),bars=create('div','usage-bars'),stack=create('div','usage-stack');
      stack.style.height=`${day.totalTokens?Math.max(2,day.totalTokens/model.dailyMax*160):0}px`;stack.title=`${day.date} · ${format(day.totalTokens)} tokens`;
      for(const segment of day.segments){const bar=create('span','usage-bar');bar.style.height=`${segment.value/day.totalTokens*100}%`;bar.style.background=segment.color;bar.title=`${t(segment.modelName)} · ${day.date} · ${format(segment.value)} tokens`;bar.setAttribute('role','img');bar.setAttribute('aria-label',bar.title);stack.append(bar);}
      bars.append(stack);group.append(bars,create('time','',day.date.slice(5)));chart.append(group);
    }
    renderRanks(data);
    showLatest();
    return model;
  }
  let pending=0;
  /** A failure looks like one; a plain state is one quiet line. */
  const say=(text,failed=false)=>{feedback.hidden=false;feedback.textContent=text;feedback.classList.toggle('is-error',failed);};
  async function load(refresh,selection){
    const values=Object.fromEntries(new FormData(form)),all=nodeIds();
    // The same read returns the filtered totals, model stack and role/chat rankings. Only Refresh collects data.
    const ids=selection || (filtered && desktopSettings.matches && requestedFor===all.join(',') ? report.devices.map(d=>d.id) : all);
    if(!ids.length){say('No device to read',true);return;}
    // A collect also locks the dates, so a quicker read cannot replace its result; a read only locks the button.
    const ticket=++pending,locked=form.querySelectorAll(refresh?'button, input':'button');requestedFor=all.join(',');loading=true;
    form.querySelectorAll('button, input').forEach(control=>control.disabled=false);
    say(refresh?'Backfilling from online devices…':'Loading history…');locked.forEach(control=>control.disabled=true);
    try{
      const data=refresh?await api('/api/token-usage/refresh',{method:'POST',json:{from:values.from,to:values.to,nodeIds:ids}}):await api(`/api/token-usage?from=${encodeURIComponent(values.from)}&to=${encodeURIComponent(values.to)}&nodeIds=${encodeURIComponent(ids.join(','))}`);
      // A later query (a changed date while this one ran) wins.
      if(ticket!==pending)return;
      // A resize during an explicit collection must not cancel it or display a subset as a full report.
      if(!desktopSettings.matches&&ids.length<all.length)return load(false,all);
      filtered=ids.length<all.length;
      const model=render(data);say(refresh?refreshMessage(data):(model.partial?t('Loaded {from} to {to}; some devices not collected yet', { from: data.from, to: data.to }):t('Loaded {from} to {to}', { from: data.from, to: data.to })));loaded=true;
    }catch(error){if(ticket===pending)say(error.message,true);}finally{if(ticket===pending){loading=false;form.querySelectorAll('button, input').forEach(control=>control.disabled=false);}}
  }
  // Dates query on change; Enter in a date field does the same instead of reloading the page.
  form.addEventListener('submit',event=>{event.preventDefault();void load(false);});
  form.addEventListener('change',event=>{if(event.target.matches('input[type=date]')&&form.checkValidity())void load(false);});
  document.querySelector('#token-usage-refresh').addEventListener('click',()=>void load(true));
  // A device added or removed reloads the shown range (once per device set, even if that read fails); a language switch redraws
  // the charts from the last report; a device going on or offline only repaints its status.
  const devicesChanged=()=>{if(loaded&&nodeIds().join(',')!==requestedFor)void load(false);else if(report&&chartLanguage!==getLanguage())render(report);else deviceStatus();};
  return {refresh:devicesChanged,layout,show({resetScroll=false}={}){rangeButtons();if(!loaded||(filtered&&!desktopSettings.matches))void load(false);else{devicesChanged();if(resetScroll)showLatest();}}};
}
