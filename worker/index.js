const MAGNIFIC_BASE='https://api.magnific.com/v1/ai/image-expand/flux-pro';
const ALLOWED_ORIGINS=new Set([
  'https://isbudyukova-create.github.io',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
]);

const cors=(origin)=>({
  'Access-Control-Allow-Origin':ALLOWED_ORIGINS.has(origin)?origin:'https://isbudyukova-create.github.io',
  'Access-Control-Allow-Headers':'Content-Type',
  'Access-Control-Allow-Methods':'POST,GET,OPTIONS',
  'Vary':'Origin',
});

export default {
  async fetch(request,env){
    const origin=request.headers.get('Origin')||'';
    if(request.method==='OPTIONS')return new Response(null,{status:204,headers:cors(origin)});
    if(!ALLOWED_ORIGINS.has(origin))return Response.json({error:'Origin not allowed'},{status:403,headers:cors(origin)});
    if(!env.MAGNIFIC_API_KEY)return Response.json({error:'Service is not configured'},{status:503,headers:cors(origin)});
    const url=new URL(request.url);
    let target;
    let init={headers:{'x-magnific-api-key':env.MAGNIFIC_API_KEY}};
    if(request.method==='POST'&&url.pathname==='/expand'){
      const body=await request.json();
      const edges=['left','right','top','bottom'];
      if(typeof body.image!=='string'||!edges.every(key=>Number.isInteger(body[key])&&body[key]>=0&&body[key]<=2048)){
        return Response.json({error:'Invalid expand request'},{status:400,headers:cors(origin)});
      }
      target=MAGNIFIC_BASE;
      init={...init,method:'POST',headers:{...init.headers,'Content-Type':'application/json'},body:JSON.stringify({
        image:body.image,
        prompt:body.prompt||'Continue the neutral studio portrait background and clothing naturally. Preserve the person, face, uniform, lighting and colors exactly.',
        left:body.left,right:body.right,top:body.top,bottom:body.bottom,
      })};
    }else if(request.method==='GET'&&(url.pathname.startsWith('/task/')||url.pathname.startsWith('/result/'))){
      const wantsResult=url.pathname.startsWith('/result/');
      const taskId=url.pathname.slice(wantsResult?8:6);
      if(!/^[a-zA-Z0-9-]+$/.test(taskId))return Response.json({error:'Invalid task id'},{status:400,headers:cors(origin)});
      target=`${MAGNIFIC_BASE}/${taskId}`;
      if(wantsResult){
        const statusResponse=await fetch(target,init);
        const statusPayload=await statusResponse.json();
        const generated=statusPayload?.data?.generated?.[0];
        if(!statusResponse.ok)return Response.json(statusPayload,{status:statusResponse.status,headers:cors(origin)});
        if(!generated)return Response.json(statusPayload,{status:202,headers:cors(origin)});
        const imageResponse=await fetch(generated);
        const headers=new Headers(cors(origin));
        headers.set('Content-Type',imageResponse.headers.get('Content-Type')||'image/jpeg');
        return new Response(imageResponse.body,{status:imageResponse.status,headers});
      }
    }else{
      return Response.json({error:'Not found'},{status:404,headers:cors(origin)});
    }
    const response=await fetch(target,init);
    const headers=new Headers(cors(origin));
    headers.set('Content-Type',response.headers.get('Content-Type')||'application/json');
    return new Response(response.body,{status:response.status,headers});
  },
};

