// ===== Shared ledger (iPhone app only) =====
// Two phones keep one ledger through a small cloud database. build.py pastes this file inside the page's own
// script block, so it uses the page's state and helpers directly (S, render, clean, loadSettings, saveLocal...).
//
// How it works: every entry, budget, category override and the currency is one row, keyed "kind|id".
// - shadow: what this phone last agreed on with the server, per row (canonical JSON + the change time).
// - pending: rows changed here that the server has not confirmed yet. They survive restarts and offline.
// The newest change time wins when both phones change the same row.
// ponytail: the app asks the server every 2 s while it is open instead of holding a live socket.
//           Move to Supabase Realtime if two-second latency or request volume ever matters.
const SY_URL='__SY_URL__',SY_KEY='__SY_KEY__',SK='month-ledger-sync-v1',SY_ABC='0123456789ABCDEFGHJKMNPQRSTVWXYZ';
let sy=null,syBusy=false,syTimer=0,syFound=null,syArm='';
try{sy=JSON.parse(localStorage.getItem(SK)||'null')}catch(e){}
if(sy&&!(typeof sy.key==='string'&&sy.shadow&&sy.pending))sy=null;
Object.assign(STATUS,{sync:'Shared ledger, up to date',syncoff:'Shared ledger: offline, changes will sync',syncerr:'Shared ledger can\'t be reached'});
const SY_SHORT={sync:'Up to date',syncoff:'Offline. Changes will sync.',syncerr:'Can\'t be reached'};
const sySave=()=>{try{if(sy)localStorage.setItem(SK,JSON.stringify(sy));else localStorage.removeItem(SK)}catch(e){}};
// An older version of the app keeps only the entry fields it knows, so it drops newer ones (who added an entry, the person on a
// debt) from what it receives. After an update the phone asks for the whole ledger once, and anything dropped comes back from
// the server. Raise SY_V whenever an entry gains a field.
const SY_V=6;
if(sy&&sy.v!==SY_V){sy.since=0;sy.v=SY_V;sySave()}
const canon=v=>JSON.stringify(v==null?null:v,(k,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(q=>[q,x[q]])):x);
// A move between wallets travels as its own row ("meta|t:<id>"), one person's wallet amounts as "meta|wallets" and two
// people's wallets (who they are, and the amounts) as "meta|wals", a row of its own so that a phone still on the version
// with three wallets cannot overwrite it. A phone still on
// an older version skips meta rows it does not know; sent as an entry, a move would show there as an expense.
// A category's photo travels as "meta|pic:<category id>": a small JPEG of at most 4,000 characters, one row each.
const syFlat=()=>{const o={};for(const m in S.months)for(const id in S.months[m]){const t=S.months[m][id];o[(t.k==='t'?'meta|t:':'tx|')+id]=t}for(const id in S.budgets)o['budget|'+id]=S.budgets[id];for(const id in S.cats)o['cat|'+id]=S.cats[id];o['meta|currency']=S.currency;if(S.wal)o['meta|wallets']=S.wal;if(S.wals)o['meta|wals']=S.wals;for(const id in S.pics)o['meta|pic:'+id]=S.pics[id];return o};
// a code is ML- plus 20 letters and digits; O, I and L are read as 0 and 1, so a mistyped code still works
const syNorm=c=>{let t=String(c).toUpperCase().replace(/[^A-Z0-9]/g,'');if(t.length===22&&t.startsWith('ML'))t=t.slice(2);t=t.replace(/O/g,'0').replace(/[IL]/g,'1');return t.length===20&&[...t].every(ch=>SY_ABC.includes(ch))?'ML'+t:''};
const syShow=k=>'ML-'+k.slice(2).match(/.{5}/g).join('-');

function sySet(st){
  if(status===st)return;status=st;
  const a=$('#sync');if(a)a.textContent=STATUS[st];const b=$('#s-st');if(b)b.textContent=SY_SHORT[st]||'';
  if(view==='settings'&&!document.querySelector('dialog[open]'))render();
}
// redraw after changes arrive, without throwing the search box's cursor away
function syRender(){
  const a=document.activeElement,q=a&&a.id==='q'?[a.selectionStart,a.selectionEnd]:null;render();
  if(q){const n=$('#q');if(n){n.focus();try{n.setSelectionRange(q[0],q[1])}catch(e){}}}
}
async function syRpc(args){
  const r=await fetch(SY_URL+'/rest/v1/rpc/ml_sync',{method:'POST',headers:{'Content-Type':'application/json',apikey:SY_KEY},body:JSON.stringify(args)});
  if(!r.ok){let c='';try{c=(await r.json()).message||''}catch(e){}const err=new Error(c||'http '+r.status);err.code=c||'http';throw err}
  return r.json();
}
// what changed on this phone since the last agreement goes into pending
function syDiff(){
  if(!sy)return;const cur=syFlat(),now=Date.now();let ch=false;
  // wallet amounts a phone worked out by itself (auto) go up with the lowest change time there is, so amounts somebody
  // typed always win, even on a phone that met the typed row while it was still on a version that could not read it
  const put=(k,d)=>{const sh=sy.shadow[k],m=k==='meta|wals'&&d&&d.auto?1:Math.max(now,(sh?sh.m:0)+1);sy.shadow[k]={j:canon(d),m};sy.pending[k]={d,m};ch=true};
  for(const k in cur){const sh=sy.shadow[k];if(!sh||sh.j!==canon(cur[k]))put(k,cur[k])}
  for(const k in sy.shadow)if(!(k in cur)&&sy.shadow[k].j!=='null')put(k,null);
  if(ch){sySave();syKick()}
}
// changes from the other phone go through the page's own validation, the same path Import uses
function syApply(items){
  const ch=[];
  for(const it of items){
    const k=it.kind+'|'+it.id,pd=sy.pending[k],sh=sy.shadow[k];
    if(pd&&pd.m>=it.m)continue;                                  // a newer change made here is still waiting to go up
    if(sh&&sh.j===canon(it.data)){sh.m=Math.max(sh.m,it.m);continue}
    ch.push(it);
  }
  if(!ch.length)return false;
  const raw={currency:S.currency,budgets:{...S.budgets},cats:{...S.cats},wal:S.wal,wals:S.wals,pics:{...S.pics},months:{}};
  for(const m in S.months)raw.months[m]={...S.months[m]};
  for(const it of ch){
    const d=it.data,mv=it.kind==='meta'&&String(it.id).startsWith('t:'),id=mv?String(it.id).slice(2):it.id;
    if(it.kind==='tx'||mv){
      for(const m in raw.months)delete raw.months[m][id];
      if(d&&typeof d==='object'&&/^\d{4}-\d{2}-\d{2}$/.test(String(d.d))){const ym=ymOf(String(d.d));(raw.months[ym]||(raw.months[ym]={}))[id]=mv?{...d,k:'t'}:d}
    }else if(it.kind==='budget'){if(d==null)delete raw.budgets[it.id];else raw.budgets[it.id]=d}
    else if(it.kind==='cat'){if(d==null)delete raw.cats[it.id];else raw.cats[it.id]=d}
    else if(it.kind==='meta'&&it.id==='currency'&&typeof d==='string')raw.currency=d;
    else if(it.kind==='meta'&&it.id==='wallets')raw.wal=d;
    else if(it.kind==='meta'&&it.id==='wals')raw.wals=d;
    else if(it.kind==='meta'&&String(it.id).startsWith('pic:')){const id=String(it.id).slice(4);if(d==null)delete raw.pics[id];else raw.pics[id]=d}
  }
  loadSettings(raw);S.months={};
  for(const m in raw.months){if(!/^\d{4}-\d{2}$/.test(m))continue;const c=clean(raw.months[m]);if(Object.keys(c).length)S.months[m]=c}
  setFmt();
  const cur=syFlat();
  for(const it of ch){const k=it.kind+'|'+it.id;sy.shadow[k]={j:canon(k in cur?cur[k]:null),m:it.m};delete sy.pending[k]}
  syStore();syRender();return true;
}
const syKick=()=>{clearTimeout(syTimer);syTimer=setTimeout(syTick,250)};
async function syTick(){
  if(!sy||syBusy)return;
  if(navigator.onLine===false){sySet('syncoff');return}
  syBusy=true;const key=sy.key,sent=Object.entries(sy.pending).slice(0,300);
  try{
    const r=await syRpc({p_key:key,p_since:sy.since||0,p_items:sent.map(([k,v])=>{const i=k.indexOf('|');return{kind:k.slice(0,i),id:k.slice(i+1),data:v.d,m:v.m}})});
    if(!sy||sy.key!==key)return;                                 // this phone left the ledger while the request was out
    for(const [k,v] of sent)if(sy.pending[k]&&sy.pending[k].m===v.m)delete sy.pending[k];
    syApply(r.items||[]);sy.since=r.seq;sySave();sySet('sync');
    if(Object.keys(sy.pending).length)syKick();
  }catch(e){if(sy)sySet(e.code?'syncerr':'syncoff')}
  finally{syBusy=false}
}

// every local save also records what changed for the other phone
const syStore=saveLocal;
saveLocal=function(){syStore();syDiff()};

// ----- Settings row and sheet -----
const syVS=vSettings;
vSettings=function(){
  let h=syVS();
  const row=`<div class="gl"><div class="srow">${sic('people','#34c759')}<span>Shared ledger<span class="mute small" style="display:block">${sy?'On. This phone shares its ledger.':'Use one ledger on two phones.'}</span></span><button class="btn" type="button" data-act="share">${sy?'Manage':'Set up'}</button></div></div>`;
  h=h.replace('<div class="setw">','<div class="setw">'+row);
  if(sy)h=h.replace('Budgets, categories and currency stay.','Budgets, categories and currency stay. This erases them on every phone that shares the ledger.');
  return h;
};
function syDialog(state){
  const b=$('#s-body');syArm='';
  if(sy)b.innerHTML=`<div class="gl"><div class="fr"><span>Status</span><span id="s-st" class="mute" style="flex:1;text-align:right">${esc(SY_SHORT[status]||'')}</span></div><label class="fr"><span>Code</span><input id="s-key" class="scode" readonly value="${esc(syShow(sy.key))}"></label></div>
    <p class="foot">Enter this code on the other phone. Anyone with the code can see and change the ledger, so send it privately.</p>
    <button type="button" class="drow tint" data-s="copy">Copy code</button>
    <button type="button" class="drow" data-s="leave">Stop sharing on this phone</button>`;
  else if(state==='choose')b.innerHTML=`<p class="foot xhelp">The shared ledger already has ${syFound.remote} entr${syFound.remote===1?'y':'ies'}, and this phone has ${syFound.local}. Choose what happens to the ones on this phone.</p>
    <button type="button" class="drow tint" data-s="merge">Add this phone's entries to the shared ledger</button>
    <button type="button" class="drow" data-s="replace">Replace this phone's entries</button>
    <p id="s-err" class="err" hidden></p>`;
  else b.innerHTML=`<p class="foot xhelp">Enter the ledger code to use one ledger on this phone and another. Every entry, budget and category then shows on both.</p>
    <div class="gl"><label class="fr"><span>Code</span><input id="s-code" class="scode" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="ML-00000-00000-00000-00000"></label></div>
    <p id="s-err" class="err" hidden></p>
    <button type="button" class="drow tint" data-s="join">Connect this phone</button>`;
}
const syErr=t=>{const e=$('#s-err');if(e){e.textContent=t;e.hidden=false}};
async function syJoin(how){
  const key=how?syFound.key:syNorm($('#s-code').value);
  if(!key){syErr('That is not a ledger code. It looks like ML-00000-00000-00000-00000.');return}
  let r=how?syFound.r:null;
  if(!r){
    try{r=await syRpc({p_key:key,p_since:0,p_items:[]})}
    catch(e){syErr(e.code==='not_found'?'No shared ledger has that code. Check it and try again.':'The shared ledger can\'t be reached. Check the connection and try again.');return}
    const remote=r.items.filter(i=>i.kind==='tx'&&i.data).length,local=allTx().length;
    // both sides hold entries: the person decides, nothing is replaced silently
    if(remote&&local){syFound={key,r,remote,local};syDialog('choose');return}
  }
  sy={key,since:0,shadow:{},pending:{},v:SY_V};
  if(how==='replace'){S.months={};S.budgets={};S.cats={};S.pics={};delete S.wal;delete S.wals;rebuild()}
  syApply(r.items);sy.since=r.seq;
  syDiff();                                                      // whatever only this phone has goes up
  syStore();sySave();syFound=null;status='sync';render();syDialog();syKick();
  if(!who)openWho();                                             // a shared ledger needs to know whose entries these are
}
document.addEventListener('click',e=>{
  if(e.target.closest('[data-act=share]')){if(readOnly)return;syFound=null;syDialog();$('#sd').showModal();return}
  const b=e.target.closest('[data-s]');if(!b)return;const a=b.dataset.s;
  if(a==='join')syJoin();
  else if(a==='merge')syJoin('merge');
  else if(a==='replace'){if(syArm!=='replace'){syArm='replace';b.textContent='Tap again to replace '+syFound.local+' entr'+(syFound.local===1?'y':'ies')+' on this phone';return}syJoin('replace')}
  else if(a==='copy'){const t=$('#s-key'),ok=()=>{b.textContent='Copied'},manual=()=>{t.focus();t.select();b.textContent='Select the code and copy it'};try{navigator.clipboard.writeText(t.value).then(ok,manual)}catch(_){manual()}}
  else if(a==='leave'){if(syArm!=='leave'){syArm='leave';b.textContent='Tap again to stop. Entries stay on this phone.';return}sy=null;sySave();status='local';render();syDialog()}
});
$('#sf').addEventListener('submit',e=>{e.preventDefault();if(!sy&&$('#s-code'))syJoin()});
setInterval(()=>{if(sy&&document.visibilityState==='visible')syTick()},2000);
document.addEventListener('visibilitychange',()=>{if(sy&&document.visibilityState==='visible')syTick()});
addEventListener('online',()=>{if(sy)syTick()});
if(sy){status='sync';render();syDiff();syTick()}
// a phone that shares its ledger but has no name yet is asked for one when the app opens
if(sy&&!who)openWho();
