/** Match actual role names with the same textual boundaries used by chat routing; ordinary email addresses stay plain. */
export function roleMentionRanges(text,names,aliases=null) {
  const known=new Set(names),ranges=[];
  for(const m of text.matchAll(/(^|[\s,.!?;:(\u3001\uFF0C\u3002\uFF01\uFF1F\uFF1B\uFF1A\uFF08])@([\p{L}\p{N}_-]+)/gu)){
    if(known.has(m[2])||aliases?.test(m[2])){const start=m.index+m[1].length;ranges.push({start,end:start+m[2].length+1,name:m[2]});}
  }
  return ranges;
}

/** Any edit intersecting part of a role consumes the whole label, including partial selections and word deletion. */
export function mentionEditRange(text,ranges,start,end,type) {
  let from=start,to=end;
  if(start===end&&type.startsWith('delete')){
    if(/Backward$/.test(type))from=type==='deleteWordBackward'?(text.slice(0,start).match(/\S+\s*$/)?.index??Math.max(0,start-1)):Math.max(0,start-1);
    else if(/Forward$/.test(type))to=type==='deleteWordForward'?start+(text.slice(start).match(/^\s*\S+/)?.[0].length??1):Math.min(text.length,start+1);
  }
  for(const r of ranges){
    // Consuming a boundary separator must not join a role name to adjacent prose and turn it into a partial plain word.
    const separator=from<to&&/^\s+$/.test(text.slice(from,to))&&(from===r.end||to===r.start);
    if(separator||from<r.end&&to>r.start||from===to&&from>r.start&&from<r.end){from=Math.min(from,r.start);to=Math.max(to,r.end);}
  }
  return {start:from,end:to,atomic:ranges.some(r=>from<=r.start&&to>=r.end)&&(from!==start||to!==end)};
}

/** Keep the native textarea's plaintext, selection, IME and submission contract; a noninteractive mirror colors role labels. */
export function createMentionInput(input,getNames) {
  const wrapper=document.createElement('div'),mirror=document.createElement('div');wrapper.className='mention-input';mirror.className='mention-input-mirror';
  mirror.setAttribute('aria-hidden','true');mirror.translate=false;input.before(wrapper);wrapper.append(mirror,input);
  const noNames=[];
  let composing=false,mutating=false,snapshot=null,rangeText,rangeNames=noNames,tokens=[],paintedText,paintedTokens,scrollFrame=0;
  const native=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),'value');
  function ranges() {
    const text=input.value,names=text.includes('@')?getNames():noNames;
    const namesChanged=names!==rangeNames&&(names.length!==rangeNames.length||names.some((name,i)=>name!==rangeNames[i]));
    if(text!==rangeText||namesChanged){
      rangeText=text;tokens=names.length?roleMentionRanges(text,names):[];
    }
    rangeNames=names;
    return tokens;
  }
  function syncScroll() { mirror.scrollTop=input.scrollTop;mirror.scrollLeft=input.scrollLeft; }
  function scheduleScroll() { if(!scrollFrame)scrollFrame=requestAnimationFrame(()=>{scrollFrame=0;syncScroll();}); }
  function showHighlight(show) {
    if(mirror.hidden===!show)return;
    input.classList.toggle('has-role-mentions',show);mirror.hidden=!show;
  }
  function syncLayout() {
    const style=getComputedStyle(input);
    for(const property of ['font','lineHeight','letterSpacing','textAlign','direction','padding','borderWidth','boxSizing','tabSize','wordBreak','overflowWrap','whiteSpace'])mirror.style[property]=style[property];
    syncScroll();
  }
  function refresh() {
    if(composing||mutating)return;
    const text=input.value,next=ranges();
    if(paintedText!==text||paintedTokens!==next){
      paintedText=text;paintedTokens=next;
      if(next.length){
        const fragment=document.createDocumentFragment();let offset=0;
        for(const token of next){fragment.append(document.createTextNode(text.slice(offset,token.start)));const tag=document.createElement('span');tag.className='role-mention-token';tag.textContent=text.slice(token.start,token.end);fragment.append(tag);offset=token.end;}
        fragment.append(document.createTextNode(text.slice(offset)+'\u200b'));mirror.replaceChildren(fragment);
      }else if(mirror.hasChildNodes())mirror.replaceChildren();
    }
    showHighlight(next.length>0);
    if(next.length)scheduleScroll();
  }
  function expandSelection() {
    const r=mentionEditRange(input.value,ranges(),input.selectionStart,input.selectionEnd,'insertReplacementText');
    if(r.atomic)input.setSelectionRange(r.start,r.end);
  }
  function replace(start,end,text) {
    mutating=true;input.setSelectionRange(start,end);
    // The native edit command retains the browser undo entry; setRangeText is a fallback for engines without it.
    let applied=false;
    try{applied=document.execCommand(text?'insertText':'delete',false,text);}catch{}
    if(!applied){input.setRangeText(text,start,end,'end');input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:text?'insertText':'deleteContentBackward',data:text||null}));}
    mutating=false;refresh();
  }
  input.addEventListener('beforeinput',event=>{
    if(mutating||composing||event.isComposing||/^history/.test(event.inputType))return;
    const text=input.value,tokens=ranges(),start=input.selectionStart,end=input.selectionEnd;
    if(!tokens.length){snapshot=null;return;}
    const r=mentionEditRange(text,tokens,start,end,event.inputType);snapshot=r.atomic||start===end&&event.inputType.startsWith('delete')?{text,tokens}:null;
    if(!r.atomic)return;
    const inserted=event.inputType.startsWith('delete')?'':event.data??event.dataTransfer?.getData('text/plain');
    if(event.cancelable&&inserted!==undefined&&inserted!==null){event.preventDefault();event.stopImmediatePropagation();snapshot=null;replace(r.start,r.end,inserted);}
    else input.setSelectionRange(r.start,r.end);
  },{capture:true});
  input.addEventListener('input',event=>{
    // Some mobile edits cannot be cancelled. Repair only the edited role range before the draft handler observes it.
    const before=snapshot;snapshot=null;
    if(before&&!mutating&&!composing&&!event.isComposing&&!/^history/.test(event.inputType||'')){
      const value=input.value;let left=0,right=0;
      while(left<before.text.length&&left<value.length&&before.text[left]===value[left])left++;
      while(right<before.text.length-left&&right<value.length-left&&before.text.at(-right-1)===value.at(-right-1))right++;
      const end=before.text.length-right,r=mentionEditRange(before.text,before.tokens,left,end,'insertReplacementText');
      if(r.atomic){const inserted=value.slice(left,value.length-right);native.set.call(input,before.text.slice(0,r.start)+inserted+before.text.slice(r.end));input.setSelectionRange(r.start+inserted.length,r.start+inserted.length);}
    }
    if(!event.isComposing)refresh();
  },{capture:true});
  for(const type of ['cut','paste','drop','dragstart'])input.addEventListener(type,expandSelection,{capture:true});
  input.addEventListener('compositionstart',()=>{expandSelection();snapshot=null;composing=true;showHighlight(false);});
  // The final input may follow compositionend. It paints once, or this frame paints if no final input arrives.
  input.addEventListener('compositionend',()=>{composing=false;requestAnimationFrame(refresh);});
  input.addEventListener('scroll',syncScroll);
  input.addEventListener('keydown',event=>{
    if((event.key!=='ArrowLeft'&&event.key!=='ArrowRight')||composing||event.isComposing||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||input.selectionStart!==input.selectionEnd)return;
    const caret=input.selectionStart,token=ranges().find(r=>event.key==='ArrowLeft'?caret>r.start&&caret<=r.end:event.key==='ArrowRight'&&caret>=r.start&&caret<r.end);
    if(token){event.preventDefault();const at=event.key==='ArrowLeft'?token.start:token.end;input.setSelectionRange(at,at);}
  },{capture:true});
  // Callers clear or restore the draft by assigning value (send, draft switch, reply prefix), which fires no input event.
  // Synchronize programmatic changes immediately, even though the browser fires no input event.
  if(native?.set)Object.defineProperty(input,'value',{configurable:true,enumerable:native.enumerable,get(){return native.get.call(this);},set(value){native.set.call(this,value);refresh();}});
  let layoutWidth;
  const observer=new ResizeObserver(([entry])=>{
    if(entry.contentRect.width!==layoutWidth){layoutWidth=entry.contentRect.width;syncLayout();}
    else scheduleScroll();
  });
  observer.observe(input);refresh();return {refresh};
}
