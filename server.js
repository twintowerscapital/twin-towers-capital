const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const url = require('url');

const ROOT = __dirname, DATA_DIR = path.join(ROOT, 'data'), UPLOAD_DIR = path.join(ROOT, 'uploads');
const DB = path.join(DATA_DIR, 'site.json'), PORT = Number(process.env.PORT || 3000);
fs.mkdirSync(DATA_DIR, { recursive: true }); fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const initial = { texts:{ku:{},ar:{},en:{}}, gallery:[], apartments:[], settings:{}, sections:{} };
if (!fs.existsSync(DB)) fs.writeFileSync(DB, JSON.stringify(initial, null, 2));
const sessions = new Map();
const hash = (p, salt=crypto.randomBytes(16).toString('hex')) => ({salt, hash:crypto.scryptSync(p,salt,64).toString('hex')});
let secret = process.env.TTC_ADMIN_PASSWORD || 'Twin1234';
let storedAuth = null; try { storedAuth = JSON.parse(fs.readFileSync(DB,'utf8')).adminHash; } catch {}
const adminHash = process.env.TTC_ADMIN_PASSWORD
  ? hash(process.env.TTC_ADMIN_PASSWORD)
  : (storedAuth || hash(secret));
function read(){ try{const v=JSON.parse(fs.readFileSync(DB,'utf8')); return {...initial,...v,texts:{...initial.texts,...(v.texts||{})},gallery:Array.isArray(v.gallery)?v.gallery:[]};}catch{return initial;} }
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
    if(req.method==='POST'&&p==='/api/login'){const b=await body(req); if(!crypto.timingSafeEqual(Buffer.from(hash(b.password||'',adminHash.salt).hash),Buffer.from(adminHash.hash))) return json(res,401,{error:'Invalid password'}); const token=crypto.randomBytes(32).toString('hex');sessions.set(token,true);res.setHeader('Set-Cookie',`ttc_session=${token}; HttpOnly; SameSite=Lax; Path=/`);return json(res,200,{ok:true});}
    if(req.method==='POST'&&p==='/api/logout'){const m=(req.headers.cookie||'').match(/ttc_session=([^;]+)/);if(m)sessions.delete(m[1]);res.setHeader('Set-Cookie','ttc_session=; Max-Age=0; Path=/');return json(res,200,{ok:true});}
    if(req.method==='POST'&&p==='/api/password'){if(!cookie(req))return json(res,401,{error:'Unauthorized'});const b=await body(req);const current=hash(b.current||'',adminHash.salt).hash;if(current!==adminHash.hash)return json(res,401,{error:'Current password is incorrect'});if(!b.password||b.password.length<8)return json(res,400,{error:'Password must be at least 8 characters'});Object.assign(adminHash,hash(b.password));const saved=read();saved.adminHash=adminHash;write(saved);return json(res,200,{ok:true});}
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
      write(merged);
      return json(res,200,{ok:true});
    }
    if(req.method==='POST'&&p==='/api/upload'){if(!cookie(req))return json(res,401,{error:'Unauthorized'});const b=await body(req);if(!/^data:image\/(jpeg|png|webp|gif);base64,/.test(b.data||''))return json(res,400,{error:'Only image uploads are allowed'});const ext=(b.data.match(/^data:image\/(jpeg|png|webp|gif)/)||[])[1].replace('jpeg','jpg');const name=crypto.randomBytes(12).toString('hex')+'.'+ext;fs.writeFileSync(path.join(UPLOAD_DIR,name),Buffer.from(b.data.split(',')[1],'base64'));return json(res,200,{url:'/uploads/'+name});}
    if(req.method==='GET'){const requested=p==='/'?'index.html':decodeURIComponent(p.replace(/^\/+/,''));let f=safeFile(requested);if(f&&fs.existsSync(f)&&fs.statSync(f).isFile()){res.writeHead(200,{'Content-Type':mime[path.extname(f).toLowerCase()]||'application/octet-stream'});return fs.createReadStream(f).pipe(res);}}
    res.writeHead(404);res.end('Not found');
  }catch(e){console.error(e);json(res,500,{error:'Server error'});}
});
server.listen(PORT,()=>console.log(`Twin Towers Capital: http://localhost:${PORT}`));
