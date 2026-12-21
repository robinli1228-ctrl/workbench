/**
 * A paste can give Edge a file backed by another app's private temporary directory.
 * Read it while handling the paste, after size checks, so fetch never needs to reopen that path.
 */
export async function readPastedFile(file){
  try{
    const bytes=await file.arrayBuffer();
    if(bytes.byteLength===file.size)return bytes;
  }catch{ /* Report local read failures separately from a failed network request. */ }
  throw new Error("The copied file could not be read. Copy it again, or save it locally and attach it.");
}

/** Pasted text over this many characters goes in as a text attachment, so the input box stays short. */
export const PASTE_TEXT_LIMIT=200;

/** Whether pasted text becomes an attachment: characters are counted (not UTF-16 units), surrounding blank space is not. */
export const pastesAsFile=text=>[...String(text||'').trim()].length>PASTE_TEXT_LIMIT;

/** The attachment's name: the first non-empty line, made safe for a file name, as Markdown so both chats can preview it. */
export function pastedTextName(text){
  const title=String(text||'').split(/\r\n|\r|\n/).find(line=>line.trim())||'Pasted text';
  const stem=[...title.replace(/^\s*#+\s*/,'').replace(/[\x00-\x1f/\\:*?"<>|]/g,'_').trim()].slice(0,48).join('').trim()||'Pasted text';
  return `${stem.replace(/\.(md|markdown|txt)$/i,'')}.md`;
}

/** Text attachments open as text: pasted text and any Markdown or plain-text file. */
export const isTextName=name=>/\.(md|markdown|txt)$/i.test(String(name||''));
