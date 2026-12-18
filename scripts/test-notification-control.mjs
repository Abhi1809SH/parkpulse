import assert from 'node:assert/strict';
import fs from 'node:fs';

const calls=[];
const store=new Map();
const keyName='parkpulse.pushVapidKey';
let currentSubscription=null;
let subscribed=0;
let unsubscribed=0;
let session={access_token:'test-only'};
let failPreferenceSaveOnce=false;
const mockSupabase={
  auth:{
    getSession:async()=>({data:{session}}),
    onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})
  },
  rpc:async(name,args={})=>{
    calls.push({name,args});
    if(name==='set_my_push_preferences'&&failPreferenceSaveOnce){
      failPreferenceSaveOnce=false;
      return {data:null,error:new Error('Temporary network failure')};
    }
    if(name==='get_my_push_preferences')return {data:{car_alerts:true,bike_alerts:false},error:null};
    if(name==='has_my_push_subscription')return {data:true,error:null};
    return {data:true,error:null};
  }
};

globalThis.__testCreateClient=()=>mockSupabase;
globalThis.localStorage={
  getItem:key=>store.get(key)??null,
  setItem:(key,value)=>store.set(key,String(value)),
  removeItem:key=>store.delete(key)
};
globalThis.Notification={permission:'granted',requestPermission:async()=>Notification.permission};
globalThis.PushManager=function PushManager(){};
globalThis.document={getElementById:()=>null};
Object.defineProperty(globalThis,'navigator',{configurable:true,value:{
  userAgent:'ParkPulse-test',
  serviceWorker:{get ready(){return Promise.resolve({pushManager})}}
}});

const pushManager={
  getSubscription:async()=>currentSubscription,
  subscribe:async options=>{
    subscribed++;
    currentSubscription=makeSubscription('new-endpoint',options.applicationServerKey);
    return currentSubscription;
  }
};

function makeSubscription(endpoint,applicationServerKey){
  return {
    endpoint,
    options:{applicationServerKey},
    toJSON:()=>({keys:{p256dh:'a'.repeat(44),auth:'b'.repeat(24)}}),
    unsubscribe:async()=>{
      unsubscribed++;
      currentSubscription=null;
      return true;
    }
  };
}

const source=fs.readFileSync('notification-control.js','utf8')
  .replace(/^import \{ createClient \} from .*;\r?\n/,'const createClient=globalThis.__testCreateClient;\n');
const notification=await import('data:text/javascript,'+encodeURIComponent(source));
const currentKey=notification.urlBase64ToUint8Array(notification.VAPID_PUBLIC_KEY);
const oldKey=new Uint8Array(currentKey);
oldKey[12]^=1;

assert.equal(notification.subscriptionUsesCurrentVapidKey(makeSubscription('current',currentKey)),true);
assert.equal(notification.subscriptionUsesCurrentVapidKey(makeSubscription('outdated',oldKey)),false);
assert.equal(notification.subscriptionUsesCurrentVapidKey(null),false);

currentSubscription=makeSubscription('old-endpoint',oldKey);
assert.equal(await notification.refreshNotificationStatus(),'enabled');
assert.equal(unsubscribed,1,'old VAPID subscription must be removed');
assert.equal(subscribed,1,'replacement subscription must be created');
assert.equal(notification.subscriptionUsesCurrentVapidKey(currentSubscription),true);
assert.equal(store.get(keyName),notification.VAPID_PUBLIC_KEY);
assert.equal(store.has('parkpulse.pendingPushPreferences'),false,'restored preferences should not remain pending');
assert(calls.some(call=>call.name==='save_my_push_subscription'&&call.args.p_endpoint==='new-endpoint'));
assert(calls.some(call=>call.name==='set_my_push_preferences'&&call.args.p_endpoint==='new-endpoint'&&call.args.p_car_alerts===true&&call.args.p_bike_alerts===false));
assert(calls.some(call=>call.name==='remove_my_push_subscription'&&call.args.p_endpoint==='old-endpoint'));
console.log('✓ Existing subscription rotates to the active VAPID key with Car/Bike choices preserved');

assert.equal(await notification.refreshNotificationStatus(),'enabled');
assert.equal(subscribed,1,'fresh subscription must not be recreated on each refresh');
console.log('✓ Repeated status refresh does not resubscribe');

currentSubscription=makeSubscription('second-old-endpoint',oldKey);
failPreferenceSaveOnce=true;
const originalWarn=console.warn;
console.warn=()=>{};
assert.equal(await notification.refreshNotificationStatus(),'disabled');
console.warn=originalWarn;
assert.equal(store.has('parkpulse.pendingPushPreferences'),true);
assert.equal(notification.subscriptionUsesCurrentVapidKey(currentSubscription),true);
assert.equal(await notification.refreshNotificationStatus(),'enabled');
assert.equal(store.has('parkpulse.pendingPushPreferences'),false);
console.log('✓ Interrupted preference restoration retries after a temporary backend failure');

store.delete(keyName);
assert.equal(notification.subscriptionUsesCurrentVapidKey({options:{},endpoint:'unknown'}),false);
store.set(keyName,notification.VAPID_PUBLIC_KEY);
assert.equal(notification.subscriptionUsesCurrentVapidKey({options:{},endpoint:'unknown'}),true);
console.log('✓ Browsers without applicationServerKey use the confirmed registration marker');

session=null;
currentSubscription=makeSubscription('old-when-logged-out',oldKey);
assert.equal(await notification.refreshNotificationStatus(),'disabled');
assert.equal(unsubscribed,2,'logged-out status refresh must not disturb existing subscriptions');
console.log('✓ Signed-out refresh cannot migrate an owned push subscription');

session={access_token:'test-only'};
currentSubscription=null;
assert.equal(await notification.refreshNotificationStatus(),'disabled');
assert.equal(subscribed,2,'disabled notifications stay disabled');
console.log('✓ Previously disabled users are not subscribed automatically');

await notification.enableNotifications();
assert.equal(subscribed,3,'opt-in should subscribe when permission is granted');
console.log('✓ Explicit opt-in creates and saves a subscription');

console.log('Notification subscription tests passed.');
