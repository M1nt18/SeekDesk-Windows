import {memo,useMemo} from 'react';
import type {PrivateMessage} from '../../shared/parity';
import {renderMarkdown} from '../markdown';

export const DirectMessageBody = memo(function DirectMessageBody({message,onNavigate}:{message:Pick<PrivateMessage,'text'|'markdown'>;onNavigate?:(url:string)=>void}) {
  const html=useMemo(()=>message.markdown?renderMarkdown(message.text):'',[message.markdown,message.text]);
  if(!message.markdown)return <div className="private-message-text" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{message.text}</div>;
  return <div className="prose private-message-markdown" onClick={event=>{const link=(event.target as HTMLElement).closest('a[href]');if(link){event.preventDefault();const raw=link.getAttribute('href')||'';let url=raw;try{url=new URL(raw,'https://www.nodeseek.com/').href;}catch{}if(onNavigate)onNavigate(url);else void window.seekdesk.openExternal(url);}}} dangerouslySetInnerHTML={{__html:html}}/>;
});
