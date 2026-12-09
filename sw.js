/* Static shell only; never cache user data, generated PDFs or file uploads. */
const CACHE='toolbox-shell-v45', ROOT=new URL('./',self.registration.scope);
const CORE=[
 './','./index.html','./shared/shell.js','./shared/shell.css','./shared/shell.css?v=25','./shared/tool-ui.css?v=26',
 './manifest.webmanifest','./icons/app-icon.svg',
 './merchant-calculator/','./merchant-calculator/app.js?v=25','./merchant-calculator/style.css?v=26',
 './receipt/','./receipt/app.js?v=26','./receipt/style.css?v=26',
 './estimate/','./estimate/app.js?v=26','./estimate/style.css?v=25',
 './before-after-tsukurukun/','./before-after-tsukurukun/style.css?v=44','./before-after-tsukurukun/report-pdf.js?v=42','./before-after-tsukurukun/perspective.js?v=44',
 './before-after-tsukurukun/vendor/pdf-lib-1.17.1.min.js','./before-after-tsukurukun/vendor/fontkit-1.1.1.min.js','./before-after-tsukurukun/vendor/mplus-1p-regular.woff','./settings/',
 './checklist/','./checklist/app.js?v=40','./checklist/store.js?v=27','./checklist/photos.js','./checklist/links.js?v=29','./checklist/pdf.js?v=33','./checklist/style.css?v=39','./checklist/reorder.js?v=37',
 './inventory/','./inventory/app.js?v=26','./inventory/style.css?v=26','./inventory/store.js','./inventory/scanner.js',
 './inventory/vendor/zxing-browser-0.2.1.min.js','./inventory/vendor/zxing-library-0.23.0.min.js'
];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(async c=>{for(const p of CORE){try{await c.add(new Request(new URL(p,ROOT),{cache:'reload'}))}catch(_){/* Missing files on first deployment are tolerated */}}})));
self.addEventListener('activate',e=>e.waitUntil((async()=>{for(const k of await caches.keys())if(k.startsWith('toolbox-shell-')&&k!==CACHE)await caches.delete(k);await self.clients.claim()})()));
self.addEventListener('fetch',e=>{
 const q=e.request,u=new URL(q.url);
 if(q.method!=='GET'||u.origin!==self.location.origin||!u.pathname.startsWith(ROOT.pathname))return;
 if(q.mode==='navigate'){
  e.respondWith(fetch(q).then(async r=>{if(r.ok){const c=await caches.open(CACHE);await c.put(q,r.clone())}return r}).catch(()=>caches.match(q).then(x=>x||caches.match(new URL('./',ROOT)))));return;
 }
 if(!/\.(?:css|js|svg|webmanifest|woff)$/i.test(u.pathname))return;
 e.respondWith(caches.match(q).then(cached=>cached||fetch(q).then(async res=>{if(res.ok)(await caches.open(CACHE)).put(q,res.clone());return res})));
});
