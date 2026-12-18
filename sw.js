const CACHE='parkpulse-v26';
const SHELL=['./','./index.html','./app.css','./app.js','./parking-occupant.js','./parking-location.js','./location-control.js','./notification-control.js','./update-control.js','./version.json','./manifest.webmanifest','./icon.svg'];

self.addEventListener('install',event=>{
  event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(SHELL)).then(()=>self.skipWaiting()));
});

self.addEventListener('activate',event=>{
  event.waitUntil((async()=>{
    const keys=await caches.keys();
    await Promise.all(keys.filter(key=>key!==CACHE).map(key=>caches.delete(key)));
    await self.clients.claim();
    const clients=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    await Promise.all(clients.map(client=>client.navigate(client.url).catch(()=>null)));
  })());
});

self.addEventListener('push',event=>{
  let data={};
  try{data=event.data?.json?.()||{}}catch{data={title:'ParkPulse',body:event.data?.text?.()||'Parking availability changed.'}}
  const title=data.title||'ParkPulse';
  const options={
    body:data.body||'Parking availability changed.',
    icon:'./icon.svg',
    data:{url:data.url||'./'}
  };
  event.waitUntil(self.registration.showNotification(title,options));
});

self.addEventListener('notificationclick',event=>{
  event.notification.close();
  // The service worker lives under /parkpulse/. Using origin here opened github.io/ (404).
  // Open the dashboard every time, even when a previous notification contains a bad URL.
  const dashboard=new URL('./',self.registration.scope).href;
  event.waitUntil((async()=>{
    const clients=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    for(const client of clients){
      if(!client.url.startsWith(dashboard))continue;
      try{
        if('navigate' in client)await client.navigate(dashboard);
        await client.focus();
        return;
      }catch(error){
        console.warn('Could not reuse ParkPulse window; opening dashboard instead.',error);
      }
    }
    await self.clients.openWindow(dashboard);
  })());
});

async function networkFirst(request,fallback){
  try{
    const response=await fetch(request,{cache:'no-store'});
    if(response&&response.ok){const copy=response.clone();caches.open(CACHE).then(cache=>cache.put(request,copy));}
    return response;
  }catch(error){
    return (await caches.match(request))||(fallback?await caches.match(fallback):undefined)||Response.error();
  }
}

self.addEventListener('fetch',event=>{
  if(event.request.method!=='GET')return;
  const url=new URL(event.request.url);
  if(url.origin!==self.location.origin)return;

  if(event.request.mode==='navigate'){
    event.respondWith(networkFirst(event.request,'./index.html'));
    return;
  }

  if(/\/(?:app\.js|parking-occupant\.js|parking-location\.js|location-control\.js|notification-control\.js|update-control\.js|version\.json|app\.css|index\.html)$/.test(url.pathname)){
    event.respondWith(networkFirst(event.request));
    return;
  }

  event.respondWith(caches.match(event.request).then(cached=>cached||fetch(event.request).then(response=>{
    if(response&&response.ok){const copy=response.clone();caches.open(CACHE).then(cache=>cache.put(event.request,copy));}
    return response;
  })));
});
