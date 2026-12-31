import {errorMessage} from './components/shared-ui';
import {useModalLayer,isTopModal} from './useModalLayer';
import {createElement,memo,useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import type {CSSProperties,ReactNode} from 'react';
import type {ReaderImage} from '../shared/parity';
import {createPortal} from 'react-dom';
import DOMPurify from 'dompurify';
import {Copy,Check,Maximize2,Minus,Plus,X,ChevronLeft,ChevronRight,ExternalLink,RotateCcw,Download,Image as ImageIcon} from 'lucide-react';
import {parseAnsi} from './ansi';
export {parseAnsi} from './ansi';
import './reader-content.css';

export interface ReaderContentProps {html:string;onNavigate?:(url:string)=>void;nqScale?:number;tqScale?:number;onReportScale?:(kind:'nq'|'tq',value:number)=>void}
export function ReaderContent({html,onNavigate,nqScale=100,tqScale=100,onReportScale}:ReaderContentProps) {
  // The wrapper receives every parent update. Keep callbacks current while the
  // expensive document body can still skip unrelated renders such as typing.
  const callbacks=useRef({onNavigate,onReportScale});
  useLayoutEffect(()=>{callbacks.current={onNavigate,onReportScale};},[onNavigate,onReportScale]);
  const navigate=useCallback((url:string)=>{const handler=callbacks.current.onNavigate;return handler?handler(url):window.seekdesk.openExternal(url);},[]);
  const reportScale=useCallback((kind:'nq'|'tq',value:number)=>callbacks.current.onReportScale?.(kind,value),[]);
  return <ReaderContentBody html={html} nqScale={nqScale} tqScale={tqScale} onNavigate={navigate} onReportScale={reportScale}/>;
}
function CopyButton({value,label='复制'}:{value:string;label?:string}){const [copied,setCopied]=useState(false),[error,setError]=useState('');return <button type="button" title={error||label} onClick={()=>{window.seekdesk.copyText(value).then(()=>{setCopied(true);setError('');setTimeout(()=>setCopied(false),1800);}).catch(error=>setError(errorMessage(error)));}}>{copied?<Check size={14}/>:<Copy size={14}/>}<span>{error|| (copied?'已复制':label)}</span></button>;}
function ScaleControls({kind,value,onChange}:{kind:'nq'|'tq';value:number;onChange:(value:number)=>void}){const min=kind==='nq'?25:50,values=[...new Set([25,50,75,100,125,150,175,200,value])].filter(n=>n>=min&&n<=200).sort((a,b)=>a-b);return <div className="report-scale-controls"><button type="button" aria-label="缩小报告比例" disabled={value<=min} onClick={()=>onChange(Math.max(min,value-25))}><Minus size={13}/></button><select aria-label={kind==='nq'?'NQ 报告宽度':'TQ 报告大小'} value={value} onChange={event=>onChange(Number(event.target.value))}>{values.map(n=><option key={n} value={n}>{n}%</option>)}</select><button type="button" aria-label="放大报告比例" disabled={value>=200} onClick={()=>onChange(Math.min(200,value+25))}><Plus size={13}/></button><button type="button" aria-label="恢复报告默认大小" title="恢复默认大小，100%" onClick={()=>onChange(100)}><RotateCcw size={13}/></button></div>;}
function ScaledContent({kind,percentage,children}:{kind:'nq'|'tq';percentage:number;children:ReactNode}){
  const viewport=useRef<HTMLDivElement>(null),child=useRef<HTMLDivElement>(null),[size,setSize]=useState({width:640,height:20,scale:1});
  useLayoutEffect(()=>{const parent=viewport.current,node=child.current;if(!parent||!node)return;
    const measure=()=>{const width=Math.max(1,node.scrollWidth),height=Math.max(1,node.scrollHeight),available=Math.max(1,parent.clientWidth),fit=kind==='nq'?Math.min(640,available)/width:Math.min(Math.min(1,available/width,Math.max(160,Math.min(440,window.innerHeight*.55))/height)*1.75,available/width),scale=fit*Math.min(200,Math.max(kind==='nq'?25:50,percentage))/100;setSize(previous=>Math.abs(previous.width-width)+Math.abs(previous.height-height)+Math.abs(previous.scale-scale)<.01?previous:{width,height,scale});};
    const observer=new ResizeObserver(measure);observer.observe(parent);observer.observe(node);measure();return()=>observer.disconnect();
  },[kind,percentage,children]);
  return <div className="report-scale-viewport" ref={viewport}><div className="report-scale-bounds" style={{width:size.width*size.scale,height:size.height*size.scale}}><div className="report-scale-content" ref={child} style={{transform:'scale('+size.scale+')'}}>{children}</div></div></div>;
}
function ReportModal({title,children,onClose}:{title:string;children:ReactNode;onClose:()=>void}){
  const panel=useRef<HTMLElement>(null);useModalLayer(panel,onClose);
  return createPortal(<div className="report-overlay" role="presentation" onMouseDown={event=>{if(event.target===event.currentTarget)onClose();}}><section ref={panel} tabIndex={-1} className="report-modal" role="dialog" aria-modal="true" aria-label={title}><header><strong>{title}</strong><button type="button" onClick={onClose} aria-label="关闭"><X size={20}/></button></header><div>{children}</div></section></div>,document.body);
}
function CodePanel({node,terminal,scale,onScale}:{node:HTMLElement;terminal:boolean;scale:number;onScale:(value:number)=>void}){
  const [expanded,setExpanded]=useState(false),[fontSize,setFontSize]=useState(14),raw=node.textContent||'',spans=useMemo(()=>parseAnsi(raw),[raw]),plain=terminal?spans.map(row=>row.text).join(''):raw;
  const colored=node.querySelector('.seekdesk-terminal-span');
  const body=<pre className={terminal?'reader-terminal':'reader-code'} style={{fontSize:terminal?12.5:undefined}}>{terminal?(colored?[...node.childNodes].map((row,index)=>{if(row.nodeType===Node.TEXT_NODE)return row.textContent;const el=row as HTMLElement;return <span key={index} style={{color:el.style.color,backgroundColor:el.style.backgroundColor,fontWeight:el.style.fontWeight}}>{el.textContent}</span>;}):spans.map((span,index)=><span key={index} style={{color:span.foreground,backgroundColor:span.background,fontWeight:span.bold?700:undefined}}>{span.text}</span>)):raw}</pre>;
  return <section className={'reader-code-panel'+(terminal?' terminal-panel':'')}><header><strong>{terminal?'测评终端':node.querySelector('code')?.className.replace(/^language-/,'')||'代码'}</strong>{terminal&&<ScaleControls kind="nq" value={scale} onChange={onScale}/>}<button type="button" onClick={()=>setExpanded(true)}><Maximize2 size={14}/><span>{terminal?'放大报告':'展开代码'}</span></button><CopyButton value={plain} label={terminal?'复制报告':'复制代码'}/></header>{terminal?<ScaledContent kind="nq" percentage={scale}>{body}</ScaledContent>:body}
    {expanded&&<ReportModal title={terminal?'测评终端':'代码'} onClose={()=>setExpanded(false)}><div className="report-modal-tools"><label>字号 <input type="range" min={10} max={28} value={fontSize} onChange={event=>setFontSize(Number(event.target.value))}/>{fontSize}px</label><CopyButton value={plain}/></div><div className="report-expanded-code" style={{fontSize}}>{terminal?createElement('pre',{className:'reader-terminal'},colored?body.props.children:spans.map((span,index)=><span key={index} style={{color:span.foreground,backgroundColor:span.background,fontWeight:span.bold?700:undefined}}>{span.text}</span>)):<pre>{raw}</pre>}</div></ReportModal>}
  </section>;
}
function LazyReaderImage({url,alt,onClick}:{url:string;alt:string;onClick:()=>void}){
  const target=useRef<HTMLSpanElement>(null),hasImage=useRef(false),restoring=useRef(false),[image,setImage]=useState<ReaderImage>(),[error,setError]=useState(''),[visible,setVisible]=useState(false),[attempt,setAttempt]=useState(0),[reserved,setReserved]=useState<{width:number;height:number}>();
  useEffect(()=>{const node=target.current;if(!node)return;const hide=()=>{if(hasImage.current&&node.offsetWidth>0&&node.offsetHeight>0)setReserved({width:node.offsetWidth,height:node.offsetHeight});hasImage.current=false;setImage(undefined);setVisible(false);};const restore=()=>{restoring.current=true;setVisible(true);};node.addEventListener('seekdesk-image-restore',restore);if(node.dataset.restoreRequested==='1')restore();
    const observer=new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting))setVisible(true);else if(!restoring.current)hide();},{root:node.closest('.reader-scroll'),rootMargin:'400px'});observer.observe(node);return()=>{observer.disconnect();node.removeEventListener('seekdesk-image-restore',restore);};},[]);
  useEffect(()=>{if(!visible)return;let disposed=false;const ticket=crypto.randomUUID();setError('');window.seekdesk.loadReaderImage(url,1200,attempt>0,ticket).then(result=>{if(!disposed){hasImage.current=true;setImage(result);requestAnimationFrame(()=>{if(disposed)return;restoring.current=false;const node=target.current,rect=node?.getBoundingClientRect();const rootRect=node?.closest('.reader-scroll')?.getBoundingClientRect();const topBound=rootRect?rootRect.top-400:-400,bottomBound=rootRect?rootRect.bottom+400:innerHeight+400;if(node&&rect&&(rect.bottom<topBound||rect.top>bottomBound)){if(node.offsetWidth>0&&node.offsetHeight>0)setReserved({width:node.offsetWidth,height:node.offsetHeight});hasImage.current=false;setImage(undefined);setVisible(false);}});}}).catch(error=>{if(!disposed&&error?.name!=='AbortError'){restoring.current=false;setError(errorMessage(error));}});return()=>{disposed=true;void window.seekdesk.cancelReaderImage?.(ticket).catch(()=>{});};},[url,visible,attempt]);
  const reserve=reserved&&!image?{width:target.current?.closest('.report-scale-content')?reserved.width:'min(100%, '+reserved.width+'px)',aspectRatio:reserved.width+' / '+reserved.height}:undefined;
  return <span ref={target} data-reader-image={url} className="reader-image-frame" style={reserve}>{image?<><button type="button" className="reader-image-open" aria-label={alt+'，查看大图'} onClick={event=>{event.preventDefault();event.stopPropagation();onClick();}}><img src={image.data} alt={alt} title="点击查看大图" className="reader-image" width={image.width} height={image.height}/></button>{image.reduced&&<button type="button" className="reader-original-link" onClick={onClick}>查看原图 · {image.originalWidth} × {image.originalHeight}</button>}</>:<span className="reader-image-placeholder" style={reserved?{width:'100%',height:'100%',minWidth:0,minHeight:0}:undefined}><ImageIcon size={23}/><span>{error||(visible?'正在加载图片…':'滚动到此处加载图片')}</span>{error&&<button type="button" onClick={()=>{setVisible(true);setAttempt(value=>value+1);}}>重试</button>}<button type="button" onClick={onClick}>查看大图</button></span>}</span>;
}
function ImageGallery({images,index,onIndex,onClose}:{images:{url:string;alt:string}[];index:number;onIndex:(value:number)=>void;onClose:()=>void}){
  const panel=useRef<HTMLDivElement>(null);useModalLayer(panel,onClose);
  const originalRequest=useRef<HTMLImageElement|null>(null);
  useEffect(()=>()=>{originalRequest.current=null;},[]);
  const [originalPhase,setOriginalPhase]=useState<'idle'|'loading'|'ready'|'failed'>('idle'),[previewRevision,setPreviewRevision]=useState(0),[feedback,setFeedback]=useState('');
  const [zoom,setZoom]=useState(1),[rotation,setRotation]=useState(0),[error,setError]=useState(''),[image,setImage]=useState<ReaderImage>(),[original,setOriginal]=useState(false),[natural,setNatural]=useState({width:1,height:1}),[viewport,setViewport]=useState({width:900,height:600}),stage=useRef<HTMLDivElement>(null),item=images[index];
  useEffect(()=>{setImage(undefined);setZoom(1);setRotation(0);setError('');setFeedback('');setOriginal(false);setOriginalPhase('idle');originalRequest.current=null;let disposed=false;const ticket=crypto.randomUUID();window.seekdesk.loadReaderImage(images[index].url,2400,previewRevision>0,ticket).then(result=>{if(!disposed)setImage(result);}).catch(error=>{if(!disposed)setError(errorMessage(error));});return()=>{disposed=true;void window.seekdesk.cancelReaderImage?.(ticket).catch(()=>{});};},[index,images,previewRevision]);
  useLayoutEffect(()=>{const node=stage.current;if(!node)return;const observer=new ResizeObserver(()=>setViewport({width:node.clientWidth-50,height:node.clientHeight-50}));observer.observe(node);return()=>observer.disconnect();},[]);
  useEffect(()=>{
    const node=stage.current;if(!node)return;
    const onWheel=(event:WheelEvent)=>{if(event.ctrlKey){event.preventDefault();setZoom(value=>Math.max(.1,Math.min(16,value+(event.deltaY<0?.1:-.1))));}};
    node.addEventListener('wheel',onWheel,{passive:false});
    return()=>node.removeEventListener('wheel',onWheel);
  },[item]);
  useEffect(()=>{const key=(event:globalThis.KeyboardEvent)=>{if(!isTopModal(panel.current))return;if(event.key==='ArrowRight')onIndex((index+1)%images.length);else if(event.key==='ArrowLeft')onIndex((index+images.length-1)%images.length);};document.addEventListener('keydown',key,true);return()=>document.removeEventListener('keydown',key,true);},[index,images.length,onIndex]);
  const loadOriginal=()=>{if(!item||originalPhase==='loading')return;setOriginalPhase('loading');setError('');const pending=new window.Image();originalRequest.current=pending;pending.referrerPolicy='no-referrer';pending.onload=()=>{void pending.decode().then(()=>{if(originalRequest.current!==pending)return;setNatural({width:pending.naturalWidth,height:pending.naturalHeight});setOriginal(true);setZoom(1);setOriginalPhase('ready');},()=>{if(originalRequest.current===pending){setOriginalPhase('failed');setError('原图解码失败，仍保留预览，可重试');}});};pending.onerror=()=>{if(originalRequest.current===pending){setOriginalPhase('failed');setError('原图加载失败，仍保留预览，可重试');}};pending.src=item.url;};

  if(!item)return null;
  const imageAPI=window.seekdesk as typeof window.seekdesk&{saveImage?:(url:string)=>Promise<void>;copyImage?:(url:string)=>Promise<void>};
  const rotated=rotation%180!==0,fit=Math.min(1,viewport.width/(rotated?natural.height:natural.width),viewport.height/(rotated?natural.width:natural.height)),factor=fit*zoom,width=natural.width*factor,height=natural.height*factor;
  return createPortal(<div ref={panel} tabIndex={-1} className="image-gallery" role="dialog" aria-modal="true" aria-label="帖子图片查看器"><header><span><ImageIcon size={17}/>{index+1} / {images.length}　{item.alt}</span><div><button type="button" onClick={()=>setZoom(Math.max(.1,zoom-.25))} aria-label="缩小图片"><Minus size={18}/></button><span>{Math.round(factor*100)}%</span><button type="button" onClick={()=>setZoom(Math.min(16,zoom+.25))} aria-label="放大图片"><Plus size={18}/></button><button type="button" onClick={()=>setZoom(1)}>自适应</button><button type="button" disabled={originalPhase==='loading'} onClick={loadOriginal}>{originalPhase==='loading'?'原图加载中…':originalPhase==='ready'?'原图已加载':originalPhase==='failed'?'重试原图':'加载原图'}</button><button type="button" onClick={()=>setPreviewRevision(value=>value+1)}>刷新预览</button><button type="button" onClick={()=>setZoom(1/Math.max(.001,fit))}>实际尺寸</button><button type="button" onClick={()=>setRotation(rotation+90)} aria-label="旋转图片"><RotateCcw size={17}/></button><CopyButton value={item.url} label="复制链接"/>{imageAPI.copyImage&&<button type="button" onClick={()=>{setFeedback('');void imageAPI.copyImage!(item.url).then(()=>setFeedback('图片已复制')).catch(error=>setError(errorMessage(error)));}}><Copy size={16}/>复制图片</button>}{imageAPI.saveImage&&<button type="button" onClick={()=>{setFeedback('');void imageAPI.saveImage!(item.url).then(()=>setFeedback('图片已保存')).catch(error=>setError(errorMessage(error)));}}><Download size={16}/>保存图片</button>}<button type="button" onClick={()=>window.seekdesk.openExternal(item.url).catch(error=>setError(errorMessage(error)))} title="在浏览器打开原图"><ExternalLink size={17}/></button><button type="button" onClick={onClose} aria-label="关闭图片查看器"><X size={23}/></button></div></header><div className="gallery-stage" ref={stage}>{original||image?<div className="gallery-image-bounds" style={{width:rotated?height:width,height:rotated?width:height}}><img src={original?item.url:image!.data} alt={item.alt} style={{width,height,transform:'translate(-50%,-50%) rotate('+rotation+'deg)'}} draggable={false} onLoad={event=>{const node=event.currentTarget;setNatural({width:node.naturalWidth,height:node.naturalHeight});}} onError={()=>setError('图片加载失败，可打开原图重试')}/></div>:<span>{error||'正在加载图片…'}</span>}</div>{images.length>1&&<><button type="button" className="gallery-previous" aria-label="上一张图片" onClick={()=>onIndex((index+images.length-1)%images.length)}><ChevronLeft size={30}/></button><button type="button" className="gallery-next" aria-label="下一张图片" onClick={()=>onIndex((index+1)%images.length)}><ChevronRight size={30}/></button></>}{(error||feedback)&&<div className={error?'gallery-error':'gallery-feedback'} role="status">{error||feedback}</div>}</div>,document.body);
}
function Tabs({node,render,scale,onScale}:{node:HTMLElement;render:(nodes:NodeListOf<ChildNode>|ChildNode[],prefix:string,report?:'nq'|'tq')=>ReactNode;scale:(kind:'nq'|'tq')=>number;onScale:(kind:'nq'|'tq',value:number)=>void}){
  const labels=[...node.children].filter(row=>row.matches('.nsk-magic-tab-title')),tabs=labels.flatMap(row=>row.nextElementSibling?.matches('.nsk-magic-tab-body')?[{label:row.textContent?.trim()||'报告',pane:row.nextElementSibling}]:[]),[active,setActive]=useState(0);
  const kind=node.querySelector('.seekdesk-terminal')||tabs.some(tab=>/基本信息|IP质量|网络质量|回程路由|NodeQuality|\bNQ\b/i.test(tab.label))?'nq':tabs.some(tab=>/回程|路由|测速|互联|质量|IPv[46]|TCP|UDP/i.test(tab.label))?'tq':undefined;
  if(!tabs.length)return render([...node.childNodes],'fallback');
  return <section className="reader-report-tabs"><div className="report-tab-head" role="tablist">{tabs.map((tab,index)=><button type="button" role="tab" key={index} aria-selected={active===index} onClick={()=>setActive(index)}>{tab.label}</button>)}{kind&&<ScaleControls kind={kind} value={scale(kind)} onChange={value=>onScale(kind,value)}/>}<CopyButton value={tabs.map(tab=>tab.label+'\n'+parseAnsi(tab.pane.textContent||'').map(span=>span.text).join('')).join('\n\n')} label="复制报告"/></div><div className="report-tab-pane" role="tabpanel" aria-label={tabs[Math.min(active,tabs.length-1)].label}>{render(tabs[Math.min(active,tabs.length-1)].pane.childNodes,'tab-'+active,kind)}</div></section>;
}
const ReaderContentBody = memo(function ReaderContentBody({html,onNavigate,nqScale=100,tqScale=100,onReportScale}:ReaderContentProps){
  const [localScale,setLocalScale]=useState({nq:nqScale,tq:tqScale}),[gallery,setGallery]=useState<number|null>(null);
  const navigate=useRef(onNavigate),reportScale=useRef(onReportScale);navigate.current=onNavigate;reportScale.current=onReportScale;
  useEffect(()=>setLocalScale({nq:nqScale,tq:tqScale}),[nqScale,tqScale]);
  const document=useMemo(()=>new DOMParser().parseFromString(DOMPurify.sanitize(html,{USE_PROFILES:{html:true},ADD_ATTR:['target','rel','loading','referrerpolicy'],FORBID_TAGS:['style','form','input','iframe','object','embed'],FORBID_ATTR:['srcset']}),'text/html'),[html]);
  const images=useMemo(()=>[...document.querySelectorAll('img[src]')].filter(row=>{const url=row.getAttribute('src')||'';return /^https:\/\//i.test(url)&&!row.classList.contains('sticker')&&!/\/static\/image\/sticker\//.test(url);}).map(row=>({url:row.getAttribute('src')!,alt:row.getAttribute('alt')||'帖子图片'})),[document]);
  useEffect(()=>setGallery(null),[html]);
  const scale=(kind:'nq'|'tq')=>localScale[kind],changeScale=(kind:'nq'|'tq',value:number)=>{setLocalScale(old=>({...old,[kind]:value}));reportScale.current?.(kind,value);};
  const render=(nodes:NodeListOf<ChildNode>|ChildNode[],prefix:string,report?:'nq'|'tq'):ReactNode=>[...nodes].map((node,index)=>{
    const key=prefix+'-'+index;if(node.nodeType===Node.TEXT_NODE)return node.textContent;if(node.nodeType!==Node.ELEMENT_NODE)return null;const el=node as HTMLElement,tag=el.tagName.toLowerCase();
    if(el.matches('.nsk-magic-tabs'))return <Tabs key={key} node={el} render={render} scale={scale} onScale={changeScale}/>;
    if(tag==='pre')return <CodePanel key={key} node={el} terminal={el.classList.contains('seekdesk-terminal')} scale={scale('nq')} onScale={value=>changeScale('nq',value)}/>;
    if(tag==='img'){
      const url=el.getAttribute('src')||'',alt=el.getAttribute('alt')||'帖子图片',sticker=el.classList.contains('sticker')||/\/static\/image\/sticker\//.test(url);if(!/^https:\/\//i.test(url))return null;
      const image=sticker?<img key={key+':'+url} src={url} alt={alt} className="sticker" loading="lazy" referrerPolicy="no-referrer"/>:<LazyReaderImage key={key+':'+url} url={url} alt={alt} onClick={()=>setGallery(images.findIndex(image=>image.url===url))}/>;
      return report&&!sticker?<ScaledContent key={key} kind={report} percentage={scale(report)}>{image}</ScaledContent>:image;
    }
    const attributes:Record<string,unknown>={key};
    if(tag==='a'){const href=el.getAttribute('href');if(href&&!/^(?:https?:\/\/|mailto:)/i.test(href))return render(el.childNodes,key,report);attributes.href=href;attributes.rel='noopener noreferrer';attributes.onClick=(event:React.MouseEvent)=>{event.preventDefault();if(href)navigate.current?navigate.current(href):window.seekdesk.openExternal(href);};}
    if(tag==='td'||tag==='th'){const col=Number(el.getAttribute('colspan')),row=Number(el.getAttribute('rowspan'));if(col>1&&col<100)attributes.colSpan=col;if(row>1&&row<100)attributes.rowSpan=row;}
    if(tag==='ol'&&el.hasAttribute('start'))attributes.start=Number(el.getAttribute('start'))||1;
    if(tag==='details')attributes.open=el.hasAttribute('open');
    if(tag==='code')attributes.className=el.className;
    if(tag==='span'&&el.classList.contains('seekdesk-terminal-span'))attributes.style={color:el.style.color,backgroundColor:el.style.backgroundColor,fontWeight:el.style.fontWeight} satisfies CSSProperties;
    if(tag==='br'||tag==='hr')return createElement(tag,attributes);
    return createElement(tag,attributes,render(el.childNodes,key,report));
  });
  return <div className="reader-rich-content">{render(document.body.childNodes,'content')}{gallery!==null&&gallery>=0&&gallery<images.length&&<ImageGallery images={images} index={gallery} onIndex={setGallery} onClose={()=>setGallery(null)}/>}</div>;
});
export default ReaderContent;
