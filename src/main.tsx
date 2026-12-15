import React from 'react';
import { createRoot } from 'react-dom/client';
import JSZip from 'jszip';
import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import './styles.css';
import './magnifier.css';
import './undo.css';

type Ratio = { label: string; w: number; h: number };
type Guide = { id: string; axis: 'x'|'y'; position: number };
type GuidePreset = { id:string; name:string; guides:Guide[]; color:string; opacity:number };
type PhotoTransform = Pick<Photo,'id'|'zoom'|'x'|'y'|'rotation'|'allowGaps'>;
type AutoPreset = 'face'|'kst'|'crs';
type Photo = {
  id: string; file: File; url: string; image: HTMLImageElement; width: number; height: number;
  zoom: number; x: number; y: number; rotation: number; selected: boolean; allowGaps?: boolean; derivedFrom?: string;
};
type StoredPhoto = Omit<Photo,'url'|'image'|'width'|'height'>;
type StoredSession = {
  photos: StoredPhoto[]; standaloneReference?: StoredPhoto; reference?: string;
  ratio: Ratio; custom: {w:number;h:number}; guides: Guide[];
  guideColor: string; guideOpacity: number;
};
type ProjectPhoto = Omit<StoredPhoto,'file'> & {asset:string;fileName:string;fileType:string};
type ProjectManifest = {
  version: 1; name: string; photos: ProjectPhoto[]; standaloneReference?: ProjectPhoto; reference?: string;
  ratio: Ratio; custom: {w:number;h:number}; guides: Guide[]; guideColor: string; guideOpacity: number;
};

const ratios: Ratio[] = [
  {label:'1:1',w:1,h:1},{label:'3:4',w:3,h:4},{label:'4:5',w:4,h:5},
  {label:'2:3',w:2,h:3},{label:'9:16',w:9,h:16}
];
const uid = () => crypto.randomUUID();
const oriented = (p: Photo) => p.rotation % 180 ? {w:p.height,h:p.width} : {w:p.width,h:p.height};
const geometry = (p: Photo, ratio: Ratio) => {
  const d = oriented(p); const ar = ratio.w/ratio.h;
  let maxW = d.w, maxH = maxW/ar;
  if (maxH > d.h) { maxH=d.h; maxW=maxH*ar; }
  const effectiveZoom=Math.max(1,p.zoom);
  return { width: Math.max(1,Math.floor(maxW/effectiveZoom)), height: Math.max(1,Math.floor(maxH/effectiveZoom)) };
};
const photoHasGaps=(p:Photo,ratio:Ratio)=>{
  const d=oriented(p),ar=ratio.w/ratio.h,scale=Math.max(1/d.w,(1/ar)/d.h);
  const renderedW=d.w*scale*p.zoom,renderedH=d.h*scale*ar*p.zoom;
  return .5+p.x/2-renderedW/2>0||.5+p.y/2-renderedH/2>0||.5+p.x/2+renderedW/2<1||.5+p.y/2+renderedH/2<1;
};
const clamp = (n:number,a:number,b:number) => Math.min(b,Math.max(a,n));
const builtInGuidePresets:GuidePreset[]=[{
  id:'built-in-preset-1',
  name:'Пресет 1',
  guides:[
    {id:'preset-1-top',axis:'y',position:7},
    {id:'preset-1-eyes',axis:'y',position:24},
    {id:'preset-1-center',axis:'y',position:50},
  ],
  color:'#5eead4',
  opacity:.5,
}];
const loadGuidePresets=():GuidePreset[]=>{
  try{
    const saved:GuidePreset[]=JSON.parse(localStorage.getItem('portrait-guide-presets')||'[]');
    return [...builtInGuidePresets,...saved.filter(item=>!builtInGuidePresets.some(preset=>preset.id===item.id))];
  }catch{return builtInGuidePresets}
};
const sessionDb=()=>new Promise<IDBDatabase>((resolve,reject)=>{
  const request=indexedDB.open('portrait-crop-studio',1);
  request.onupgradeneeded=()=>request.result.createObjectStore('session');
  request.onsuccess=()=>resolve(request.result);
  request.onerror=()=>reject(request.error);
});
const readStoredSession=async()=>{
  const db=await sessionDb();
  return new Promise<StoredSession|undefined>((resolve,reject)=>{
    const request=db.transaction('session').objectStore('session').get('current');
    request.onsuccess=()=>{db.close();resolve(request.result)};
    request.onerror=()=>{db.close();reject(request.error)};
  });
};
const writeStoredSession=async(session:StoredSession)=>{
  const db=await sessionDb();
  return new Promise<void>((resolve,reject)=>{
    const transaction=db.transaction('session','readwrite');
    transaction.objectStore('session').put(session,'current');
    transaction.oncomplete=()=>{db.close();resolve()};
    transaction.onerror=()=>{db.close();reject(transaction.error)};
  });
};
const restorePhoto=(stored:StoredPhoto)=>new Promise<Photo>((resolve,reject)=>{
  const url=URL.createObjectURL(stored.file),image=new Image();
  image.onload=()=>resolve({...stored,url,image,width:image.naturalWidth,height:image.naturalHeight});
  image.onerror=()=>{URL.revokeObjectURL(url);reject(new Error('Image restore failed'))};
  image.src=url;
});
const AI_WORKER='https://portrait-crop-ai.portrait-crop-studio.workers.dev';
const wait=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));

function App(){
  const assetBase=import.meta.env.BASE_URL;
  const [photos,setPhotos] = React.useState<Photo[]>([]);
  const [ratio,setRatio] = React.useState<Ratio>(ratios[2]);
  const [custom,setCustom] = React.useState({w:1130,h:1430});
  const [columns,setColumns] = React.useState(5);
  const [guides,setGuides] = React.useState<Guide[]>([{id:uid(),axis:'y',position:32},{id:uid(),axis:'y',position:55}]);
  const [showGuides,setShowGuides] = React.useState(true);
  const [guideColor,setGuideColor] = React.useState('#5eead4');
  const [guideOpacity,setGuideOpacity] = React.useState(.5);
  const [guidePresets,setGuidePresets] = React.useState<GuidePreset[]>(loadGuidePresets);
  const [guidePresetName,setGuidePresetName] = React.useState('');
  const [activeGuidePreset,setActiveGuidePreset] = React.useState('');
  const [presetMenuOpen,setPresetMenuOpen] = React.useState(false);
  const [reference,setReference] = React.useState<string>();
  const [standaloneReference,setStandaloneReference] = React.useState<Photo>();
  const [activePhoto,setActivePhoto] = React.useState<string>();
  const [viewMode,setViewMode] = React.useState<'grid'|'compare'>('grid');
  const [compareIndex,setCompareIndex] = React.useState(0);
  const [compareScale,setCompareScale] = React.useState(70);
  const [min,setMin] = React.useState({w:1130,h:1430});
  const [format,setFormat] = React.useState<'jpeg'|'png'|'webp'>('jpeg');
  const [quality,setQuality] = React.useState(1);
  const [exportMode,setExportMode] = React.useState<'max'|'fixed'>('max');
  const [fixed,setFixed] = React.useState({w:1130,h:1430});
  const [progress,setProgress] = React.useState<number|null>(null);
  const [dark,setDark] = React.useState(true);
  const [sidebarOpen,setSidebarOpen] = React.useState(true);
  const [cleanGrid,setCleanGrid] = React.useState(false);
  const [autoMessage,setAutoMessage] = React.useState<string>();
  const [autoPreset,setAutoPreset] = React.useState<AutoPreset>('face');
  const [undoCount,setUndoCount] = React.useState(0);
  const [sessionReady,setSessionReady] = React.useState(false);
  const [aiBusy,setAiBusy] = React.useState<string>();
  const [previewPhotoId,setPreviewPhotoId] = React.useState<string>();
  const [previewScale,setPreviewScale] = React.useState(1);
  const [previewPan,setPreviewPan] = React.useState({x:0,y:0});
  const [photoFilter,setPhotoFilter] = React.useState<'all'|'gaps'|'low'>('all');
  const fileRef=React.useRef<HTMLInputElement>(null);
  const referenceFileRef=React.useRef<HTMLInputElement>(null);
  const projectFileRef=React.useRef<HTMLInputElement>(null);
  const previewViewportRef=React.useRef<HTMLDivElement>(null);
  const selectionAnchor=React.useRef<string|undefined>(undefined);
  const undoStack=React.useRef<PhotoTransform[][]>([]);
  const lastCheckpoint=React.useRef(0);
  const previewDrag=React.useRef<{x:number;y:number;ox:number;oy:number}|null>(null);
  const toggleCleanGrid=()=>setCleanGrid(current=>{if(!current)setShowGuides(false);return !current});
  const checkpoint=(force=true)=>{
    const now=Date.now();
    if(!force&&now-lastCheckpoint.current<500)return;
    const snapshot=photos.map(({id,zoom,x,y,rotation,allowGaps})=>({id,zoom,x,y,rotation,allowGaps}));
    const previous=undoStack.current.at(-1);
    if(!previous||JSON.stringify(previous)!==JSON.stringify(snapshot)){
      undoStack.current.push(snapshot);
      if(undoStack.current.length>50)undoStack.current.shift();
      setUndoCount(undoStack.current.length);
    }
    lastCheckpoint.current=now;
  };

  const undoLast=React.useCallback(()=>{
    const snapshot=undoStack.current.pop();
    if(!snapshot)return;
    const byId=new Map(snapshot.map(item=>[item.id,item]));
    setPhotos(current=>current.map(photo=>byId.has(photo.id)?{...photo,...byId.get(photo.id)!}:photo));
    setUndoCount(undoStack.current.length);
    setAutoMessage('Последнее изменение отменено');
    setTimeout(()=>setAutoMessage(undefined),1600);
  },[]);

  React.useEffect(()=>{
    const onKeyDown=(event:KeyboardEvent)=>{
      const isUndoKey=event.code==='KeyZ'||event.key.toLowerCase()==='z'||event.key.toLowerCase()==='я';
      if(!(event.ctrlKey||event.metaKey)||!isUndoKey||event.shiftKey)return;
      if(!undoStack.current.length)return;
      event.preventDefault();
      undoLast();
    };
    window.addEventListener('keydown',onKeyDown);
    return()=>window.removeEventListener('keydown',onKeyDown);
  },[undoLast]);
  React.useEffect(()=>{
    const previewKeys=(event:KeyboardEvent)=>{
      if(event.key==='Escape'){setPreviewPhotoId(undefined);return}
      if(!previewPhotoId||!['ArrowLeft','ArrowRight'].includes(event.key))return;
      event.preventDefault();event.stopImmediatePropagation();
      const currentIndex=photos.findIndex(photo=>photo.id===previewPhotoId);
      const nextIndex=clamp(currentIndex+(event.key==='ArrowLeft'?-1:1),0,photos.length-1);
      if(photos[nextIndex])setPreviewPhotoId(photos[nextIndex].id);
    };
    window.addEventListener('keydown',previewKeys);return()=>window.removeEventListener('keydown',previewKeys);
  },[previewPhotoId,photos]);
  React.useEffect(()=>{setPreviewScale(1);setPreviewPan({x:0,y:0});previewDrag.current=null},[previewPhotoId]);
  React.useEffect(()=>{
    if(!previewPhotoId)return;
    const move=(event:MouseEvent)=>{
      if(!previewDrag.current||!(event.buttons&1))return;
      event.preventDefault();
      const rect=previewViewportRef.current?.getBoundingClientRect();
      const maxX=rect?Math.max(0,rect.width*(previewScale-1)/2):0,maxY=rect?Math.max(0,rect.height*(previewScale-1)/2):0;
      setPreviewPan({x:clamp(previewDrag.current.ox+event.clientX-previewDrag.current.x,-maxX,maxX),y:clamp(previewDrag.current.oy+event.clientY-previewDrag.current.y,-maxY,maxY)});
    };
    const stop=(event:MouseEvent)=>{if(event.button===0)previewDrag.current=null};
    window.addEventListener('mousemove',move);window.addEventListener('mouseup',stop);
    return()=>{window.removeEventListener('mousemove',move);window.removeEventListener('mouseup',stop)};
  },[previewPhotoId,previewScale]);
  React.useEffect(()=>{
    const rect=previewViewportRef.current?.getBoundingClientRect();if(!rect)return;
    const maxX=Math.max(0,rect.width*(previewScale-1)/2),maxY=Math.max(0,rect.height*(previewScale-1)/2);
    setPreviewPan(current=>({x:clamp(current.x,-maxX,maxX),y:clamp(current.y,-maxY,maxY)}));
  },[previewScale]);

  React.useEffect(()=>{
    const onArrowKey=(event:KeyboardEvent)=>{
      if(previewPhotoId)return;
      if(!activePhoto||!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.key))return;
      const target=event.target as HTMLElement;
      if(target.closest('input,select,textarea,button'))return;
      event.preventDefault();
      checkpoint(false);
      const delta=event.shiftKey?.02:.005;
      setPhotos(current=>current.map(photo=>{
        if(photo.id!==activePhoto)return photo;
        const d=oriented(photo),ar=ratio.w/ratio.h,scale=Math.max(1/d.w,(1/ar)/d.h);
        const maxX=photo.allowGaps?2:Math.max(0,d.w*scale*photo.zoom-1);
        const maxY=photo.allowGaps?2:Math.max(0,d.h*scale*ar*photo.zoom-1);
        const dx=event.key==='ArrowLeft'?-delta:event.key==='ArrowRight'?delta:0;
        const dy=event.key==='ArrowUp'?-delta:event.key==='ArrowDown'?delta:0;
        return {...photo,x:clamp(photo.x+dx,-maxX,maxX),y:clamp(photo.y+dy,-maxY,maxY)};
      }));
    };
    window.addEventListener('keydown',onArrowKey);
    return()=>window.removeEventListener('keydown',onArrowKey);
  },[activePhoto,ratio,photos,previewPhotoId]);

  React.useEffect(()=>()=>photos.forEach(p=>URL.revokeObjectURL(p.url)),[]);
  React.useEffect(()=>{localStorage.setItem('portrait-guide-presets',JSON.stringify(guidePresets))},[guidePresets]);
  React.useEffect(()=>{
    let cancelled=false;
    readStoredSession().then(async stored=>{
      if(!stored||cancelled)return;
      const restoredPhotos=await Promise.all(stored.photos.map(restorePhoto));
      const restoredReference=stored.standaloneReference?await restorePhoto(stored.standaloneReference):undefined;
      if(cancelled){restoredPhotos.forEach(photo=>URL.revokeObjectURL(photo.url));if(restoredReference)URL.revokeObjectURL(restoredReference.url);return}
      setPhotos(restoredPhotos);setStandaloneReference(restoredReference);setReference(stored.reference);
      setRatio(stored.ratio);setCustom(stored.custom);setGuides(stored.guides);
      setGuideColor(stored.guideColor);setGuideOpacity(stored.guideOpacity);
      setActivePhoto(restoredPhotos[0]?.id);setAutoMessage('Сессия восстановлена');
      setTimeout(()=>setAutoMessage(undefined),1800);
    }).catch(()=>{}).finally(()=>{if(!cancelled)setSessionReady(true)});
    navigator.storage?.persist?.().catch(()=>{});
    return()=>{cancelled=true};
  },[]);
  React.useEffect(()=>{
    if(!sessionReady)return;
    const timer=setTimeout(()=>{
      const strip=({url:_,image:__,width:___,height:____,...stored}:Photo):StoredPhoto=>stored;
      writeStoredSession({photos:photos.map(strip),standaloneReference:standaloneReference?strip(standaloneReference):undefined,reference,ratio,custom,guides,guideColor,guideOpacity})
        .catch(()=>{setAutoMessage('Не удалось сохранить сессию: недостаточно места');setTimeout(()=>setAutoMessage(undefined),3500)});
    },700);
    return()=>clearTimeout(timer);
  },[sessionReady,photos,standaloneReference,reference,ratio,custom,guides,guideColor,guideOpacity]);
  const saveGuidePreset=()=>{
    const name=guidePresetName.trim()||`Пресет ${guidePresets.length+1}`;
    const existing=guidePresets.find(p=>p.name.toLocaleLowerCase()===name.toLocaleLowerCase());
    const preset:GuidePreset={id:existing?.id||uid(),name,guides:guides.map(g=>({...g,id:uid()})),color:guideColor,opacity:guideOpacity};
    setGuidePresets(items=>existing?items.map(item=>item.id===existing.id?preset:item):[...items,preset]);
    setActiveGuidePreset(preset.id);setGuidePresetName('');
  };
  const applyGuidePreset=(id:string)=>{
    setActiveGuidePreset(id);const preset=guidePresets.find(p=>p.id===id);if(!preset)return;
    setGuides(preset.guides.map(g=>({...g,id:uid()})));setGuideColor(preset.color);setGuideOpacity(preset.opacity);setShowGuides(true);
  };
  const deleteGuidePreset=(id=activeGuidePreset)=>{if(!id)return;setGuidePresets(items=>items.filter(p=>p.id!==id));if(activeGuidePreset===id)setActiveGuidePreset('')};
  const addFiles=async(files:FileList|File[])=>{
    const valid=[...files].filter(f=>/^image\/(jpeg|png|webp)$/.test(f.type));
    const loaded=await Promise.all(valid.map(file=>new Promise<Photo>((resolve,reject)=>{
      const url=URL.createObjectURL(file), image=new Image();
      image.onload=()=>resolve({id:uid(),file,url,image,width:image.naturalWidth,height:image.naturalHeight,zoom:1,x:0,y:0,rotation:0,selected:false});
      image.onerror=reject; image.src=url;
    })));
    setPhotos(p=>[...p,...loaded]);
    setActivePhoto(current=>current||loaded[0]?.id);
  };
  const loadStandaloneReference=(file?:File)=>{
    if(!file||!/^image\/(jpeg|png|webp)$/.test(file.type))return;
    const url=URL.createObjectURL(file),image=new Image();
    image.onload=()=>{
      setStandaloneReference(current=>{
        if(current)URL.revokeObjectURL(current.url);
        return {id:uid(),file,url,image,width:image.naturalWidth,height:image.naturalHeight,zoom:1,x:0,y:0,rotation:0,selected:false};
      });
      setReference(undefined);
      if(referenceFileRef.current)referenceFileRef.current.value='';
    };
    image.onerror=()=>URL.revokeObjectURL(url);
    image.src=url;
  };
  const saveProject=async()=>{
    if(!photos.length&&!standaloneReference)return;
    const suggested=`Проект ${new Date().toLocaleDateString('ru-RU')}`;
    const name=window.prompt('Название проекта',suggested)?.trim();
    if(!name)return;
    const zip=new JSZip();
    const pack=(photo:Photo,asset:string):ProjectPhoto=>{
      zip.file(asset,photo.file);
      const {file,url:_,image:__,width:___,height:____,...state}=photo;
      return {...state,asset,fileName:file.name,fileType:file.type};
    };
    const manifest:ProjectManifest={
      version:1,name,
      photos:photos.map((photo,index)=>pack(photo,`photos/${index}-${photo.file.name}`)),
      standaloneReference:standaloneReference?pack(standaloneReference,`reference/${standaloneReference.file.name}`):undefined,
      reference,ratio,custom,guides,guideColor,guideOpacity,
    };
    zip.file('project.json',JSON.stringify(manifest));
    setAutoMessage('Сохранение проекта…');
    const blob=await zip.generateAsync({type:'blob'});
    download(blob,`${name.replace(/[\\/:*?"<>|]+/g,'-')}.portrait-project`);
    setAutoMessage(`Проект «${name}» сохранён`);
    setTimeout(()=>setAutoMessage(undefined),2200);
  };
  const openProject=async(file?:File)=>{
    if(!file)return;
    setAutoMessage('Открытие проекта…');
    try{
      const zip=await JSZip.loadAsync(file);
      const manifestFile=zip.file('project.json');
      if(!manifestFile)throw new Error('Invalid project');
      const manifest:ProjectManifest=JSON.parse(await manifestFile.async('string'));
      if(manifest.version!==1)throw new Error('Unsupported project');
      const unpack=async(entry:ProjectPhoto)=>{
        const asset=zip.file(entry.asset);if(!asset)throw new Error('Missing photo');
        const {asset:_,fileName,fileType,...state}=entry;
        const restoredFile=new File([await asset.async('blob')],fileName,{type:fileType});
        return restorePhoto({...state,file:restoredFile});
      };
      const restoredPhotos=await Promise.all(manifest.photos.map(unpack));
      const restoredReference=manifest.standaloneReference?await unpack(manifest.standaloneReference):undefined;
      photos.forEach(photo=>URL.revokeObjectURL(photo.url));
      if(standaloneReference)URL.revokeObjectURL(standaloneReference.url);
      setPhotos(restoredPhotos);setStandaloneReference(restoredReference);setReference(manifest.reference);
      setRatio(manifest.ratio);setCustom(manifest.custom);setGuides(manifest.guides);
      setGuideColor(manifest.guideColor);setGuideOpacity(manifest.guideOpacity);
      setActivePhoto(restoredPhotos[0]?.id);undoStack.current=[];setUndoCount(0);
      setAutoMessage(`Проект «${manifest.name}» открыт`);
    }catch{
      setAutoMessage('Не удалось открыть файл проекта');
    }
    if(projectFileRef.current)projectFileRef.current.value='';
    setTimeout(()=>setAutoMessage(undefined),2800);
  };
  const expandWithAi=async(photo:Photo)=>{
    if(aiBusy)return;
    setAiBusy(photo.id);setAutoMessage('Magnific: подготовка кадра…');
    try{
      const outputSize=geometry(photo,ratio);
      const width=outputSize.width,height=outputSize.height;
      const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
      const ctx=canvas.getContext('2d')!;
      const d=oriented(photo),base=Math.max(width/d.w,height/d.h)*photo.zoom;
      ctx.translate(width/2+photo.x*width/2,height/2+photo.y*height/2);
      ctx.rotate(photo.rotation*Math.PI/180);ctx.scale(base,base);
      ctx.drawImage(photo.image,-photo.width/2,-photo.height/2);
      const pixels=ctx.getImageData(0,0,width,height).data;
      let left=width,right=-1,top=height,bottom=-1;
      for(let y=0;y<height;y++)for(let x=0;x<width;x++)if(pixels[(y*width+x)*4+3]>8){left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y)}
      if(right<left)throw new Error('Empty image');
      const expand={left, right:width-1-right, top, bottom:height-1-bottom};
      if(!Object.values(expand).some(value=>value>0)){setAutoMessage('В этом кадре нет пустых полей');return}
      const crop=document.createElement('canvas');crop.width=right-left+1;crop.height=bottom-top+1;
      crop.getContext('2d')!.drawImage(canvas,left,top,crop.width,crop.height,0,0,crop.width,crop.height);
      const image=crop.toDataURL('image/jpeg',.95).split(',')[1];
      setAutoMessage('Magnific: дорисовка полей…');
      const createResponse=await fetch(`${AI_WORKER}/expand`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({image,...expand})});
      if(!createResponse.ok)throw new Error(await createResponse.text());
      const taskId=(await createResponse.json())?.data?.task_id;
      if(!taskId)throw new Error('No task id');
      let result:Blob|undefined;
      for(let attempt=0;attempt<100;attempt++){
        await wait(3000);
        const response=await fetch(`${AI_WORKER}/result/${taskId}`);
        if(response.status===202)continue;
        if(!response.ok)throw new Error(await response.text());
        result=await response.blob();break;
      }
      if(!result)throw new Error('Timeout');
      const aiImage=await new Promise<HTMLImageElement>((resolve,reject)=>{
        const url=URL.createObjectURL(result!),imageElement=new Image();
        imageElement.onload=()=>{URL.revokeObjectURL(url);resolve(imageElement)};
        imageElement.onerror=()=>{URL.revokeObjectURL(url);reject(new Error('Invalid AI result'))};imageElement.src=url;
      });
      const composite=document.createElement('canvas');composite.width=width;composite.height=height;
      const compositeContext=composite.getContext('2d')!;
      compositeContext.drawImage(aiImage,0,0,width,height);
      compositeContext.drawImage(canvas,0,0);
      const compositeBlob=await new Promise<Blob>((resolve,reject)=>composite.toBlob(blob=>blob?resolve(blob):reject(new Error('Composite failed')),'image/jpeg',.96));
      const baseName=photo.file.name.replace(/\.[^.]+$/,'');
      const generatedFile=new File([compositeBlob],`${baseName}.jpg`,{type:'image/jpeg'});
      const generated=await new Promise<Photo>((resolve,reject)=>{
        const url=URL.createObjectURL(generatedFile),imageElement=new Image();
        imageElement.onload=()=>resolve({id:uid(),file:generatedFile,url,image:imageElement,width:imageElement.naturalWidth,height:imageElement.naturalHeight,zoom:1,x:0,y:0,rotation:0,selected:true,derivedFrom:photo.id});
        imageElement.onerror=()=>{URL.revokeObjectURL(url);reject(new Error('Invalid result'))};imageElement.src=url;
      });
      setPhotos(items=>{const index=items.findIndex(item=>item.id===photo.id);return items.flatMap((item,itemIndex)=>itemIndex===index?[{...item,selected:false},generated]:[item])});
      setActivePhoto(generated.id);setAutoMessage('AI-версия добавлена рядом с оригиналом');
    }catch(error){
      console.error(error);setAutoMessage('Magnific не смог дорисовать этот кадр');
    }finally{
      setAiBusy(undefined);setTimeout(()=>setAutoMessage(undefined),3500);
    }
  };
  const fillLocally=async(photo:Photo)=>{
    const outputSize=geometry(photo,ratio);
    const width=outputSize.width,height=outputSize.height;
    const source=document.createElement('canvas');source.width=width;source.height=height;
    const sourceContext=source.getContext('2d')!;
    const d=oriented(photo),base=Math.max(width/d.w,height/d.h)*photo.zoom;
    sourceContext.translate(width/2+photo.x*width/2,height/2+photo.y*height/2);
    sourceContext.rotate(photo.rotation*Math.PI/180);sourceContext.scale(base,base);
    sourceContext.drawImage(photo.image,-photo.width/2,-photo.height/2);
    const pixels=sourceContext.getImageData(0,0,width,height).data;
    let left=width,right=-1,top=height,bottom=-1;
    for(let y=0;y<height;y++)for(let x=0;x<width;x++)if(pixels[(y*width+x)*4+3]>250){left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y)}
    if(right<left||(!left&&!top&&right===width-1&&bottom===height-1)){setAutoMessage('В этом кадре нет пустых полей');setTimeout(()=>setAutoMessage(undefined),1800);return}
    const output=document.createElement('canvas');output.width=width;output.height=height;
    const outputContext=output.getContext('2d')!;
    const filled=new Uint8ClampedArray(pixels);
    const copyPixel=(from:number,to:number)=>{filled[to]=filled[from];filled[to+1]=filled[from+1];filled[to+2]=filled[from+2];filled[to+3]=255};
    let firstFilledRow=-1,lastFilledRow=-1;
    for(let y=0;y<height;y++){
      let first=-1,last=-1;
      for(let x=0;x<width;x++)if(pixels[(y*width+x)*4+3]>250){if(first<0)first=x;last=x}
      if(first<0)continue;
      if(firstFilledRow<0)firstFilledRow=y;lastFilledRow=y;
      const firstOffset=(y*width+first)*4,lastOffset=(y*width+last)*4;
      for(let x=0;x<first;x++)copyPixel(firstOffset,(y*width+x)*4);
      for(let x=last+1;x<width;x++)copyPixel(lastOffset,(y*width+x)*4);
    }
    const copyRow=(fromY:number,toY:number)=>filled.copyWithin(toY*width*4,fromY*width*4,(fromY+1)*width*4);
    for(let y=0;y<firstFilledRow;y++)copyRow(firstFilledRow,y);
    for(let y=lastFilledRow+1;y<height;y++)copyRow(lastFilledRow,y);
    outputContext.putImageData(new ImageData(filled,width,height),0,0);
    const blob=await new Promise<Blob>((resolve,reject)=>output.toBlob(value=>value?resolve(value):reject(new Error('Local fill failed')),'image/jpeg',.96));
    const baseName=photo.file.name.replace(/\.[^.]+$/,''),file=new File([blob],`${baseName}.jpg`,{type:'image/jpeg'});
    const generated=await new Promise<Photo>((resolve,reject)=>{
      const url=URL.createObjectURL(file),imageElement=new Image();
      imageElement.onload=()=>resolve({id:uid(),file,url,image:imageElement,width:imageElement.naturalWidth,height:imageElement.naturalHeight,zoom:1,x:0,y:0,rotation:0,selected:true,derivedFrom:photo.id});
      imageElement.onerror=()=>{URL.revokeObjectURL(url);reject(new Error('Invalid local fill'))};imageElement.src=url;
    });
    setPhotos(items=>{const index=items.findIndex(item=>item.id===photo.id);return items.flatMap((item,itemIndex)=>itemIndex===index?[{...item,selected:false},generated]:[item])});
    setActivePhoto(generated.id);setAutoMessage('Локальное заполнение добавлено рядом с оригиналом');setTimeout(()=>setAutoMessage(undefined),2500);
  };
  const update=(id:string,change:Partial<Photo>)=>setPhotos(ps=>ps.map(p=>p.id===id?{...p,...change}:p));
  const remove=(id:string)=>setPhotos(ps=>{const hit=ps.find(p=>p.id===id);if(hit)URL.revokeObjectURL(hit.url);return ps.filter(p=>p.id!==id)});
  const removeSelected=()=>{
    const ids=new Set(photos.filter(p=>p.selected).map(p=>p.id));
    if(!ids.size)return;
    photos.filter(p=>ids.has(p.id)).forEach(p=>URL.revokeObjectURL(p.url));
    setPhotos(ps=>ps.filter(p=>!ids.has(p.id)));
    if(activePhoto&&ids.has(activePhoto))setActivePhoto(undefined);
    if(reference&&ids.has(reference))setReference(undefined);
  };
  const selectPhoto=(id:string,modifiers:{ctrl:boolean;shift:boolean})=>{
    setActivePhoto(id);
    setPhotos(ps=>{
      const clicked=ps.findIndex(p=>p.id===id);
      const anchor=ps.findIndex(p=>p.id===selectionAnchor.current);
      if(modifiers.shift&&anchor>=0){
        const from=Math.min(anchor,clicked),to=Math.max(anchor,clicked);
        return ps.map((p,index)=>({...p,selected:modifiers.ctrl?p.selected||(index>=from&&index<=to):index>=from&&index<=to}));
      }
      selectionAnchor.current=id;
      if(modifiers.ctrl)return ps.map(p=>p.id===id?{...p,selected:!p.selected}:p);
      return ps.map(p=>({...p,selected:p.id===id}));
    });
  };
  const autoCrop=async()=>{
    const preset={
      face:{name:'Портрет лица',top:.07,eyes:.34},
      kst:{name:'КСТ · по грудь',top:.07,eyes:.27},
      crs:{name:'ЦРС · по грудь',top:.09,eyes:.24}
    }[autoPreset];
    const chosen=photos.filter(p=>p.selected);
    const targets=chosen.length?chosen:(photos.find(p=>p.id===activePhoto)?photos.filter(p=>p.id===activePhoto):photos);
    if(!targets.length)return;
    setAutoMessage('Загрузка локальной модели…');
    let detector:FaceLandmarker;
    try{
      const vision=await FilesetResolver.forVisionTasks(`${assetBase}wasm`);
      detector=await FaceLandmarker.createFromOptions(vision,{baseOptions:{modelAssetPath:`${assetBase}models/face_landmarker.task`,delegate:'GPU'},runningMode:'IMAGE',numFaces:1,minFaceDetectionConfidence:.45,minFacePresenceConfidence:.45});
    }catch{
      try{
        const vision=await FilesetResolver.forVisionTasks(`${assetBase}wasm`);
        detector=await FaceLandmarker.createFromOptions(vision,{baseOptions:{modelAssetPath:`${assetBase}models/face_landmarker.task`,delegate:'CPU'},runningMode:'IMAGE',numFaces:1,minFaceDetectionConfidence:.45,minFacePresenceConfidence:.45});
      }catch{
        setAutoMessage('Не удалось загрузить локальную модель');
        setTimeout(()=>setAutoMessage(undefined),3500);
        return;
      }
    }
    setAutoMessage(`Анализ фотографий: 0 / ${targets.length}`);
    const changes=new Map<string,Partial<Photo>>();
    let found=0;
    for(let i=0;i<targets.length;i++){
      const p=targets[i];
      try{
        const result=detector.detect(p.image);
        const landmarks=result.faceLandmarks[0];
        if(landmarks?.length){
          const xs=landmarks.map(point=>point.x),ys=landmarks.map(point=>point.y);
          const minX=Math.min(...xs),maxX=Math.max(...xs),minY=Math.min(...ys),maxY=Math.max(...ys);
          const eyeIndices=[33,133,362,263];
          const eyeF=eyeIndices.reduce((sum,index)=>sum+landmarks[index].y,0)/eyeIndices.length;
          const faceHeight=maxY-minY;
          const headF=Math.max(0,minY-faceHeight*.32);
          const faceCenterF=(minX+maxX)/2;
          const d=oriented(p),ar=ratio.w/ratio.h,baseScale=Math.max(1/d.w,(1/ar)/d.h);
          const baseH=p.height*baseScale*ar,baseW=p.width*baseScale;
          const desiredH=(preset.eyes-preset.top)/Math.max(.08,eyeF-headF);
          const zoom=clamp(desiredH/baseH,1,5),renderedH=baseH*zoom,renderedW=baseW*zoom;
          const y=clamp(2*(preset.eyes-.5-(eyeF-.5)*renderedH),-2,2);
          const x=clamp(-2*(faceCenterF-.5)*renderedW,-2,2);
          changes.set(p.id,{zoom,x,y,allowGaps:true});
          found++;
        }
      }catch{}
      setAutoMessage(`Анализ фотографий: ${i+1} / ${targets.length}`);
    }
    detector.close();
    checkpoint();
    setPhotos(ps=>ps.map(p=>changes.has(p.id)?{...p,...changes.get(p.id)!}:p));
    setAutoMessage(`${preset.name}: готово ${found} из ${targets.length}`);
    setTimeout(()=>setAutoMessage(undefined),3500);
  };

  const renderBlob=async(p:Photo)=>{
    const g=geometry(p,ratio); const out=exportMode==='fixed'?{width:fixed.w,height:fixed.h}:g;
    const canvas=document.createElement('canvas'); canvas.width=out.width;canvas.height=out.height;
    const ctx=canvas.getContext('2d',{alpha:format!=='jpeg'})!;
    if(format==='jpeg'||p.allowGaps){ctx.fillStyle='#fff';ctx.fillRect(0,0,out.width,out.height)}
    const d=oriented(p); const base=Math.max(out.width/d.w,out.height/d.h)*p.zoom;
    ctx.translate(out.width/2+p.x*out.width/2,out.height/2+p.y*out.height/2);
    ctx.rotate(p.rotation*Math.PI/180); ctx.scale(base,base);
    ctx.drawImage(p.image,-p.width/2,-p.height/2);
    return new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error('Export failed')),`image/${format}`,quality));
  };
  const markedExportBase=(photo:Photo)=>{
    const base=photo.file.name.replace(/\.[^.]+$/,'').replace(/^!+/,''),size=geometry(photo,ratio);
    const marker=size.width<min.w||size.height<min.h?'!!':photoHasGaps(photo,ratio)?'!':'';
    return `${marker}${base}`;
  };
  const exportAll=async()=>{
    const replacedIds=new Set(photos.flatMap(photo=>photo.derivedFrom?[photo.derivedFrom]:[]));
    const targets=photos.filter(photo=>photo.selected&&!replacedIds.has(photo.id)); if(!targets.length)return;
    if(targets.length===1){
      setProgress(0);
      const photo=targets[0],blob=await renderBlob(photo);
      setProgress(100);download(blob,`${markedExportBase(photo)}.${format==='jpeg'?'jpg':format}`);setProgress(null);return;
    }
    setProgress(0); const zip=new JSZip();
    for(let i=0;i<targets.length;i++){const p=targets[i],blob=await renderBlob(p);zip.file(`${markedExportBase(p)}.${format==='jpeg'?'jpg':format}`,blob);setProgress((i+1)/targets.length*80)}
    const blob=await zip.generateAsync({type:'blob'},m=>setProgress(80+m.percent*.2));
    download(blob,'portrait-crops.zip');setProgress(null);
  };
  const download=(blob:Blob,name:string)=>{const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)};
  const referencePhoto=standaloneReference || photos.find(p=>p.id===reference) || photos[0];
  const selectedCount=photos.filter(p=>p.selected).length;
  const resolvedSourceIds=new Set(photos.flatMap(photo=>photo.derivedFrom?[photo.derivedFrom]:[]));
  const filteredPhotos=photos.filter(photo=>photoFilter==='gaps'?(photoHasGaps(photo,ratio)&&!resolvedSourceIds.has(photo.id)&&!photo.derivedFrom):photoFilter==='low'?(()=>{const size=geometry(photo,ratio);return size.width<min.w||size.height<min.h})():true);
  const filteredSelectedCount=filteredPhotos.filter(photo=>photo.selected).length;
  const editablePhotos=photos.filter(p=>p.id!==referencePhoto?.id);
  const activeEditableIndex=editablePhotos.findIndex(p=>p.id===activePhoto);
  const shownCompareIndex=activeEditableIndex>=0?activeEditableIndex:clamp(compareIndex,0,Math.max(0,editablePhotos.length-1));
  const comparePhoto=editablePhotos[shownCompareIndex];
  const previewPhoto=photos.find(photo=>photo.id===previewPhotoId);
  const previewIndex=photos.findIndex(photo=>photo.id===previewPhotoId);
  const movePreview=(direction:-1|1)=>{const next=photos[clamp(previewIndex+direction,0,photos.length-1)];if(next)setPreviewPhotoId(next.id)};
  const openCompare=()=>{if(!standaloneReference&&!reference&&photos[0])setReference(photos[0].id);const next=editablePhotos.find(p=>p.id===activePhoto)||editablePhotos[0];if(next){setActivePhoto(next.id);setCompareIndex(editablePhotos.indexOf(next))}setViewMode('compare')};
  const moveCompare=(direction:-1|1)=>{const nextIndex=clamp(shownCompareIndex+direction,0,Math.max(0,editablePhotos.length-1));setCompareIndex(nextIndex);if(editablePhotos[nextIndex])setActivePhoto(editablePhotos[nextIndex].id)};

  return <div className={`app${dark?' dark':''}${cleanGrid?' clean-grid':''}`}>
    <header>
      <div className="view-switch"><button className={viewMode==='compare'?'active':''} disabled={photos.length<2} onClick={openCompare}>◫ Сравнение</button><button className={viewMode==='grid'?'active':''} onClick={()=>setViewMode('grid')}>▦ Все фото</button></div>
      <button className="primary" onClick={()=>fileRef.current?.click()}>＋ Добавить фото</button>
      <div className="auto-crop-control"><select aria-label="Шаблон автокадрирования" value={autoPreset} onChange={e=>setAutoPreset(e.target.value as AutoPreset)}><option value="face">Портрет лица</option><option value="kst">КСТ · по грудь</option><option value="crs">ЦРС · по грудь</option></select><button disabled={!photos.length} title="Кадрировать выделенные фотографии по выбранному шаблону" onClick={autoCrop}>◎ Автокадр</button></div>
      <input ref={fileRef} hidden multiple type="file" accept="image/jpeg,image/png,image/webp" onChange={e=>e.target.files&&addFiles(e.target.files)}/>
      <input ref={projectFileRef} hidden type="file" accept=".portrait-project,.zip,application/zip" onChange={e=>openProject(e.target.files?.[0])}/>
      <label>Формат <select value={ratio.label} onChange={e=>{const r=ratios.find(x=>x.label===e.target.value);setRatio(r||{label:'Свой',...custom})}}>{ratios.map(r=><option key={r.label}>{r.label}</option>)}<option>Свой</option></select></label>
      {ratio.label==='Свой'&&<span className="inline"><input type="number" value={custom.w} onChange={e=>{const w=+e.target.value;setCustom(c=>({...c,w}));setRatio(r=>({...r,w}))}}/> × <input type="number" value={custom.h} onChange={e=>{const h=+e.target.value;setCustom(c=>({...c,h}));setRatio(r=>({...r,h}))}}/></span>}
      <label>Колонки <input type="range" min="2" max="7" value={columns} onChange={e=>setColumns(+e.target.value)}/><b>{columns}</b></label>
      <span className="spacer"/><button className="icon project-button" title="Открыть проект" aria-label="Открыть проект" onClick={()=>projectFileRef.current?.click()}>📂</button><button className="icon project-button" disabled={!photos.length&&!standaloneReference} title="Сохранить проект" aria-label="Сохранить проект" onClick={saveProject}>💾</button><button className="icon delete-button" disabled={!selectedCount} title={selectedCount?`Удалить выбранные (${selectedCount})`:'Нет выбранных фотографий'} aria-label={selectedCount?`Удалить выбранные фотографии: ${selectedCount}`:'Удалить выбранные фотографии'} onClick={removeSelected}>🗑</button><button className="icon undo-button" disabled={!undoCount} title="Отменить последнее изменение (Ctrl+Z)" aria-label="Отменить последнее изменение" onClick={undoLast}>↶</button><button className={cleanGrid?'icon active-tool':'icon'} title={cleanGrid?'Показать подписи и инструменты':'Оставить только фотографии'} onClick={toggleCleanGrid}>▦</button><button className={showGuides?'icon active-tool':'icon'} title={showGuides?'Скрыть направляющие':'Показать направляющие'} onClick={()=>setShowGuides(x=>!x)}>⌗</button><button className="icon" onClick={()=>setDark(x=>!x)}>{dark?'☀':'☾'}</button>
      <button className="primary" disabled={!selectedCount||progress!==null} onClick={exportAll}>{progress===null?(selectedCount===1?'Скачать фото':'Экспорт ZIP'):`${Math.round(progress)}%`}</button>
    </header>
    {autoMessage&&<div className="auto-toast">{autoMessage}</div>}
    <div className={sidebarOpen?'workspace':'workspace sidebar-collapsed'}>
      <main onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();addFiles(e.dataTransfer.files)}} onWheel={e=>{if(viewMode==='grid'&&e.shiftKey&&!(e.target as HTMLElement).closest('.card')){e.preventDefault();setColumns(value=>clamp(value+(e.deltaY>0?1:-1),2,7))}}}>
        {viewMode==='grid'&&<div className="section-title"><div><h1>Рабочая область</h1><p>{photos.length?`${photos.length} фотографий · ${selectedCount} выбрано${photoFilter!=='all'?` · показано ${filteredPhotos.length}`:''}`:'Перетащите фотографии сюда или нажмите «Добавить фото»'}</p></div><div className="selection-actions"><select className="photo-filter" aria-label="Фильтр фотографий" value={photoFilter} onChange={event=>setPhotoFilter(event.target.value as typeof photoFilter)}><option value="all">Все фото</option><option value="gaps">Нужно заполнить</option><option value="low">Низкое разрешение</option></select><button disabled={!filteredPhotos.length} onClick={()=>setPhotos(items=>{const visibleIds=new Set(filteredPhotos.map(photo=>photo.id)),select=!filteredPhotos.every(photo=>photo.selected);return items.map(photo=>visibleIds.has(photo.id)?{...photo,selected:select}:photo)})}>{filteredPhotos.length>0&&filteredSelectedCount===filteredPhotos.length?'Снять выбор':'Выбрать все'}</button></div></div>}
        {!photos.length&&<div className="empty" onClick={()=>fileRef.current?.click()}><div>↥</div><h2>Добавьте портреты</h2><p>JPEG, PNG или WebP · файлы обрабатываются только в браузере</p></div>}
        {viewMode==='grid'&&<div className="grid" style={{gridTemplateColumns:`repeat(${columns}, minmax(0,1fr))`}}>
          {filteredPhotos.map(p=><PhotoCard key={p.id} p={p} active={p.selected||activePhoto===p.id} setActive={selectPhoto} checkpoint={checkpoint} ratio={ratio} guides={guides} showGuides={showGuides} guideColor={guideColor} guideOpacity={guideOpacity} min={min} update={update} remove={remove} localFill={fillLocally} aiFill={expandWithAi} aiBusy={aiBusy===p.id} openPreview={setPreviewPhotoId} setGuide={(id,pos)=>setGuides(gs=>gs.map(g=>g.id===id?{...g,position:pos}:g))}/>) }
        </div>}
        {viewMode==='grid'&&photos.length>0&&!filteredPhotos.length&&<div className="filter-empty">По этому фильтру фотографий нет</div>}
        {viewMode==='compare'&&referencePhoto&&comparePhoto&&<div className="compare-mode" style={{width:`${compareScale}%`}}>
          <button className="compare-side-nav previous" disabled={shownCompareIndex<=0} title="Предыдущая фотография" aria-label="Предыдущая фотография" onClick={()=>moveCompare(-1)}>←</button>
          <div className="compare-column"><div className="compare-label"><b>Эталон</b><span>{referencePhoto.file.name}</span></div><ReferenceView p={referencePhoto} ratio={ratio} guides={guides} showGuides={showGuides} guideColor={guideColor} guideOpacity={guideOpacity}/></div>
          <div className="compare-column"><div className="compare-label"><b>Редактируемая</b><span>{comparePhoto.file.name}</span></div><PhotoCard key={comparePhoto.id} p={comparePhoto} active setActive={(id)=>setActivePhoto(id)} checkpoint={checkpoint} ratio={ratio} guides={guides} showGuides={showGuides} guideColor={guideColor} guideOpacity={guideOpacity} min={min} update={update} remove={remove} localFill={fillLocally} aiFill={expandWithAi} aiBusy={aiBusy===comparePhoto.id} openPreview={setPreviewPhotoId} setGuide={(id,pos)=>setGuides(gs=>gs.map(g=>g.id===id?{...g,position:pos}:g))}/></div>
          <button className="compare-side-nav next" disabled={shownCompareIndex>=editablePhotos.length-1} title="Следующая фотография" aria-label="Следующая фотография" onClick={()=>moveCompare(1)}>→</button>
        </div>}
        {viewMode==='compare'&&photos.length>=2&&<div className="compare-magnifier"><button title="Уменьшить окна на 1%" onClick={()=>setCompareScale(v=>Math.max(45,v-1))}>−</button><span className="magnifier-icon">⌕</span><input aria-label="Масштаб окон сравнения" type="range" min="45" max="100" step="1" value={compareScale} onChange={e=>setCompareScale(+e.target.value)}/><b>{compareScale}%</b><button title="Увеличить окна на 1%" onClick={()=>setCompareScale(v=>Math.min(100,v+1))}>＋</button></div>}
        {viewMode==='compare'&&photos.length<2&&<div className="empty"><h2>Нужно минимум две фотографии</h2><p>Первая станет эталоном, вторая — редактируемой.</p></div>}
      </main>
      <aside className={sidebarOpen?'':'collapsed'}><button className="sidebar-toggle" title={sidebarOpen?'Свернуть панель':'Развернуть панель'} aria-label={sidebarOpen?'Свернуть правую панель':'Развернуть правую панель'} onClick={()=>setSidebarOpen(open=>!open)}>{sidebarOpen?'›':'‹'}</button><div className="sidebar-rail"><button title="Эталонная фотография" onClick={()=>setSidebarOpen(true)}>☆</button><button title="Направляющие" onClick={()=>setSidebarOpen(true)}>⌗</button><button title="Контроль качества" onClick={()=>setSidebarOpen(true)}>✓</button><button title="Экспорт" onClick={()=>setSidebarOpen(true)}>⇩</button></div>
        <section><div className="aside-head"><h3>Эталонная фотография</h3></div><input ref={referenceFileRef} hidden type="file" accept="image/jpeg,image/png,image/webp" onChange={e=>loadStandaloneReference(e.target.files?.[0])}/>{photos.length>0&&!standaloneReference&&<select className="reference-select" value={referencePhoto?.id||''} onChange={e=>setReference(e.target.value)}>{photos.map(p=><option key={p.id} value={p.id}>{p.file.name}</option>)}</select>}{referencePhoto?<><div className="reference" style={{aspectRatio:`${ratio.w}/${ratio.h}`,position:'relative',overflow:'hidden'}}><img src={referencePhoto.url}/>{showGuides&&guides.map(guide=><div key={guide.id} className={`reference-guide ${guide.axis}`} style={{position:'absolute',[guide.axis==='x'?'left':'top']:`${guide.position}%`,background:guideColor,opacity:guideOpacity}} onPointerDown={e=>{e.preventDefault();(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)}} onPointerMove={e=>{if(!e.buttons)return;const container=(e.currentTarget as HTMLElement).parentElement;if(!container)return;const r=container.getBoundingClientRect();const position=guide.axis==='x'?(e.clientX-r.left)/r.width*100:(e.clientY-r.top)/r.height*100;setGuides(items=>items.map(item=>item.id===guide.id?{...item,position:clamp(position,0,100)}:item))}}/>)}</div><button className="reference-upload" onClick={()=>referenceFileRef.current?.click()}>{standaloneReference?'Заменить эталон с ПК':'Загрузить эталон с ПК'}</button></>:<div className="placeholder reference-drop" onClick={()=>referenceFileRef.current?.click()}>☆<span>Загрузить эталон с ПК</span></div>}</section>
        <section><h3>Направляющие</h3><div className="guide-presets preset-picker"><button className="preset-trigger" aria-haspopup="listbox" aria-expanded={presetMenuOpen} onClick={()=>setPresetMenuOpen(open=>!open)}><span>{guidePresets.find(p=>p.id===activeGuidePreset)?.name||'Выбрать пресет…'}</span><span>{presetMenuOpen?'⌃':'⌄'}</span></button>{presetMenuOpen&&<div className="preset-menu" role="listbox">{guidePresets.length?guidePresets.map(p=><div className={p.id===activeGuidePreset?'preset-option active':'preset-option'} key={p.id} role="option" aria-selected={p.id===activeGuidePreset}><button className="preset-name" onClick={()=>{applyGuidePreset(p.id);setPresetMenuOpen(false)}}>{p.name}</button><button className="preset-delete" title={`Удалить пресет «${p.name}»`} aria-label={`Удалить пресет ${p.name}`} onClick={()=>deleteGuidePreset(p.id)}>×</button></div>):<div className="preset-empty">Сохранённых пресетов нет</div>}</div>}</div><div className="guide-save"><input placeholder="Название пресета" value={guidePresetName} onChange={e=>setGuidePresetName(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')saveGuidePreset()}}/><button onClick={saveGuidePreset}>Сохранить</button></div><div className="row"><button onClick={()=>setGuides(g=>[...g,{id:uid(),axis:'y',position:50}])}>＋ Гориз.</button><button onClick={()=>setGuides(g=>[...g,{id:uid(),axis:'x',position:50}])}>＋ Вертик.</button></div><div className="row"><input type="color" value={guideColor} onChange={e=>setGuideColor(e.target.value)}/><label>Прозрачность <input type="range" min=".1" max="1" step=".1" value={guideOpacity} onChange={e=>setGuideOpacity(+e.target.value)}/></label></div>{guides.map(g=><div className="guide-item" key={g.id}><span>{g.axis==='y'?'Горизонтальная':'Вертикальная'} · {Math.round(g.position)}%</span><button onClick={()=>setGuides(x=>x.filter(y=>y.id!==g.id))}>×</button></div>)}</section>
        <section><h3>Контроль качества</h3><label>Минимум, px</label><div className="row inputs"><input type="number" value={min.w} onChange={e=>setMin({...min,w:+e.target.value})}/><span>×</span><input type="number" value={min.h} onChange={e=>setMin({...min,h:+e.target.value})}/></div></section>
        <section><h3>Экспорт</h3><label className="check"><input type="radio" checked={exportMode==='max'} onChange={()=>setExportMode('max')}/> Максимум доступного</label><label className="check"><input type="radio" checked={exportMode==='fixed'} onChange={()=>setExportMode('fixed')}/> Фиксированный размер</label>{exportMode==='fixed'&&<div className="row inputs"><input type="number" value={fixed.w} onChange={e=>setFixed({...fixed,w:+e.target.value})}/><span>×</span><input type="number" value={fixed.h} onChange={e=>setFixed({...fixed,h:+e.target.value})}/></div>}<div className="row"><select value={format} onChange={e=>setFormat(e.target.value as typeof format)}><option value="jpeg">JPEG</option><option value="png">PNG</option><option value="webp">WebP</option></select><label>Качество {Math.round(quality*100)}%<input type="range" min=".5" max="1" step=".01" value={quality} onChange={e=>setQuality(+e.target.value)}/></label></div><p className="privacy">◉ Оригиналы не покидают устройство</p></section>
      </aside>
    </div>
    {previewPhoto&&<div className="preview-modal" role="dialog" aria-modal="true" aria-label={`Просмотр ${previewPhoto.file.name}`} onClick={()=>setPreviewPhotoId(undefined)} onWheel={event=>{event.preventDefault();setPreviewScale(value=>clamp(value+(event.deltaY>0?-.1:.1),.5,4))}}><button className="preview-close" title="Закрыть (Esc)" aria-label="Закрыть" onClick={()=>setPreviewPhotoId(undefined)}>×</button><button className="preview-nav previous" disabled={previewIndex<=0} title="Предыдущая фотография (←)" aria-label="Предыдущая фотография" onClick={event=>{event.stopPropagation();movePreview(-1)}}>←</button><div className="preview-content" style={{width:`min(92vw, ${88*ratio.w/ratio.h}vh)`}} onClick={event=>event.stopPropagation()}><div ref={previewViewportRef} className="preview-viewport" onMouseDown={event=>{if(event.button!==0)return;event.preventDefault();previewDrag.current={x:event.clientX,y:event.clientY,ox:previewPan.x,oy:previewPan.y}}}><div className="preview-zoom-layer" style={{transform:`translate(${previewPan.x}px, ${previewPan.y}px) scale(${previewScale})`}}><ReferenceView p={previewPhoto} ratio={ratio} guides={guides} showGuides={showGuides} guideColor={guideColor} guideOpacity={guideOpacity}/></div></div><div className="preview-name">{previewPhoto.file.name} · {previewIndex+1} / {photos.length}</div></div><div className="preview-zoom" onClick={event=>event.stopPropagation()}><button onClick={()=>setPreviewScale(value=>clamp(value-.1,.5,4))}>−</button><input aria-label="Масштаб просмотра" type="range" min=".5" max="4" step=".1" value={previewScale} onChange={event=>setPreviewScale(+event.target.value)}/><b>{Math.round(previewScale*100)}%</b><button onClick={()=>setPreviewScale(value=>clamp(value+.1,.5,4))}>＋</button></div><button className="preview-nav next" disabled={previewIndex>=photos.length-1} title="Следующая фотография (→)" aria-label="Следующая фотография" onClick={event=>{event.stopPropagation();movePreview(1)}}>→</button></div>}
  </div>
}

function ReferenceView({p,ratio,guides,showGuides,guideColor,guideOpacity}:{p:Photo;ratio:Ratio;guides:Guide[];showGuides:boolean;guideColor:string;guideOpacity:number}){
 const d=oriented(p), ar=ratio.w/ratio.h, scale=Math.max(1/d.w,(1/ar)/d.h);
 return <div className="reference-large" style={{aspectRatio:`${ratio.w}/${ratio.h}`}}><img draggable={false} src={p.url} style={{left:`${50+p.x*50}%`,top:`${50+p.y*50}%`,width:`${p.width*scale*100*p.zoom}%`,height:`${p.height*scale*ar*100*p.zoom}%`,transform:`translate(-50%,-50%) rotate(${p.rotation}deg)`}}/>{showGuides&&guides.map(g=><div key={g.id} className={`guide ${g.axis}`} style={{[g.axis==='x'?'left':'top']:`${g.position}%`,background:guideColor,opacity:guideOpacity}}/>)}</div>
}

type CardProps={p:Photo;active:boolean;setActive:(id:string,modifiers:{ctrl:boolean;shift:boolean})=>void;checkpoint:(force?:boolean)=>void;ratio:Ratio;guides:Guide[];showGuides:boolean;guideColor:string;guideOpacity:number;min:{w:number,h:number};update:(id:string,c:Partial<Photo>)=>void;remove:(id:string)=>void;localFill:(p:Photo)=>void;aiFill:(p:Photo)=>void;aiBusy:boolean;openPreview:(id:string)=>void;setGuide:(id:string,pos:number)=>void};
function PhotoCard({p,active,setActive,checkpoint,ratio,guides,showGuides,guideColor,guideOpacity,min,update,remove,localFill,aiFill,aiBusy,openPreview,setGuide}:CardProps){
 const frame=React.useRef<HTMLDivElement>(null), drag=React.useRef<{x:number;y:number;ox:number;oy:number}|null>(null); const g=geometry(p,ratio); const bad=(g.width < min.w)||(g.height < min.h);
 const d=oriented(p), ar=ratio.w/ratio.h, displayScale=Math.max(1/d.w,(1/ar)/d.h);
 const renderedW=d.w*displayScale*p.zoom, renderedH=d.h*displayScale*ar*p.zoom;
 const hasGaps=photoHasGaps(p,ratio);
 const maxX=Math.max(0,renderedW-1), maxY=Math.max(0,renderedH-1);
 const setZoom=(zoom:number)=>{const allowGaps=zoom<1||p.allowGaps;update(p.id,{zoom,allowGaps,x:clamp(p.x,allowGaps?-2:-Math.max(0,d.w*displayScale*zoom-1),allowGaps?2:Math.max(0,d.w*displayScale*zoom-1)),y:clamp(p.y,allowGaps?-2:-Math.max(0,d.h*displayScale*ar*zoom-1),allowGaps?2:Math.max(0,d.h*displayScale*ar*zoom-1))})};
 const onMove=(e:React.PointerEvent)=>{if(!drag.current||!frame.current)return;const r=frame.current.getBoundingClientRect();update(p.id,{x:clamp(drag.current.ox+(e.clientX-drag.current.x)/(r.width/2),p.allowGaps?-2:-maxX,p.allowGaps?2:maxX),y:clamp(drag.current.oy+(e.clientY-drag.current.y)/(r.height/2),p.allowGaps?-2:-maxY,p.allowGaps?2:maxY)})};
 return <article className={active?'card active-photo':'card'} onPointerDown={e=>setActive(p.id,{ctrl:e.ctrlKey||e.metaKey,shift:e.shiftKey})} onWheel={e=>{if(!e.shiftKey)return;e.preventDefault();checkpoint(false);setZoom(clamp(p.zoom*(e.deltaY>0?.99:1.01),.25,5))}}>
   <div ref={frame} className={p.allowGaps?'frame allow-gaps':'frame'} style={{aspectRatio:`${ratio.w}/${ratio.h}`}} onDoubleClick={e=>{e.stopPropagation();drag.current=null;openPreview(p.id)}} onPointerDown={e=>{checkpoint();(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);drag.current={x:e.clientX,y:e.clientY,ox:p.x,oy:p.y}}} onPointerMove={onMove} onPointerUp={()=>drag.current=null}>
     <button className="preview-button" title="Открыть крупно" aria-label="Открыть фотографию крупно" onPointerDown={e=>e.stopPropagation()} onClick={e=>{e.stopPropagation();openPreview(p.id)}}>⛶</button>
     <img draggable={false} src={p.url} style={{left:`${50+p.x*50}%`,top:`${50+p.y*50}%`,width:`${p.width*displayScale*100*p.zoom}%`,height:`${p.height*displayScale*ar*100*p.zoom}%`,transform:`translate(-50%,-50%) rotate(${p.rotation}deg)`}}/>
     {showGuides&&guides.map(guide=><div key={guide.id} className={`guide ${guide.axis}`} style={{[guide.axis==='x'?'left':'top']:`${guide.position}%`,background:guideColor,opacity:guideOpacity}} onPointerDown={e=>{e.stopPropagation();(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)}} onPointerMove={e=>{if(e.buttons&&frame.current){const r=frame.current.getBoundingClientRect();setGuide(guide.id,clamp(guide.axis==='x'?(e.clientX-r.left)/r.width*100:(e.clientY-r.top)/r.height*100,0,100))}}}/>) }
   </div>
   <div className="meta"><div><b title={p.file.name}>{p.file.name}</b><span>{p.width} × {p.height} px</span><strong className={bad?'warn':''}>{bad?'⚠ ':''}{g.width} × {g.height} px</strong></div><button onClick={()=>remove(p.id)}>×</button></div>
   <div className="controls"><input type="range" min=".25" max="5" step=".01" value={p.zoom} onPointerDown={()=>checkpoint()} onChange={e=>setZoom(+e.target.value)}/>{hasGaps&&<button className="local-fill" title="Бесплатно продолжить фон в браузере" onPointerDown={e=>e.stopPropagation()} onClick={e=>{e.stopPropagation();localFill(p)}}>▧</button>}{hasGaps&&<button className="ai-fill" disabled={aiBusy} title="Дорисовать сложные области с Magnific (расходует кредиты)" onPointerDown={e=>e.stopPropagation()} onClick={e=>{e.stopPropagation();aiFill(p)}}>{aiBusy?'…':'✦'}</button>}</div>
 </article>
}
createRoot(document.getElementById('root')!).render(<App/>);
