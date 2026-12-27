const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const url = require('url');

const ROOT = __dirname, DATA_DIR = path.join(ROOT, 'data'), UPLOAD_DIR = process.env.TTC_UPLOAD_DIR ? path.resolve(process.env.TTC_UPLOAD_DIR) : path.join(ROOT, 'uploads');
const DB = process.env.TTC_DATA_FILE ? path.resolve(process.env.TTC_DATA_FILE) : path.join(DATA_DIR, 'site.json'), PORT = Number(process.env.PORT || 3000);
fs.mkdirSync(DATA_DIR, { recursive: true }); fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const initial = { texts:{ku:{},ar:{},en:{}}, gallery:[], apartments:[], settings:{}, sections:{} };
const DIGIT_MAP = {
  '٠':'0','١':'1','٢':'2','٣':'3','٤':'4','٥':'5','٦':'6','٧':'7','٨':'8','٩':'9',
  '۰':'0','۱':'1','۲':'2','۳':'3','۴':'4','۵':'5','۶':'6','۷':'7','۸':'8','۹':'9',
};
function normalizeDigitsDeep(value){
  if(typeof value==='string') return value.replace(/[٠-٩۰-۹]/g,ch=>DIGIT_MAP[ch]||ch);
  if(Array.isArray(value)) return value.map(normalizeDigitsDeep);
  if(value&&typeof value==='object'){const out={};for(const [k,v] of Object.entries(value)) out[k]=normalizeDigitsDeep(v);return out;}
  return value;
}
if (!fs.existsSync(DB)) fs.writeFileSync(DB, JSON.stringify(initial, null, 2));
const sessions = new Map();
const hash = (p, salt=crypto.randomBytes(16).toString('hex')) => ({salt, hash:crypto.scryptSync(p,salt,64).toString('hex')});
const envAdminPassword = process.env.TTC_ADMIN_PASSWORD || '';
let storedAuth = null; try { storedAuth = JSON.parse(fs.readFileSync(DB,'utf8')).adminHash; } catch {}
const adminHash = envAdminPassword ? hash(envAdminPassword) : (storedAuth && storedAuth.salt && storedAuth.hash ? storedAuth : null);
function mergeNonEmpty(base, patch){
  if(patch===''||patch===null||patch===undefined) return base;
  if(Array.isArray(patch)) return patch.length?patch:base;
  if(patch&&typeof patch==='object'){
    const out=(base&&typeof base==='object'&&!Array.isArray(base))?{...base}:{};
    for(const [k,val] of Object.entries(patch)) out[k]=mergeNonEmpty(out[k],val);
    return out;
  }
  return patch;
}
function read(){
  try{
    const v=JSON.parse(fs.readFileSync(DB,'utf8'));
    const out=mergeNonEmpty(initial,v);
    out.texts=deepMerge({ku:{},ar:{},en:{}},out.texts||{});
    for(const l of ['ku','ar','en']) if(!out.texts[l]||typeof out.texts[l]!=='object'||Array.isArray(out.texts[l])) out.texts[l]={};
    const hidden=new Set((Array.isArray(v.galleryHidden)?v.galleryHidden:[]).filter(x=>typeof x==='string'));
    const raw=(Array.isArray(v.gallery)&&v.gallery.length?v.gallery:out.gallery)||[];
    const seen=new Set();
    out.gallery=raw.map(x=>typeof x==='string'?x:(x&&(x.public_url||x.src||x.url||x.data||x.image))||'').filter(x=>x&&!hidden.has(x)&&!seen.has(x)&&seen.add(x));
    return normalizeDigitsDeep(out);
  }catch{return initial;}
}
function write(v){
  const tmp = DB + '.tmp';
  const payload = JSON.stringify(v, null, 2);
  fs.writeFileSync(tmp, payload, { encoding: 'utf8', flag: 'w' });
  fs.renameSync(tmp, DB);
}
function deepMerge(base, patch){
  if(Array.isArray(patch)) return patch;
  if(patch && typeof patch==='object'){
    const out = (base && typeof base==='object' && !Array.isArray(base)) ? {...base} : {};
    for(const [key,value] of Object.entries(patch)) out[key] = deepMerge(out[key], value);
    return out;
  }
  return patch;
}
function cookie(req){ const m=(req.headers.cookie||'').match(/ttc_session=([^;]+)/); return m&&sessions.get(m[1]); }
function json(res, code, body){res.writeHead(code, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(body));}
function body(req){return new Promise((resolve,reject)=>{let b='';req.on('data',x=>{b+=x;if(b.length>12e6) reject(Error('Payload too large'));});req.on('end',()=>{try{resolve(JSON.parse(b||'{}'));}catch(e){reject(e);}});});}
function safeFile(p){const f=path.resolve(ROOT,p); const base=path.resolve(ROOT)+path.sep; return f.startsWith(base) ? f : null;}
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.webp':'image/webp','.jpeg':'image/jpeg','.jpg':'image/jpeg','.png':'image/png','.svg':'image/svg+xml','.txt':'text/plain'};
const server=http.createServer(async(req,res)=>{
  const u=url.parse(req.url,true), p=u.pathname;
  try{
    if(req.method==='GET'&&p==='/api/content') return json(res,200,read());
    if(req.method==='GET'&&p==='/api/me') return json(res,200,{authenticated:!!cookie(req)});
    if(req.method==='POST'&&p==='/api/login'){if(!adminHash)return json(res,503,{error:'Admin password is not configured'});const b=await body(req);const a=Buffer.from(hash(b.password||'',adminHash.salt).hash), c=Buffer.from(adminHash.hash);if(a.length!==c.length||!crypto.timingSafeEqual(a,c))return json(res,401,{error:'Invalid password'});const token=crypto.randomBytes(32).toString('hex');sessions.set(token,true);res.setHeader('Set-Cookie',`ttc_session=${token}; HttpOnly; SameSite=Lax; Path=/`);return json(res,200,{ok:true});}
    if(req.method==='POST'&&p==='/api/logout'){const m=(req.headers.cookie||'').match(/ttc_session=([^;]+)/);if(m)sessions.delete(m[1]);res.setHeader('Set-Cookie','ttc_session=; Max-Age=0; Path=/');return json(res,200,{ok:true});}
    if(req.method==='POST'&&p==='/api/password'){if(!cookie(req))return json(res,401,{error:'Unauthorized'});if(!adminHash)return json(res,503,{error:'Admin password is not configured'});const b=await body(req);const current=hash(b.current||'',adminHash.salt).hash;if(current!==adminHash.hash)return json(res,401,{error:'Current password is incorrect'});if(!b.password||b.password.length<8)return json(res,400,{error:'Password must be at least 8 characters'});Object.assign(adminHash,hash(b.password));const saved=read();saved.adminHash={salt:adminHash.salt,hash:adminHash.hash};write(saved);return json(res,200,{ok:true});}
    if(req.method==='POST'&&p==='/api/content'){
      if(!cookie(req))return json(res,401,{error:'Unauthorized'});
      const b=await body(req);
      if(!b||typeof b!=='object'||Array.isArray(b))return json(res,400,{error:'Invalid content'});
      const old=read();
      const merged=deepMerge(old,b);
      merged.texts=deepMerge({ku:{},ar:{},en:{}}, merged.texts||{});
      for(const lang of ['ku','ar','en']) if(!merged.texts[lang]||typeof merged.texts[lang]!=='object'||Array.isArray(merged.texts[lang])) merged.texts[lang]={};
      if(!Array.isArray(merged.gallery)) merged.gallery=old.gallery;
      if(!Array.isArray(merged.apartments)) merged.apartments=old.apartments;
      write(normalizeDigitsDeep(merged));
      return json(res,200,{ok:true});
    }
    if(req.method==='GET'&&p==='/api/gallery/status'){if(!cookie(req))return json(res,401,{error:'Unauthorized'});return json(res,200,{ok:true,configured:false,bucket:'gallery',rows:[],objects:[],broken:[],orphans:[],mismatches:[],savedBroken:[],error:null});}
    if(/^\/api\/gallery\/(link|restore|reorder|delete)$/.test(p)&&req.method==='POST'){if(!cookie(req))return json(res,401,{error:'Unauthorized'});return json(res,503,{error:'Supabase Storage is not configured in the local development server'});}
    if(req.method==='POST'&&p==='/api/upload'){if(!cookie(req))return json(res,401,{error:'Unauthorized'});const b=await body(req);if(!/^data:image\/(jpeg|png|webp|gif);base64,/.test(b.data||''))return json(res,400,{error:'Only image uploads are allowed'});const ext=(b.data.match(/^data:image\/(jpeg|png|webp|gif)/)||[])[1].replace('jpeg','jpg');const name=crypto.randomBytes(12).toString('hex')+'.'+ext;fs.writeFileSync(path.join(UPLOAD_DIR,name),Buffer.from(b.data.split(',')[1],'base64'));return json(res,200,{url:'/uploads/'+name});}
    if(req.method==='GET'&&p.startsWith('/uploads/')){
      let name;
      try{name=decodeURIComponent(p.slice('/uploads/'.length));}catch{return json(res,404,{error:'Not found'});}
      if(!name||name==='.'||name==='..'||name.includes('/')||name.includes('\\')||path.basename(name)!==name)return json(res,404,{error:'Not found'});
      const base=path.resolve(UPLOAD_DIR)+path.sep;
      const file=path.resolve(UPLOAD_DIR,name);
      if(!file.startsWith(base)||!fs.existsSync(file)||!fs.statSync(file).isFile())return json(res,404,{error:'Not found'});
      res.writeHead(200,{'Content-Type':mime[path.extname(file).toLowerCase()]||'application/octet-stream','Cache-Control':'public, max-age=31536000, immutable'});
      return fs.createReadStream(file).pipe(res);
    }
    if(req.method==='GET'){
      const rawPath=decodeURIComponent(p);
      const requested=rawPath==='/'?'index.html':rawPath.replace(/^\/+/,'');
      if(!rawPath||rawPath.includes('..')||rawPath.includes('\\')||/^(server\.js|build\.js|package(-lock)?\.json|\.git(\/|$)|functions(\/|$)|\.wrangler(\/|$))/.test(requested)){res.writeHead(404);return res.end('Not found');}
      let f=safeFile(requested);if(f&&fs.existsSync(f)&&fs.statSync(f).isFile()){res.writeHead(200,{'Content-Type':mime[path.extname(f).toLowerCase()]||'application/octet-stream'});return fs.createReadStream(f).pipe(res);}
    }
    res.writeHead(404);res.end('Not found');
  }catch(e){console.error(e);json(res,500,{error:'Server error'});}
});
server.listen(PORT,()=>console.log(`Twin Towers Capital: http://localhost:${PORT}`));
