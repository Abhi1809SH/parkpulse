import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { occupiedNameLabel } from './parking-occupant.js';

const SUPABASE_URL='https://qogvbexjjipuduhppaup.supabase.co';
const SUPABASE_KEY='sb_publishable_muMrKfVXCTNTT9pia2r7wg_4pyesv4g';
const supabase=createClient(SUPABASE_URL,SUPABASE_KEY,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}});
const $=id=>document.getElementById(id);
const state={user:null,profile:null,spaces:[],sessions:[],synced:false,online:navigator.onLine,loadSeq:0,channel:null,parkingType:'car',claiming:null,loading:false,location:null,adminRecoveryRequestId:null,adminRecoveryConfirmed:false,adminRecoveryAccessUserId:null,adminRecoveryAccessSeq:0};
let refreshTimer=null,heartbeatTimer=null;
const HEARTBEAT_MS=15000;
const LOCATION_MAX_AGE_MS=120000;
const LOCATION_MAX_ACCURACY_M=250;
const LOCATION_TOGGLE_KEY='parkpulse.locationEnabled';

function toast(msg){$('toast').textContent=msg;$('toast').classList.remove('hidden');clearTimeout(window.__toastT);window.__toastT=setTimeout(()=>$('toast').classList.add('hidden'),2800)}
function setAuthStatus(msg,bad=false){const el=$('authStatus');el.textContent=msg;el.classList.remove('hidden','bad');if(bad)el.classList.add('bad')}
function clearAuthStatus(){$('authStatus').classList.add('hidden')}
function setView(name){document.querySelectorAll('.view').forEach(v=>v.classList.toggle('active',v.id===name));document.querySelectorAll('.nav button').forEach(b=>b.classList.toggle('on',b.dataset.go===name));if(name==='map')renderMap();if(name==='profile')refreshLocationPermissionStatus();window.scrollTo({top:0,behavior:'smooth'})}
document.querySelectorAll('[data-go]').forEach(b=>b.addEventListener('click',()=>setView(b.dataset.go)));

function cleanPhone(v){let d=String(v||'').replace(/\D/g,'');if(d.startsWith('00'))d=d.slice(2);if(d.length===10)d='91'+d;if(d.length<10||d.length>15)return null;return '+'+d}
function validPassword(v){return String(v||'').length>=8}
function locationUsageEnabled(){return localStorage.getItem(LOCATION_TOGGLE_KEY)!=='false'}
function locationErrorMessage(error){if(error?.message==='LOCATION_DISABLED')return 'Location is turned off in ParkPulse. Enable it from Profile to park.';if(!navigator.geolocation)return 'Location is not available on this device.';if(error?.code===1)return 'Allow location access to park. You can still view availability.';if(error?.code===2)return 'Could not determine your location. Please try again.';return 'Location check took too long. Please try again.'}
function readLocation(options){return new Promise((resolve,reject)=>navigator.geolocation.getCurrentPosition(pos=>resolve({latitude:pos.coords.latitude,longitude:pos.coords.longitude,accuracy:pos.coords.accuracy,capturedAt:Date.now()}),reject,options))}
function setLocationPermissionUI(status){const btn=$('locationPermissionBtn'),copy=$('locationPermissionCopy');if(!btn||!copy)return;btn.dataset.status=status;btn.classList.remove('enabled','blocked');if(status==='disabled'){btn.textContent='Enable';btn.classList.add('blocked');copy.textContent='Location is disabled in ParkPulse. Tap Enable to use it when parking.';return}if(status==='granted'){btn.textContent='Disable';btn.classList.add('enabled');copy.textContent='Location is enabled. Tap Disable if you want ParkPulse to stop using your location.';return}if(status==='denied'){btn.textContent='Try again';btn.classList.add('blocked');copy.textContent='Location is blocked. Tap here to retry, or enable it in your browser/site settings.';return}if(status==='unsupported'){btn.textContent='Unavailable';copy.textContent='Location is not available in this browser or on this device.';return}btn.textContent='Enable';copy.textContent='Tap Enable so ParkPulse can confirm you are near the office when parking.'}
async function refreshLocationPermissionStatus(){if(!locationUsageEnabled()){setLocationPermissionUI('disabled');return}if(!navigator.geolocation){setLocationPermissionUI('unsupported');return}if(state.location){setLocationPermissionUI('granted');return}if(!navigator.permissions?.query){setLocationPermissionUI('prompt');return}try{const permission=await navigator.permissions.query({name:'geolocation'});setLocationPermissionUI(permission.state);permission.onchange=()=>refreshLocationPermissionStatus()}catch{setLocationPermissionUI('prompt')}}
async function enableLocationAccess(){const btn=$('locationPermissionBtn');if(btn?.dataset.status==='granted'){localStorage.setItem(LOCATION_TOGGLE_KEY,'false');state.location=null;setLocationPermissionUI('disabled');toast('Location disabled in ParkPulse');return}if(!navigator.geolocation){setLocationPermissionUI('unsupported');return toast('Location is not available on this device.')}localStorage.setItem(LOCATION_TOGGLE_KEY,'true');btn.disabled=true;btn.textContent='Checking…';try{const location=await readLocation({enableHighAccuracy:false,maximumAge:LOCATION_MAX_AGE_MS,timeout:6000});state.location=location;setLocationPermissionUI('granted');toast('Location access enabled ✓')}catch(error){setLocationPermissionUI(error?.code===1?'denied':'prompt');toast(locationErrorMessage(error))}finally{btn.disabled=false}}
async function getParkingLocation(){if(!locationUsageEnabled())throw new Error('LOCATION_DISABLED');if(!navigator.geolocation)throw new Error('GEO_UNAVAILABLE');const cached=state.location;if(cached&&Date.now()-cached.capturedAt<=LOCATION_MAX_AGE_MS&&cached.accuracy<=LOCATION_MAX_ACCURACY_M)return cached;let location=await readLocation({enableHighAccuracy:false,maximumAge:LOCATION_MAX_AGE_MS,timeout:3000});if(location.accuracy>LOCATION_MAX_ACCURACY_M)location=await readLocation({enableHighAccuracy:true,maximumAge:0,timeout:6000});state.location=location;setLocationPermissionUI('granted');return location}
async function prewarmLocation(){if(!locationUsageEnabled()){setLocationPermissionUI('disabled');return}if(!navigator.geolocation||!navigator.permissions?.query)return;try{const permission=await navigator.permissions.query({name:'geolocation'});setLocationPermissionUI(permission.state);if(permission.state==='granted')getParkingLocation().catch(()=>{})}catch{}}
async function phoneAuth(payload){const r=await fetch(`${SUPABASE_URL}/functions/v1/phone-auth`,{method:'POST',headers:{'Content-Type':'application/json','apikey':SUPABASE_KEY},body:JSON.stringify(payload)});let data={};try{data=await r.json()}catch{}return {ok:r.ok,data,status:r.status}}
async function acceptSession(s){if(!s?.access_token||!s?.refresh_token)throw new Error('SESSION_MISSING');const {error}=await supabase.auth.setSession({access_token:s.access_token,refresh_token:s.refresh_token});if(error)throw error}
function clearRecoveryCode(){$('shownRecoveryCode').value='';$('recoveryModal').classList.add('hidden')}
function showRecoveryCode(code,{admin=false}={}){$('recoveryEyebrow').textContent=admin?'ADMIN RECOVERY':'SAVE THIS CODE';$('recoveryTitle').textContent=admin?'Employee recovery code':'Your recovery code';$('recoveryCopy').textContent=admin?'Deliver this code only to the verified employee through your approved private channel. It will not be shown again.':'Keep this somewhere safe. You\'ll need it if you ever forget your password.';$('savedRecoveryBtn').textContent=admin?'I\'ve delivered it — close':'I\'ve saved it — continue';$('shownRecoveryCode').value=code;$('recoveryModal').classList.remove('hidden')}
function showAuth(mode='login'){
  ['loginStep','signupStep','recoverStep','adminStep'].forEach(id=>$(id).classList.add('hidden'));
  $('loginTab').classList.remove('on');$('signupTab').classList.remove('on');$('adminModeBtn').classList.remove('hidden');
  if(mode==='login'){$('loginStep').classList.remove('hidden');$('loginTab').classList.add('on');$('authTitle').textContent='Welcome back.';$('authCopy').textContent='Sign in with your mobile number and password.'}
  if(mode==='signup'){$('signupStep').classList.remove('hidden');$('signupTab').classList.add('on');$('authTitle').textContent='Create your account.';$('authCopy').textContent='Just your name, mobile number and a password. No invite code.'}
  if(mode==='recover'){$('recoverStep').classList.remove('hidden');$('adminModeBtn').classList.add('hidden');$('authTitle').textContent='Reset your password.';$('authCopy').textContent='Use the recovery code you saved when you created your account.'}
  if(mode==='admin'){$('adminStep').classList.remove('hidden');$('adminModeBtn').classList.add('hidden');$('authTitle').textContent='Admin sign in.';$('authCopy').textContent='Existing administrators can continue using email and password.'}
  clearAuthStatus();
}

async function login(){const phone=cleanPhone($('loginPhone').value),password=$('loginPassword').value;if(!phone)return setAuthStatus('Enter a valid mobile number.',true);if(!validPassword(password))return setAuthStatus('Password must be at least 8 characters.',true);$('loginBtn').disabled=true;setAuthStatus('Signing in…');try{const {ok,data}=await phoneAuth({action:'login',phone,password});if(!ok){if(data.error==='INVALID_CREDENTIALS')return setAuthStatus('Mobile number or password is incorrect.',true);return setAuthStatus('Could not sign in. Please try again.',true)}await acceptSession(data.session)}catch(e){console.error(e);setAuthStatus('Could not sign in. Please try again.',true)}finally{$('loginBtn').disabled=false}}
async function signup(){const name=$('signupName').value.trim(),phone=cleanPhone($('signupPhone').value),password=$('signupPassword').value,password2=$('signupPassword2').value;if(name.length<2)return setAuthStatus('Enter your name.',true);if(!phone)return setAuthStatus('Enter a valid mobile number.',true);if(!validPassword(password))return setAuthStatus('Use at least 8 characters for your password.',true);if(password!==password2)return setAuthStatus('The passwords do not match.',true);$('signupBtn').disabled=true;setAuthStatus('Creating your account…');try{const {ok,data}=await phoneAuth({action:'signup',name,phone,password});if(!ok){if(data.error==='PHONE_ALREADY_REGISTERED')return setAuthStatus('An account already exists for this mobile number. Sign in or use Forgot password.',true);if(data.error==='WEAK_PASSWORD')return setAuthStatus('Use at least 8 characters for your password.',true);return setAuthStatus('Could not create the account. Please try again.',true)}await acceptSession(data.session);if(data.recovery_code)showRecoveryCode(data.recovery_code)}catch(e){console.error(e);setAuthStatus('Could not create the account. Please try again.',true)}finally{$('signupBtn').disabled=false}}
async function recover(){const phone=cleanPhone($('recoverPhone').value),code=$('recoveryCode').value.trim(),password=$('newPassword').value;if(!phone)return setAuthStatus('Enter a valid mobile number.',true);if(!code)return setAuthStatus('Enter your recovery code.',true);if(!validPassword(password))return setAuthStatus('Use at least 8 characters for your new password.',true);$('recoverBtn').disabled=true;setAuthStatus('Resetting password…');try{const {ok,data}=await phoneAuth({action:'recover',phone,recovery_code:code,new_password:password});if(!ok){if(data.error==='RECOVERY_LOCKED')return setAuthStatus('Too many attempts. Try again in 15 minutes.',true);if(data.error==='INVALID_RECOVERY')return setAuthStatus('Mobile number or recovery code is incorrect.',true);return setAuthStatus('Could not reset the password. Please try again.',true)}await acceptSession(data.session);if(data.recovery_code)showRecoveryCode(data.recovery_code)}catch(e){console.error(e);setAuthStatus('Could not reset the password. Please try again.',true)}finally{$('recoverBtn').disabled=false}}
async function adminLogin(){const email=$('adminEmail').value.trim().toLowerCase(),password=$('adminPassword').value;if(!email||!validPassword(password))return setAuthStatus('Enter your admin email and password.',true);$('adminLoginBtn').disabled=true;setAuthStatus('Signing in…');const {error}=await supabase.auth.signInWithPassword({email,password});$('adminLoginBtn').disabled=false;if(error)setAuthStatus('Admin email or password is incorrect.',true)}
function setAdminRecoveryStatus(message,bad=false){const el=$('adminRecoveryStatus');el.textContent=message;el.classList.remove('hidden','bad');if(bad)el.classList.add('bad')}
function clearAdminRecoveryStatus(){const el=$('adminRecoveryStatus');el.textContent='';el.classList.add('hidden');el.classList.remove('bad')}
function setAdminRecoveryConfirmation(confirmed){state.adminRecoveryConfirmed=confirmed;const btn=$('adminRecoveryConfirmBtn');btn.setAttribute('aria-pressed',String(confirmed));btn.classList.toggle('enabled',confirmed);btn.textContent=confirmed?'Identity verification confirmed ✓':'Confirm identity was verified'}
function resetAdminRecoveryForm(){$('adminRecoveryPhone').value='';$('adminVerificationReference').value='';state.adminRecoveryRequestId=null;$('adminRecoveryBtn').disabled=false;setAdminRecoveryConfirmation(false);clearAdminRecoveryStatus()}
function invalidateAdminRecoveryAccess(){state.adminRecoveryAccessSeq++;state.adminRecoveryAccessUserId=null;$('adminRecoveryPanel').classList.add('hidden');resetAdminRecoveryForm()}
async function requestAdminRecovery(session, payload){
  const response=await fetch(`${SUPABASE_URL}/functions/v1/admin-recovery`,{
    method:payload?'POST':'GET',
    cache:'no-store',
    headers:{'Content-Type':'application/json',apikey:SUPABASE_KEY,Authorization:`Bearer ${session.access_token}`},
    body:payload?JSON.stringify(payload):undefined
  });
  return {ok:response.ok,status:response.status,data:await response.json().catch(()=>null)};
}

async function refreshAdminRecoveryAccess(){
  const userId=state.user?.id;
  if(!userId||state.profile?.role!=='admin')return invalidateAdminRecoveryAccess();
  const seq=++state.adminRecoveryAccessSeq;
  const isCurrent=()=>state.user?.id===userId&&seq===state.adminRecoveryAccessSeq;
  try{
    const {data,error}=await supabase.auth.getSession();
    const session=data?.session;
    if(!isCurrent())return;
    if(error||!session?.access_token||session.user?.id!==userId)return invalidateAdminRecoveryAccess();
    const result=await requestAdminRecovery(session);
    if(!isCurrent())return;
    if(!result.ok||result.data?.allowed!==true)return invalidateAdminRecoveryAccess();
    state.adminRecoveryAccessUserId=userId;
    $('adminRecoveryPanel').classList.remove('hidden');
  }catch{if(isCurrent())invalidateAdminRecoveryAccess()}
}

async function adminResetRecoveryCode(){
  if(state.adminRecoveryRequestId)return;
  const userId=state.user?.id;
  if(!userId||state.adminRecoveryAccessUserId!==userId||state.profile?.role!=='admin')return invalidateAdminRecoveryAccess();
  const phone=cleanPhone($('adminRecoveryPhone').value);
  const reference=$('adminVerificationReference').value.trim();
  if(!phone)return setAdminRecoveryStatus('Enter the employee’s valid registered mobile number.',true);
  if(!/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/.test(reference))return setAdminRecoveryStatus('Enter a case reference with 3 to 64 letters, numbers, periods, hyphens or underscores.',true);
  if(!state.adminRecoveryConfirmed)return setAdminRecoveryStatus('Confirm that the employee’s identity was verified.',true);

  const requestId=crypto.randomUUID();
  state.adminRecoveryRequestId=requestId;
  $('adminRecoveryBtn').disabled=true;
  setAdminRecoveryStatus('Resetting recovery code…');
  const isCurrent=()=>state.user?.id===userId&&state.adminRecoveryRequestId===requestId&&state.adminRecoveryAccessUserId===userId;
  try{
    const {data,error}=await supabase.auth.getSession();
    const session=data?.session;
    if(!isCurrent())return;
    if(error||!session?.access_token||session.user?.id!==userId)return setAdminRecoveryStatus('Your administrator session has expired. Sign in again.',true);
    const result=await requestAdminRecovery(session,{
      phone,verification_reference:reference,identity_verified:true,request_id:requestId
    });
    if(!isCurrent())return;
    if(!result.ok){
      if(result.status===403){toast('Recovery access is no longer available.');return invalidateAdminRecoveryAccess()}
      if(result.status===401)return setAdminRecoveryStatus('Your administrator session has expired. Sign in again.',true);
      const message={
        RECOVERY_IN_PROGRESS:'A recovery or reset is in progress. Wait, then try again.',
        RECOVERY_ACCOUNT_NOT_FOUND:'No employee recovery account matched that mobile number.',
        REQUEST_ALREADY_USED:'This request was already used. Start a new reset to issue another code.'
      }[result.data?.error];
      return setAdminRecoveryStatus(message||'The reset could not be confirmed. Wait, then start a new reset if needed.',true);
    }
    const code=result.data?.recovery_code;
    if(typeof code!=='string'||!code)return setAdminRecoveryStatus('No replacement code was returned. Wait, then start a new reset if needed.',true);
    resetAdminRecoveryForm();
    showRecoveryCode(code,{admin:true});
    toast('Recovery code reset ✓');
  }catch{
    if(isCurrent())setAdminRecoveryStatus('The reset could not be confirmed. Check your connection and wait before retrying.',true);
  }finally{
    if(isCurrent()){
      state.adminRecoveryRequestId=null;
      $('adminRecoveryBtn').disabled=false;
    }
  }
}

$('loginTab').onclick=()=>showAuth('login');$('signupTab').onclick=()=>showAuth('signup');$('forgotBtn').onclick=()=>showAuth('recover');$('backToLoginBtn').onclick=()=>showAuth('login');$('adminModeBtn').onclick=()=>showAuth('admin');$('backFromAdminBtn').onclick=()=>showAuth('login');$('loginBtn').onclick=login;$('signupBtn').onclick=signup;$('recoverBtn').onclick=recover;$('adminLoginBtn').onclick=adminLogin;$('adminRecoveryConfirmBtn').onclick=()=>setAdminRecoveryConfirmation(!state.adminRecoveryConfirmed);$('adminRecoveryBtn').onclick=adminResetRecoveryCode;
$('loginPassword').addEventListener('keydown',e=>{if(e.key==='Enter')login()});$('signupPassword2').addEventListener('keydown',e=>{if(e.key==='Enter')signup()});$('newPassword').addEventListener('keydown',e=>{if(e.key==='Enter')recover()});$('adminPassword').addEventListener('keydown',e=>{if(e.key==='Enter')adminLogin()});
for(const id of ['adminRecoveryPhone','adminVerificationReference'])$(id).addEventListener('input',()=>setAdminRecoveryConfirmation(false));
$('copyRecoveryBtn').onclick=async()=>{try{await navigator.clipboard.writeText($('shownRecoveryCode').value);toast('Recovery code copied ✓')}catch{toast('Select and copy the recovery code.')}};$('savedRecoveryBtn').onclick=clearRecoveryCode;

function currentSession(){return state.sessions.find(s=>s.user_id===state.user?.id&&!s.ended_at)}
function activeForSpace(id){return state.sessions.find(s=>s.space_id===id&&!s.ended_at)}
function spacesOfType(type){return state.spaces.filter(s=>s.is_enabled&&s.vehicle_type===type)}
function freeOfType(type){return spacesOfType(type).filter(s=>!activeForSpace(s.id))}
function minsSince(ts){return Math.max(0,Math.floor((Date.now()-new Date(ts).getTime())/60000))}
function setSyncState(kind){const dot=$('liveDot'),label=$('liveLabel');dot.className='dot';if(kind==='live'){state.synced=true;label.textContent='LIVE · JUST NOW';$('offlineBanner').classList.add('hidden')}else if(kind==='syncing'){state.synced=false;label.textContent='SYNCING';dot.classList.add('warn')}else{state.synced=false;label.textContent='LIVE DATA UNAVAILABLE';dot.classList.add('bad');$('offlineBanner').classList.remove('hidden')}document.querySelectorAll('.spot.free,.mapSlot.free').forEach(b=>b.disabled=!state.synced||!state.online)}

async function loadProfile(){if(!state.user)return;const {data,error}=await supabase.from('profiles').select('display_name,email,phone,role').eq('id',state.user.id).maybeSingle();if(error)console.error(error);state.profile=data||{display_name:'ParkPulse user',email:state.user.email||null,phone:state.user.phone||null,role:'employee'};renderIdentity();if(!state.profile.display_name||state.profile.display_name==='ParkPulse user')showNameSetup()}
function renderIdentity(){const name=state.profile?.display_name||'ParkPulse user';$('hello').textContent=`Hey ${name==='ParkPulse user'?'there':name} 👋`;$('profileName').textContent=name;$('profileContact').textContent=state.profile?.phone||state.profile?.email||'';$('profileRole').textContent=state.profile?.role||'employee';$('avatar').textContent=(name[0]||'P').toUpperCase();refreshAdminRecoveryAccess()}
function showNameSetup(){$('nameModal').classList.remove('hidden');setTimeout(()=>$('setupName').focus(),100)}
async function saveName(){const name=$('setupName').value.trim();if(name.length<2)return toast('Enter your name.');$('saveNameBtn').disabled=true;const {error}=await supabase.rpc('set_my_display_name',{p_display_name:name});$('saveNameBtn').disabled=false;if(error)return toast('Could not save your name.');$('nameModal').classList.add('hidden');await loadProfile();toast('Welcome to ParkPulse ✓')}
$('saveNameBtn').onclick=saveName;$('setupName').addEventListener('keydown',e=>{if(e.key==='Enter')saveName()});

async function refreshLive({silent=false}={}){if(!state.user)return;if(silent&&state.loading)return;const seq=++state.loadSeq;if(!silent){state.loading=true;setSyncState('syncing');$('mainApp').classList.add('refreshing')}try{if(!navigator.onLine)throw new Error('OFFLINE');const [spacesRes,presenceRes,mySessionRes]=await Promise.all([supabase.from('parking_spaces').select('id,code,vehicle_type,is_enabled,sort_order').order('sort_order'),supabase.from('parking_presence').select('space_id,occupied,occupant_first_name'),supabase.from('parking_sessions').select('id,space_id,user_id,started_at,ended_at').is('ended_at',null).maybeSingle()]);if(seq!==state.loadSeq)return;if(spacesRes.error)throw spacesRes.error;if(presenceRes.error)throw presenceRes.error;if(mySessionRes.error)throw mySessionRes.error;state.spaces=spacesRes.data||[];const mine=mySessionRes.data||null;state.sessions=(presenceRes.data||[]).filter(p=>p.occupied).map(p=>p.space_id===mine?.space_id?{...mine,occupant_first_name:p.occupant_first_name}:{id:null,space_id:p.space_id,user_id:null,started_at:null,ended_at:null,occupant_first_name:p.occupant_first_name});state.online=true;renderAll();setSyncState('live')}catch(err){if(seq!==state.loadSeq)return;console.error(err);state.online=navigator.onLine;setSyncState('error')}finally{if(!silent&&seq===state.loadSeq){state.loading=false;$('mainApp').classList.remove('refreshing')}}}
function scheduleRefresh(){clearTimeout(refreshTimer);refreshTimer=setTimeout(()=>refreshLive(),120)}
function subscribeRealtime(){if(state.channel)supabase.removeChannel(state.channel);state.channel=supabase.channel('parkpulse-live').on('postgres_changes',{event:'*',schema:'public',table:'parking_presence'},scheduleRefresh).on('postgres_changes',{event:'*',schema:'public',table:'parking_spaces'},scheduleRefresh).subscribe(status=>{if(status==='CHANNEL_ERROR'||status==='TIMED_OUT')setSyncState('error')})}
function startHeartbeat(){stopHeartbeat();heartbeatTimer=setInterval(()=>{if(state.user&&state.online&&document.visibilityState==='visible'&&!state.claiming)refreshLive({silent:true})},HEARTBEAT_MS)}
function stopHeartbeat(){if(heartbeatTimer){clearInterval(heartbeatTimer);heartbeatTimer=null}}
function renderAll(){const enabled=state.spaces.filter(s=>s.is_enabled),free=enabled.filter(s=>!activeForSpace(s.id)),cars=spacesOfType('car'),bikes=spacesOfType('bike'),freeCars=freeOfType('car'),freeBikes=freeOfType('bike');$('freeTotal').textContent=free.length;$('carFree').textContent=freeCars.length;$('bikeFree').textContent=freeBikes.length;$('carMeta').textContent=`of ${cars.length} free`;$('bikeMeta').textContent=`of ${bikes.length} free`;$('homeCarCount').textContent=`${freeCars.length} of ${cars.length} free`;$('homeBikeCount').textContent=`${freeBikes.length} of ${bikes.length} free`;$('carTabCount').textContent=`${freeCars.length} free`;$('bikeTabCount').textContent=`${freeBikes.length} free`;$('pulse').textContent=free.length>=8?'Plenty free':free.length>=4?'Filling up':'Nearly full';renderHome();renderMap()}
function spotButton(sp){const sess=activeForSpace(sp.id),mine=sess?.user_id===state.user.id,free=!sess,claiming=state.claiming===sp.code,cls=mine?'mine':free?'free':'',label=mine?'YOU':free?'FREE':occupiedNameLabel(sess?.occupant_first_name,'TAKEN');return `<button class="spot ${cls} ${claiming?'busy':''}" data-code="${sp.code}" ${!free||!state.synced||!state.online||!!currentSession()?'disabled':''}>${claiming?'…':sp.code}<small>${label}</small></button>`}
function renderHome(){const s=currentSession();if(s){const sp=state.spaces.find(x=>x.id===s.space_id);$('parkedCard').classList.remove('hidden');$('quickPark').classList.add('hidden');$('homeHint').textContent='You’re parked. Checkout is one tap.';$('parkedCard').innerHTML=`<div class="parkedTop"><span>YOU'RE PARKED</span><span>LIVE</span></div><div class="parkedBody"><div><h2>${sp?.code||'—'}</h2><p>${sp?.vehicle_type==='bike'?'Bike':'Car'} · parked ${minsSince(s.started_at)} min ago</p></div><button class="checkout" id="homeCheckout">Check out</button></div>`;$('homeCheckout').onclick=releaseSpace;return}$('parkedCard').classList.add('hidden');$('quickPark').classList.remove('hidden');$('homeHint').textContent='Tap a free spot below. That’s it.';$('homeCars').innerHTML=spacesOfType('car').map(spotButton).join('');$('homeBikes').innerHTML=spacesOfType('bike').map(spotButton).join('');document.querySelectorAll('#homeCars .spot.free,#homeBikes .spot.free').forEach(b=>b.onclick=()=>claimCode(b.dataset.code))}
function renderMap(){const type=state.parkingType||'car',spaces=spacesOfType(type),free=freeOfType(type),icon=type==='car'?'🚗':'🏍️',isCar=type==='car';$('mapTitle').textContent=isCar?'Car parking.':'Bike parking.';$('mapZoneLabel').textContent=isCar?'Car park':'Bike park';$('mapFree').textContent=`${free.length} of ${spaces.length} free`;$('carTab').classList.toggle('on',isCar);$('bikeTab').classList.toggle('on',!isCar);$('parkingGrid').innerHTML=spaces.map(sp=>{const sess=activeForSpace(sp.id),mine=sess?.user_id===state.user.id,free=!sess,cls=mine?'mine':free?'free':'occ',label=mine?'YOUR SPACE':free?'TAP TO PARK':occupiedNameLabel(sess?.occupant_first_name,'OCCUPIED');return `<button class="mapSlot ${cls}" data-code="${sp.code}" ${!free||!state.synced||!state.online||!!currentSession()?'disabled':''}><div style="font-size:24px">${icon}</div><b>${sp.code}</b><span>${label}</span></button>`}).join('');$('parkingGrid').querySelectorAll('.mapSlot.free').forEach(b=>b.onclick=()=>claimCode(b.dataset.code))}
$('carTab').onclick=()=>{state.parkingType='car';renderMap()};$('bikeTab').onclick=()=>{state.parkingType='bike';renderMap()};
async function claimCode(code){if(!state.synced||!state.online)return toast('Waiting for live data.');if(currentSession())return toast('You’re already parked.');state.claiming=code;renderHome();renderMap();let location;try{location=await getParkingLocation()}catch(error){state.claiming=null;renderAll();toast(locationErrorMessage(error));return}setSyncState('syncing');const {error}=await supabase.rpc('claim_space',{p_space_code:code,p_latitude:location.latitude,p_longitude:location.longitude,p_accuracy_m:location.accuracy});if(error){state.claiming=null;const m=String(error.message||error);if(m.includes('OUTSIDE_GEOFENCE'))toast('You need to be near the office to park.');else if(m.includes('LOCATION_ACCURACY_LOW'))toast('Your location is not accurate enough yet. Please try again.');else if(m.includes('SPACE_TAKEN'))toast('That spot was just taken. Refreshing…');else if(m.includes('ALREADY_PARKED'))toast('You’re already parked.');else if(m.includes('GEOFENCE_REQUIRED')||m.includes('LOCATION_REQUIRED'))toast('Location is required to park.');else toast('Could not park there.');await refreshLive();return}await refreshLive();state.claiming=null;toast(`${code} parked ✓`);setView('home')}
async function releaseSpace(){if(!state.online)return toast('Reconnect before checking out.');setSyncState('syncing');const {error}=await supabase.rpc('release_my_space');toast(error?'Could not check out.':'Checked out ✓');await refreshLive()}

$('locationPermissionBtn').onclick=enableLocationAccess;$('signOutBtn').onclick=()=>{clearRecoveryCode();invalidateAdminRecoveryAccess();supabase.auth.signOut()};$('refreshBtn').onclick=()=>refreshLive();
function handleDeepLink(){const q=new URLSearchParams(location.search),p=q.get('park')||q.get('parking');if(p==='car'||p==='bike'){state.parkingType=p;setView('map');return true}return false}
function resetAuthUI(){showAuth('login');['loginPassword','signupPassword','signupPassword2','recoveryCode','newPassword','adminPassword'].forEach(id=>{if($(id))$(id).value=''})}
async function onSession(session,event){const nextUser=session?.user||null;if(state.user?.id!==nextUser?.id){clearRecoveryCode();invalidateAdminRecoveryAccess()}state.user=nextUser;if(!state.user){stopHeartbeat();state.profile=null;state.location=null;setLocationPermissionUI(locationUsageEnabled()?'prompt':'disabled');$('syncOverlay').classList.add('hidden');$('authView').classList.remove('hidden');$('mainApp').classList.add('hidden');$('nameModal').classList.add('hidden');clearRecoveryCode();resetAuthUI();if(state.channel){supabase.removeChannel(state.channel);state.channel=null}return}$('authView').classList.add('hidden');$('mainApp').classList.remove('hidden');$('syncOverlay').classList.remove('hidden');if(event==='SIGNED_IN'||event==='INITIAL_SESSION')setView('home');await loadProfile();await refreshLocationPermissionStatus();subscribeRealtime();await refreshLive();startHeartbeat();prewarmLocation();$('syncOverlay').classList.add('hidden');handleDeepLink()}
supabase.auth.onAuthStateChange((event,session)=>{if(event==='INITIAL_SESSION'||event==='SIGNED_IN'||event==='SIGNED_OUT'||event==='TOKEN_REFRESHED')onSession(session,event)});
window.addEventListener('online',()=>{state.online=true;if(state.user)refreshLive()});window.addEventListener('offline',()=>{state.online=false;setSyncState('error')});document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&state.user){refreshLive();refreshLocationPermissionStatus();prewarmLocation()}});window.addEventListener('pageshow',()=>{if(state.user){refreshLive();refreshLocationPermissionStatus();prewarmLocation()}});
if('serviceWorker' in navigator)navigator.serviceWorker.register('./sw.js').catch(console.error);
