import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source=fs.readFileSync('sw.js','utf8');
const origin='https://abhi1809sh.github.io';
const dashboard=origin+'/parkpulse/';

async function simulate({payloadUrl='./',windows=[],navigateFails=false}={}){
  const handlers={};
  const opened=[];
  const focused=[];
  const navigated=[];
  let closed=false;
  let completion;
  const clients=windows.map(url=>({
    url,
    focus:async()=>{focused.push(url)},
    navigate:async target=>{
      navigated.push(target);
      if(navigateFails)throw new Error('Simulated navigation failure');
      return {url:target};
    }
  }));
  const self={
    location:{origin},
    registration:{scope:dashboard},
    clients:{
      matchAll:async()=>clients,
      openWindow:async url=>{opened.push(url);return {url}}
    },
    addEventListener:(event,listener)=>{handlers[event]=listener}
  };
  vm.runInNewContext(source,{self,URL,console},{filename:'sw.js'});
  assert.equal(typeof handlers.notificationclick,'function');
  handlers.notificationclick({
    notification:{data:{url:payloadUrl},close:()=>{closed=true}},
    waitUntil:promise=>{completion=promise}
  });
  assert(completion,'Click handler must keep service worker alive with waitUntil');
  await completion;
  assert(closed,'Notification must be dismissed');
  return {opened,focused,navigated};
}

let result=await simulate({payloadUrl:'./'});
assert.deepEqual(result.opened,[dashboard],'Relative sender link must not open github.io/');
console.log('✓ Old relative notification opens /parkpulse/ dashboard, not root 404');

result=await simulate({payloadUrl:'/'});
assert.deepEqual(result.opened,[dashboard]);
result=await simulate({payloadUrl:'https://example.com/malicious'});
assert.deepEqual(result.opened,[dashboard]);
console.log('✓ Root and external notification links are ignored safely');

result=await simulate({payloadUrl:'./?park=bike',windows:[dashboard+'?park=bike']});
assert.deepEqual(result.navigated,[dashboard]);
assert.equal(result.focused.length,1);
assert.deepEqual(result.opened,[]);
console.log('✓ Running ParkPulse app focuses and navigates to Home dashboard');

result=await simulate({windows:[origin+'/other-app/']});
assert.deepEqual(result.opened,[dashboard]);
assert.equal(result.focused.length,0);
console.log('✓ A different app on the same GitHub Pages origin is never reused');

result=await simulate({windows:[dashboard+'?park=car'],navigateFails:true});
assert.deepEqual(result.opened,[dashboard]);
console.log('✓ Failed existing window navigation opens dashboard as fallback');

console.log('ParkPulse notification navigation tests passed.');
