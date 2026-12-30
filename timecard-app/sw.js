const CACHE='kobatech-timecard-v5';
const ROOT=new URL('./',self.registration.scope);
const FILES=['./','./index.html','./style.css?v=4','./model.js?v=3','./rc-pdf.js?v=1','./app.js?v=4','./manifest.webmanifest','./icon-192.png','./icon-512.png'];
const urls=new Set(FILES.map(p=>new URL(p,ROOT).href));
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll([...urls].map(url=>new Request(url,{cache:'reload'})))).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil((async()=>{for(const k of await caches.keys())if(k.startsWith('kobatech-timecard-')&&k!==CACHE)await caches.delete(k);await self.clients.claim();})()));
self.addEventListener('fetch',e=>{
 const req=e.request,url=new URL(req.url);
 if(req.method!=='GET'||url.origin!==ROOT.origin||!url.pathname.startsWith(ROOT.pathname))return;
 if(req.mode==='navigate'){
  e.respondWith(fetch(req).catch(async()=>await (await caches.open(CACHE)).match(new URL('./',ROOT))));return;
 }
 if(urls.has(url.href))e.respondWith((async()=>{const c=await caches.open(CACHE);try{const res=await fetch(req);if(res.ok)await c.put(req,res.clone());return res;}catch{return await c.match(req);}})());
});
