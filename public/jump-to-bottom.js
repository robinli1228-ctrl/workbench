import {t} from './i18n.js';

const ARROW='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14"/><path d="m6 13 6 6 6-6"/></svg>';

/**
 * "Back to bottom": a round button at the bottom right of a chat's scroll area, shown once it is scrolled up by more than one
 * screen and gone again near the bottom. It sits in a stable ancestor (`host`) and follows the scroll area's own bottom and
 * right edges, so it stays just above the composer and its tray whatever their height, and survives the scroll area's
 * content being replaced. A click scrolls smoothly to the latest message.
 *
 * `follow()` opens a chat at its latest message and keeps it there while the content settles (history read from Home,
 * pictures and code blocks taking their size), until the reader scrolls up themselves: by wheel, touch, keys, the scroll
 * bar, or anything else that moves the view away from the bottom (a jump to a quoted message, find in page).
 */
export function attachJumpToBottom(scroller,host=scroller.parentElement) {
  if(!scroller||!host)return null;
  if(getComputedStyle(host).position==='static')host.style.position='relative';
  const button=document.createElement('button');button.type='button';button.className='jump-to-bottom';button.innerHTML=ARROW;
  const label=()=>{const text=t('Back to bottom');button.title=text;button.setAttribute('aria-label',text);};label();
  host.append(button);
  let frame=0;
  const place=()=>{frame=0;
    const shown=scroller.isConnected&&scroller.clientHeight>0&&scroller.scrollHeight-scroller.scrollTop-scroller.clientHeight>scroller.clientHeight;
    button.classList.toggle('is-shown',shown);button.tabIndex=shown?0:-1;button.setAttribute('aria-hidden',String(!shown));
    if(!shown)return;
    const box=host.getBoundingClientRect(),area=scroller.getBoundingClientRect();
    button.style.bottom=`${Math.max(0,box.bottom-area.bottom)+14}px`;button.style.right=`${Math.max(0,box.right-area.right)+16}px`;
  };
  const update=()=>{if(!frame)frame=requestAnimationFrame(place);};
  scroller.addEventListener('scroll',update,{passive:true});
  const sizes=new ResizeObserver(update);sizes.observe(scroller);sizes.observe(host);
  // New messages make the content taller without a scroll event.
  new MutationObserver(update).observe(scroller,{childList:true,subtree:true});
  button.addEventListener('click',()=>{scroller.scrollTo({top:scroller.scrollHeight,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});button.blur();});
  let following=false,pinnedTop=0;
  // A view moved up and away from the bottom since the last pin was moved by the reader (content that only grew never lowers
  // scrollTop and content that shrank leaves the view at the bottom).
  const away=()=>scroller.scrollTop<pinnedTop-2&&scroller.scrollHeight-scroller.scrollTop-scroller.clientHeight>2;
  const pin=()=>{if(!following)return;if(away()){following=false;return;}scroller.scrollTop=scroller.scrollHeight;pinnedTop=scroller.scrollTop;};
  // The scroll area itself (a question tray or a phone keyboard taking room) and its direct children are watched for size;
  // children replaced show in the mutation observer below.
  const contents=new ResizeObserver(pin),watched=new Set();contents.observe(scroller);
  const watch=()=>{for(const child of scroller.children)if(!watched.has(child)){watched.add(child);contents.observe(child);}
    for(const child of watched)if(child.parentElement!==scroller){watched.delete(child);contents.unobserve(child);}};
  new MutationObserver(watch).observe(scroller,{childList:true});watch();
  const release=()=>{following=false;};
  let touchY=null;
  scroller.addEventListener('wheel',event=>{if(event.deltaY<0&&!event.ctrlKey)release();},{passive:true});
  scroller.addEventListener('touchstart',event=>{touchY=event.touches[0]?.clientY??null;},{passive:true});
  scroller.addEventListener('touchmove',event=>{const y=event.touches[0]?.clientY;if(touchY!==null&&y>touchY+4)release();},{passive:true});
  scroller.addEventListener('pointerdown',event=>{if(event.target===scroller)release();});
  // Keys scroll the chat while the focus is in it or on the page itself (after a click on message text); typing does not count.
  document.addEventListener('keydown',event=>{
    if(!following||event.target.closest?.('input,textarea,select,[contenteditable]'))return;
    if(event.target!==document.body&&!scroller.contains(event.target))return;
    if(['PageUp','ArrowUp','Home'].includes(event.key)||event.key===' '&&event.shiftKey)release();
  });
  scroller.addEventListener('scroll',()=>{if(!following)return;
    if(scroller.scrollHeight-scroller.scrollTop-scroller.clientHeight<=2)pinnedTop=scroller.scrollTop;else if(away())release();},{passive:true});
  // The page draws the new chat or session next and puts it at its bottom itself, so the old content's bottom is no measure
  // of a reader having moved: nothing counts as moved away until the next pin or a scroll that reaches the bottom.
  const follow=()=>{following=true;scroller.scrollTop=scroller.scrollHeight;pinnedTop=0;update();};
  return {update,label,follow,release,following:()=>following};
}
