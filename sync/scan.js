// ===== Receipt reader (iPhone app only) =====
// A "Scan a receipt" button in the Items sheet. The photo is shrunk on the phone and sent, with the ledger code, to the
// project's read-receipt function; the items that come back join the list for the person to check and correct.
// build.py pastes this file after sync.js, inside the page's script block, when sync/config.json says "scan": true.
// Only a phone that shares a ledger can scan, because the ledger code is what the function checks.
const SC_URL=SY_URL+'/functions/v1/read-receipt',SC_MAX=1600;
const SC_MSG={not_configured:'Receipt reading is not set up yet.',not_found:'The ledger code of this phone was not accepted. Check Settings, Shared ledger.',busy:'The reader is busy. Try again in a minute.',image_size:'That picture is too large to send.',refused:'This photo could not be read. Try another picture, or type the items.',too_long:'This receipt is too long to read in one photo. Try it in two halves.'};
const SC_EMPTY='No items could be read from this photo. Try a sharper picture, or type them.',SC_FAIL='The receipt could not be read. Try again.';
// Receipts here are printed in Lebanese pounds while the ledger is kept in dollars, so prices read in pounds are kept in
// the list in dollars. ponytail: one fixed rate, the one in use; make it a Settings row if it starts to move.
const SC_LBP=89500;
// pounds when the receipt says so (L.L, LL, LBP, or the Arabic letters); also when it names no currency and every price is
// in the thousands, which no dollar price of a shop item is
const scIsLbp=(cur,items)=>{const c=String(cur||'').replace(/[\s.]/g,'').toUpperCase();return c==='LL'||c==='LBP'||c==='\u0644\u0644'||(!c&&items.some(x=>x[2]!=null)&&items.every(x=>x[2]==null||x[2]>=1000))};
const scToUsd=items=>items.map(x=>[x[0],x[1],x[2]==null?null:r2(x[2]/SC_LBP)]);
// a JPEG no longer than SC_MAX on its long side: small print stays readable, and the upload is a fraction of the photo
async function scShrink(file){
  const url=URL.createObjectURL(file);
  try{
    const img=await new Promise((ok,no)=>{const i=new Image();i.onload=()=>ok(i);i.onerror=()=>no(new Error('image'));i.src=url});
    const k=Math.min(1,SC_MAX/Math.max(img.naturalWidth,img.naturalHeight)),c=document.createElement('canvas');
    c.width=Math.max(1,Math.round(img.naturalWidth*k));c.height=Math.max(1,Math.round(img.naturalHeight*k));
    c.getContext('2d').drawImage(img,0,0,c.width,c.height);
    return c.toDataURL('image/jpeg',.85).split(',')[1];
  }finally{URL.revokeObjectURL(url)}
}
async function scRead(file){
  const btn=$('#sc-b'),say=t=>{const st=$('#sc-st');st.textContent=t;st.hidden=!t};
  if(!sy)return say('Scanning needs the shared ledger. Set it up in Settings, Shared ledger.');
  if(navigator.onLine===false)return say('Reading a receipt needs the internet.');
  btn.disabled=true;btn.textContent='Reading the receipt...';say('');
  try{
    const image=await scShrink(file);
    const r=await fetch(SC_URL,{method:'POST',headers:{'Content-Type':'application/json',apikey:SY_KEY},body:JSON.stringify({key:sy.key,image,type:'image/jpeg'})});
    const b=await r.json().catch(()=>({}));
    if(!r.ok)return say(SC_MSG[b.error]||SC_FAIL);
    const got=cleanItems(b.items);
    if(!got.length)return say(SC_EMPTY);
    let cur=typeof b.currency==='string'?b.currency.trim().slice(0,6):'',list=got;
    const usd=S.currency==='USD'&&scIsLbp(cur,got);
    if(usd){list=scToUsd(got);cur='USD'}
    itWork=cleanItems([...itWork,...list]);
    if(cur)itCur=cur;
    // the receipt's own total, in the same currency as its prices; a second receipt on the same entry adds to it
    const tt=Number(b.total),tot=b.total!=null&&isFinite(tt)&&tt>=0&&tt<1e12?r2(usd?tt/SC_LBP:tt):null;
    if(tot!=null)itTot=r2((itTot||0)+tot);
    drawItems();
    say('Read '+itemCount(got.length)+(tot!=null?' and a total of '+itemPrice(tot,itCur):'')+' from the photo'+(usd?', prices turned into USD at '+SC_LBP.toLocaleString()+' L.L':'')+'. Remove any that are wrong.');
  }catch(e){say(e&&e.message==='image'?'That file is not a picture.':SC_FAIL)}
  finally{btn.disabled=false;btn.textContent='Scan a receipt'}
}
// no `capture` on the input: the iPhone then offers both the camera and the photo library
$('#it-x').innerHTML='<button type="button" class="drow tint" id="sc-b">Scan a receipt</button><input type="file" id="sc-f" accept="image/*" hidden><p id="sc-st" class="foot" role="status" hidden></p>';
$('#it-x').hidden=false;
$('#sc-b').addEventListener('click',()=>$('#sc-f').click());
$('#sc-f').addEventListener('change',e=>{const f=e.target.files&&e.target.files[0];e.target.value='';if(f)scRead(f)});
// a message from the last receipt does not belong on the next entry
const scOpen=openItems;
openItems=function(){
  scOpen();const st=$('#sc-st');st.textContent='';st.hidden=true;
  // a list kept in pounds (scanned before prices were turned into dollars) is shown in dollars; it is stored that way
  // only if the person saves
  if(S.currency==='USD'&&itWork.length&&itCur&&scIsLbp(itCur,itWork)){itWork=scToUsd(itWork);if(itTot!=null)itTot=r2(itTot/SC_LBP);itCur='USD';drawItems()}
};
