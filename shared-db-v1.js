/* Konter Anisa Shared Database Bridge V1
   Additive persistence layer. Does not change V80/V83/V3 business formulas.
*/
const ENDPOINT='https://nrvmaijxrwaxsoaeogud.supabase.co/functions/v1/ka-sync';
const TOKEN_KEY='ka_sync_pairing_token_v1';
const HASH_KEY='ka_sync_hashes_v1';
const LOCAL_HASH_KEY='ka_sync_local_hashes_v2';
const LAST_PULL_KEY='ka_sync_last_pull_v2';
const BOOT_KEY='ka_sync_bootstrapped_v1';
const MEDIA_DONE_KEY='ka_sync_media_done_v1';
const SHIFT_INDEX='ka_shift_autosave_v53_index';
const SHIFT_PREFIX='ka_shift_autosave_v53_';
const OIL_PREFIX='ka_oil_purchase_v75_';
const ACC_OBAT_KEY='ka_v41_acc_obat_purchases';
const OP_BUDGET_KEY='ka_operational_budget_v1';
const SEED_NOTES=new Set(['NBJ-0913-01','NBJ-0913-02','NBO-0913-01','NBO-0918-01']);
let started=false,busy=false,timer=null,cloudNoteIds=new Set(),lastError='';

const $=id=>document.getElementById(id);
function read(k,f=null){try{const x=JSON.parse(localStorage.getItem(k)||'null');return x==null?f:x}catch(_){return f}}
function write(k,v){localStorage.setItem(k,JSON.stringify(v));}
function canonical(v){
  if(v===null||typeof v!=='object')return JSON.stringify(v);
  if(Array.isArray(v))return '['+v.map(canonical).join(',')+']';
  return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
}
function hash(v){
  const s=canonical(v);let h=2166136261;
  for(let i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,16777619)}
  return (h>>>0).toString(16);
}
function stablePayload(kind,payload){
  if(!payload||typeof payload!=='object')return payload;
  const p=JSON.parse(JSON.stringify(payload));
  if(kind==='shift'||kind==='summary'){
    delete p.savedAt;delete p.reason;delete p._syncIndexTs;
  }
  if(kind==='accounts'){
    delete p.updatedAt;
  }
  return p;
}
function recordHash(r){return hash(stablePayload(String(r?.kind||''),r?.payload))}
function countArrays(obj){
  if(!obj||typeof obj!=='object')return 0;
  let n=0;
  Object.values(obj).forEach(v=>{if(Array.isArray(v))n+=v.length});
  return n;
}
function shiftQuality(p){
  if(!p||typeof p!=='object')return -1;
  const f=p.flags||{},core=p.core||{},cats=p.catalogs||{};
  const progress=Math.max(Number(f.progressMaxIdx||0),Number(f.idx||0));
  const confirms=(f.pkgBuyConfirmed?1:0)+(f.cigBuyConfirmed?1:0)+(f?.v51?.displayPreviewConfirmed?1:0);
  const coreCount=(Array.isArray(core.opEntries)?core.opEntries.length:0)
    +(Array.isArray(core.debtEntries)?core.debtEntries.length:0)
    +(Array.isArray(core.paymentEntries)?core.paymentEntries.length:0)
    +countArrays(core.txEntries);
  const pkgCount=Array.isArray(cats.pkg)?cats.pkg.filter(x=>Number(x?.purchaseQty||0)>0).length:0;
  const cigCount=Array.isArray(cats.cig)?cats.cig.filter(x=>Number(x?.purchaseQty||0)>0||Number(x?.purchaseCost||0)>0).length:0;
  return progress*1000000000+confirms*100000000+coreCount*100000+pkgCount*100+cigCount;
}
function shouldApplyShift(local,remote){
  if(!local)return true;
  const lq=shiftQuality(local),rq=shiftQuality(remote);
  if(rq!==lq)return rq>lq;
  return Number(remote?.savedAt||0)>=Number(local?.savedAt||0);
}
function actor(){
  const s=read('ka_auth_session_v81',null)||read('ka_purchasing_session_v81',null)||{};
  const master=read('ka_admin_accounts_v59',null);
  const list=Array.isArray(master)?master:Array.isArray(master?.accounts)?master.accounts:[];
  const a=list.find(x=>String(x.id||'')===String(s.accountId||''));
  if(a?.name)return a.name;
  const p=location.pathname.toLowerCase();
  return p.includes('admin')?'Admin':p.includes('purchasing')?'Purchasing':'Karyawan';
}
function recKey(r){return r.kind+'::'+r.record_id}
function record(kind,id,payload){return {kind,record_id:String(id),payload,updated_by:actor()}}
function recordsLocal(){
  const out=[];
  const notes=read('ka_v29_purchasing_notes',[]);
  if(Array.isArray(notes)) notes.forEach(n=>{
    if(n?.id&&!SEED_NOTES.has(String(n.id))) out.push(record('note',n.id,n));
  });
  const used=read('ka_v29_used_notes',{});
  if(used&&typeof used==='object')Object.entries(used).forEach(([id,p])=>{
    if(!SEED_NOTES.has(String(id)))out.push(record('note_usage',id,p));
  });

  let idx=read(SHIFT_INDEX,[]);
  if(!Array.isArray(idx))idx=[];
  idx.forEach(x=>{
    const key=String(x?.key||'');
    if(!key.startsWith(SHIFT_PREFIX))return;
    const sid=key.slice(SHIFT_PREFIX.length),payload=read(key,null);
    if(payload&&sid)out.push(record('shift',sid,{...payload,_syncIndexTs:Number(x.ts||payload.savedAt||0)}));
  });

  const accObat=read(ACC_OBAT_KEY,{accessory:[],medicine:[]})||{accessory:[],medicine:[]};
  const purchaseShiftIds=new Set(
    idx.map(x=>String(x?.key||'')).filter(k=>k.startsWith(SHIFT_PREFIX)).map(k=>k.slice(SHIFT_PREFIX.length))
  );
  ['accessory','medicine'].forEach(type=>{
    (Array.isArray(accObat[type])?accObat[type]:[]).forEach(x=>{if(x?.shiftId)purchaseShiftIds.add(String(x.shiftId))});
  });
  purchaseShiftIds.forEach(sid=>{
    if(!sid)return;
    out.push(record('acc_obat_purchase',sid,{
      accessory:(Array.isArray(accObat.accessory)?accObat.accessory:[]).filter(x=>String(x?.shiftId||'')===sid),
      medicine:(Array.isArray(accObat.medicine)?accObat.medicine:[]).filter(x=>String(x?.shiftId||'')===sid)
    }));
  });

  const sums=read('ka_admin_shift_summaries_v1',{});
  if(sums&&typeof sums==='object')Object.entries(sums).forEach(([id,p])=>p&&out.push(record('summary',id,p)));

  const corr=read('ka_admin_correction_requests_v1',[]);
  if(Array.isArray(corr))corr.forEach((x,i)=>{
    const id=String(x?.id||[x?.shiftId,x?.requestedAt,i].filter(Boolean).join('::'));
    if(id)out.push(record('correction',id,x));
  });

  const sdmAdj=read('ka_sdm_adjustments_v1',{});
  if(sdmAdj&&typeof sdmAdj==='object')Object.entries(sdmAdj).forEach(([id,p])=>p&&out.push(record('integration_adjustment',id,p)));

  const opBudget=read(OP_BUDGET_KEY,null);
  if(opBudget&&typeof opBudget==='object')out.push(record('operational_budget','master',opBudget));

  const accounts=read('ka_admin_accounts_v59',null);
  if(accounts)out.push(record('accounts','master',accounts));

  const ex=read('ka_v29_margin_exceptions',null);
  if(ex)out.push(record('margin_exception','master',ex));
  const ap=read('ka_v29_price_approvals',null);
  if(ap)out.push(record('price_approval','master',ap));

  for(let i=0;i<localStorage.length;i++){
    const key=localStorage.key(i)||'';
    if(!key.startsWith(OIL_PREFIX)||key.startsWith(OIL_PREFIX+'legacy_'))continue;
    const id=key.slice(OIL_PREFIX.length),payload=read(key,null);
    if(id&&payload)out.push(record('oil_purchase',id,payload));
  }
  return out;
}
function storageSignal(key,value){
  try{window.dispatchEvent(new StorageEvent('storage',{key,newValue:value==null?null:JSON.stringify(value),storageArea:localStorage,url:location.href}))}catch(_){}
}
function setJson(key,value){
  // Jangan menulis ulang nilai yang identik. Pull cloud berjalan periodik dan
  // sebelumnya setiap record memicu event storage meskipun datanya sama.
  // Itu menyebabkan portal Admin merender ulang berkali-kali dan tampak berkedip.
  try{
    const raw=localStorage.getItem(key);
    if(raw!==null){
      const current=JSON.parse(raw);
      if(canonical(current)===canonical(value))return false;
    }
  }catch(_){}
  write(key,value);storageSignal(key,value);return true;
}
function mergeAccObatShift(id,payload){
  const sid=String(id||'');
  let store=read(ACC_OBAT_KEY,{accessory:[],medicine:[]})||{accessory:[],medicine:[]};
  store.accessory=Array.isArray(store.accessory)?store.accessory:[];
  store.medicine=Array.isArray(store.medicine)?store.medicine:[];
  ['accessory','medicine'].forEach(type=>{
    const keep=store[type].filter(x=>String(x?.shiftId||'')!==sid);
    const incoming=Array.isArray(payload?.[type])?payload[type].map(x=>({...x,shiftId:sid})):[];
    store[type]=keep.concat(incoming);
  });
  const changed=setJson(ACC_OBAT_KEY,store);
  if(changed){try{window.KAAccObatV41?.replaceShiftPurchases?.(sid,payload||{accessory:[],medicine:[]})}catch(_){}}
  return changed;
}
function applyOne(r){
  if(!r)return false;
  const p=r.payload,id=String(r.record_id||'');
  let changed=false;
  if(r.is_deleted){
    if(r.kind==='note'){
      let a=read('ka_v29_purchasing_notes',[]);if(!Array.isArray(a))a=[];
      const next=a.filter(x=>String(x?.id||'')!==id);
      if(next.length!==a.length)changed=setJson('ka_v29_purchasing_notes',next)||changed;
      cloudNoteIds.delete(id);
    }
    if(r.kind==='acc_obat_purchase'){
      changed=mergeAccObatShift(id,{accessory:[],medicine:[]})||changed;
    }
    if(r.kind==='note_usage'){
      const m=read('ka_v29_used_notes',{})||{};
      if(Object.prototype.hasOwnProperty.call(m,id)){
        delete m[id];
        changed=setJson('ka_v29_used_notes',m)||changed;
      }
      if(changed){
        try{
          if(window.KARegulationsV29?.usedNotes && typeof window.KARegulationsV29.usedNotes==='object'){
            delete window.KARegulationsV29.usedNotes[id];
          }
          window.KAPurchasingV56?.refreshNotes?.();
        }catch(_){}
      }
    }
    return changed;
  }
  if(r.kind==='note'){
    let a=read('ka_v29_purchasing_notes',[]);if(!Array.isArray(a))a=[];
    const ix=a.findIndex(x=>String(x?.id||'')===id);
    if(ix>=0)a[ix]=p;else a.push(p);
    changed=setJson('ka_v29_purchasing_notes',a)||changed;
    cloudNoteIds.add(id);
  }else if(r.kind==='note_usage'){
    const m=read('ka_v29_used_notes',{})||{};m[id]=p;
    changed=setJson('ka_v29_used_notes',m)||changed;
    if(changed){
      try{
        if(window.KARegulationsV29?.usedNotes && typeof window.KARegulationsV29.usedNotes==='object'){
          window.KARegulationsV29.usedNotes[id]=p;
        }
        window.KAPurchasingV56?.refreshNotes?.();
      }catch(_){}
    }
  }else if(r.kind==='shift'){
    const key=SHIFT_PREFIX+id;
    const local=read(key,null);
    if(local&&!shouldApplyShift(local,p))return false;
    changed=setJson(key,p)||changed;
    let idx=read(SHIFT_INDEX,[]);if(!Array.isArray(idx))idx=[];
    idx=idx.filter(x=>String(x?.key||'')!==key);
    idx.push({key,ts:Number(p?._syncIndexTs||p?.savedAt||Date.now())});
    idx.sort((a,b)=>Number(b.ts||0)-Number(a.ts||0));
    changed=setJson(SHIFT_INDEX,idx)||changed;
  }else if(r.kind==='summary'){
    const m=read('ka_admin_shift_summaries_v1',{})||{};m[id]=p;
    changed=setJson('ka_admin_shift_summaries_v1',m)||changed;
  }else if(r.kind==='correction'){
    let a=read('ka_admin_correction_requests_v1',[]);if(!Array.isArray(a))a=[];
    const ix=a.findIndex(x=>String(x?.id||'')===id);
    if(ix>=0)a[ix]=p;else a.push(p);
    changed=setJson('ka_admin_correction_requests_v1',a)||changed;
  }else if(r.kind==='integration_adjustment'){
    const m=read('ka_sdm_adjustments_v1',{})||{};m[id]=p;
    changed=setJson('ka_sdm_adjustments_v1',m)||changed;
  }else if(r.kind==='operational_budget'){
    changed=setJson(OP_BUDGET_KEY,p)||changed;
    if(changed){try{window.dispatchEvent(new CustomEvent('ka:operational-budget-updated',{detail:p}))}catch(_){}}
  }else if(r.kind==='accounts'){
    changed=setJson('ka_admin_accounts_v59',p)||changed;
    if(changed){try{window.dispatchEvent(new CustomEvent('ka:admin-accounts-updated'))}catch(_){}}
  }else if(r.kind==='margin_exception'){
    changed=setJson('ka_v29_margin_exceptions',p)||changed;
  }else if(r.kind==='price_approval'){
    changed=setJson('ka_v29_price_approvals',p)||changed;
  }else if(r.kind==='acc_obat_purchase'){
    changed=mergeAccObatShift(id,p)||changed;
  }else if(r.kind==='oil_purchase'){
    changed=setJson(OIL_PREFIX+id,p)||changed;
  }
  return changed;
}
async function api(body){
  const token=String(localStorage.getItem(TOKEN_KEY)||'').trim();
  if(!token)throw new Error('not_paired');
  const ctl=new AbortController(),to=setTimeout(()=>ctl.abort(),12000);
  try{
    const res=await fetch(ENDPOINT,{method:'POST',headers:{'content-type':'application/json','x-ka-sync-token':token},body:JSON.stringify(body),signal:ctl.signal,cache:'no-store'});
    const data=await res.json().catch(()=>({ok:false,error:'invalid_response'}));
    if(!res.ok||!data.ok)throw new Error(data.error||('http_'+res.status));
    return data;
  }finally{clearTimeout(to)}
}
function badge(){
  let el=$('kaSharedDbBadge');
  if(el)return el;
  el=document.createElement('span');el.id='kaSharedDbBadge';el.className='status warn';
  el.style.cursor='pointer';el.style.userSelect='none';el.title='Klik untuk pairing / sinkron database bersama';
  const host=document.querySelector('.crumb')||document.querySelector('.topbar')||document.body;
  host.appendChild(el);
  el.onclick=async()=>{
    const existing=!!String(localStorage.getItem(TOKEN_KEY)||'').trim();
    if(existing){
      const change=confirm('Database sudah dipasangkan.\n\nOK = sinkronkan sekarang\nCancel = ganti / putuskan kode pairing');
      if(change){await syncNow(true);return}
    }
    const t=prompt('Masukkan KODE PAIRING Database Konter Anisa.\n\nKode hanya disimpan di perangkat ini. Ketik RESET untuk memutus pairing.','');
    if(t===null)return;
    if(String(t).trim().toUpperCase()==='RESET'){unpair();return}
    if(String(t).trim())await pair(String(t).trim());
  };
  return el;
}
function setStatus(state,detail=''){
  const el=badge();
  let cls='status warn',txt='DATABASE • BELUM DIPASANGKAN';
  if(state==='ok'){cls='status ok';txt='DATABASE • TERHUBUNG'}
  else if(state==='sync'){cls='status info';txt='DATABASE • SINKRON...'}
  else if(state==='bad'){cls='status bad';txt='DATABASE • OFFLINE'}
  const title=detail||'Klik untuk pairing / sinkron database bersama';
  if(el.className!==cls)el.className=cls;
  if(el.textContent!==txt)el.textContent=txt;
  if(el.title!==title)el.title=title;
}
function loadHashes(){const h=read(HASH_KEY,{});return h&&typeof h==='object'?h:{}}
function saveHashes(h){write(HASH_KEY,h)}
function loadLocalHashes(){const h=read(LOCAL_HASH_KEY,{});return h&&typeof h==='object'?h:{}}
function saveLocalHashes(h){write(LOCAL_HASH_KEY,h)}
function currentLocalHashes(){
  const h={};recordsLocal().forEach(r=>h[recKey(r)]=recordHash(r));return h;
}
function baseline(){
  const h=currentLocalHashes();
  saveHashes(h);
  saveLocalHashes(h);
}
async function pullAll(incremental=false){
  const last=incremental?String(localStorage.getItem(LAST_PULL_KEY)||'').trim():'';
  let since='';
  if(last){
    const t=new Date(last).getTime();
    if(Number.isFinite(t))since=new Date(Math.max(0,t-2000)).toISOString();
  }
  const body={action:'pull'};
  if(since)body.since=since;
  const data=await api(body);
  const hashes=loadHashes(),rows=data.records||[];
  let changed=0;
  rows.forEach(r=>{
    if(applyOne(r))changed++;
    hashes[recKey(r)]=r.is_deleted?'__deleted__':recordHash(r);
    if(r.kind==='note'&&!r.is_deleted)cloudNoteIds.add(String(r.record_id));
  });
  saveHashes(hashes);
  if(data.serverTime)localStorage.setItem(LAST_PULL_KEY,String(data.serverTime));
  if(changed>0){
    saveLocalHashes(currentLocalHashes());
    try{$('refreshHistory')?.click()}catch(_){}
    try{window.dispatchEvent(new CustomEvent('ka:shared-sync',{detail:{direction:'pull',count:rows.length,changed}}))}catch(_){}
  }
  return rows;
}
async function pullUsageTombstones(){
  const data=await api({action:'pull',kinds:['note_usage']});
  const hashes=loadHashes();
  let count=0;
  (data.records||[]).forEach(r=>{
    if(r.kind!=='note_usage'||!r.is_deleted)return;
    applyOne(r);
    hashes[recKey(r)]='__deleted__';
    count++;
  });
  saveHashes(hashes);
  return count;
}
async function pushChanged(){
  const remoteHashes=loadHashes(),local=recordsLocal(),changed=[],localMap=new Map();
  let localBase=loadLocalHashes();
  // Migration aman: baseline lokal pertama berangkat dari baseline cloud terakhir.
  // Dengan begitu perubahan lokal yang benar-benar belum tersinkron tetap akan dikirim.
  // Server ka-sync v8 akan menolak push palsu yang secara bisnis tidak berubah.
  if(!Object.keys(localBase).length){
    localBase={...remoteHashes};
    saveLocalHashes(localBase);
  }
  local.forEach(r=>{
    const k=recKey(r),h=recordHash(r);
    localMap.set(k,r);
    // Push hanya jika isi lokal berubah sejak baseline lokal terakhir.
    // Beda terhadap cloud saja bukan alasan untuk push karena itu menciptakan ping-pong.
    if(localBase[k]!==h)changed.push(r);
  });

  Object.keys(localBase).forEach(k=>{
    if(!k.startsWith('note_usage::'))return;
    if(localBase[k]==='__deleted__'||localMap.has(k))return;
    const id=k.slice('note_usage::'.length);
    if(id)changed.push({kind:'note_usage',record_id:id,payload:{},updated_by:actor(),is_deleted:true});
  });

  if(!changed.length)return 0;
  for(let i=0;i<changed.length;i+=100){
    const batch=changed.slice(i,i+100);
    await api({action:'push',actor:actor(),records:batch});
    batch.forEach(r=>{
      const k=recKey(r),h=r.is_deleted?'__deleted__':recordHash(r);
      remoteHashes[k]=h;
      localBase[k]=h;
      if(r.kind==='note'&&!r.is_deleted)cloudNoteIds.add(String(r.record_id));
    });
  }
  saveHashes(remoteHashes);
  saveLocalHashes(localBase);
  return changed.length;
}
async function localPhoto(id){
  try{
    return await new Promise((resolve)=>{
      const q=indexedDB.open('ka_purchasing_media_v81',1);
      q.onerror=()=>resolve(null);
      q.onupgradeneeded=()=>{if(!q.result.objectStoreNames.contains('photos'))q.result.createObjectStore('photos',{keyPath:'id'})};
      q.onsuccess=()=>{
        try{
          const g=q.result.transaction('photos','readonly').objectStore('photos').get(id);
          g.onsuccess=()=>resolve(g.result?.dataUrl||null);g.onerror=()=>resolve(null);
        }catch(_){resolve(null)}
      };
    });
  }catch(_){return null}
}
async function uploadPendingMedia(){
  const done=read(MEDIA_DONE_KEY,{})||{},notes=read('ka_v29_purchasing_notes',[]);
  if(!Array.isArray(notes))return 0;
  let n=0;
  for(const note of notes){
    const id=String(note?.id||'');
    if(!id||SEED_NOTES.has(id)||!note?.hasPhoto||done[id]||!cloudNoteIds.has(id))continue;
    const data=await localPhoto(String(note.photoRef||id));
    if(!data)continue;
    try{await api({action:'media_put',note_id:id,data_url:data});done[id]=Date.now();n++}catch(_){}
  }
  write(MEDIA_DONE_KEY,done);return n;
}
async function bootstrap(){
  setStatus('sync');
  await api({action:'health'});
  const remote=await pullAll();
  const was=localStorage.getItem(BOOT_KEY);
  if(!was){
    baseline();
    localStorage.setItem(BOOT_KEY,new Date().toISOString());
    const acc=recordsLocal().filter(r=>r.kind==='accounts');
    if(acc.length){
      await api({action:'push',actor:actor(),records:acc});
      const h=loadHashes();acc.forEach(r=>h[recKey(r)]=recordHash(r));saveHashes(h);
    }
  }
  await uploadPendingMedia();
  setStatus('ok','Database bersama aktif • '+remote.length+' record cloud terbaca');
}
async function syncNow(manual=false){
  if(busy)return false;
  const token=String(localStorage.getItem(TOKEN_KEY)||'').trim();
  if(!token){setStatus('idle');return false}
  busy=true;
  // Auto-sync tidak lagi membuat badge berkedip SINKRON ↔ TERHUBUNG setiap 4 detik.
  if(manual)setStatus('sync');
  try{
    if(!localStorage.getItem(BOOT_KEY))await bootstrap();
    else{
      const pushed=await pushChanged();
      const pulled=await pullAll(true);
      const media=await uploadPendingMedia();
      setStatus('ok','Sinkron selesai • kirim '+pushed+' • perubahan cloud '+pulled.length+' • foto '+media);
    }
    lastError='';return true;
  }catch(e){
    lastError=String(e?.message||e);
    setStatus('bad','Gagal sinkron: '+lastError);
    if(manual)alert('Sinkron database gagal: '+lastError);
    return false;
  }finally{busy=false}
}
async function pair(token){
  localStorage.setItem(TOKEN_KEY,String(token||'').trim());
  localStorage.removeItem(BOOT_KEY);localStorage.removeItem(HASH_KEY);localStorage.removeItem(LOCAL_HASH_KEY);localStorage.removeItem(LAST_PULL_KEY);cloudNoteIds=new Set();
  setStatus('sync');
  try{
    await api({action:'health'});
    await bootstrap();
    alert('Database Konter Anisa berhasil dipasangkan di perangkat ini.');
    return true;
  }catch(e){
    localStorage.removeItem(TOKEN_KEY);
    setStatus('bad','Kode pairing tidak valid / server tidak dapat dijangkau');
    alert('Pairing gagal. Periksa kode lalu coba lagi.');
    return false;
  }
}
function unpair(){
  localStorage.removeItem(TOKEN_KEY);localStorage.removeItem(BOOT_KEY);localStorage.removeItem(HASH_KEY);localStorage.removeItem(LOCAL_HASH_KEY);localStorage.removeItem(LAST_PULL_KEY);
  cloudNoteIds=new Set();setStatus('idle');
}
async function getMediaUrl(noteId){
  try{const x=await api({action:'media_get',note_id:String(noteId||'')});return x.url||null}catch(_){return null}
}
function start(){
  if(started)return;started=true;badge();
  const autoSync=()=>{if(!document.hidden)syncNow(false)};
  let queued=null;
  const queueSync=()=>{
    clearTimeout(queued);
    queued=setTimeout(()=>{queued=null;autoSync()},1600);
  };
  if(localStorage.getItem(TOKEN_KEY)){
    autoSync();
    // Incremental safety pull only. Heavy full-database polling every 4 seconds
    // is intentionally removed.
    timer=setInterval(autoSync,30000);
  }else setStatus('idle');
  window.addEventListener('online',autoSync);
  // Jangan sync hanya karena user berpindah tab/window. Pada workflow multi-akun
  // hal ini sebelumnya memicu repaint berulang dan terlihat seperti halaman berkedip.
  document.addEventListener('input',queueSync,true);
  document.addEventListener('change',queueSync,true);
  document.addEventListener('click',e=>{if(e.target?.closest?.('button'))queueSync()},true);
}
export function startKASharedDBV1(){start()}
export const KASharedDBV1={start,pair,unpair,syncNow,getMediaUrl,status:()=>({paired:!!localStorage.getItem(TOKEN_KEY),busy,lastError,endpoint:ENDPOINT})};
window.KASharedDBV1=KASharedDBV1;
