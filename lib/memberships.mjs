import {createHmac,randomBytes,randomInt,timingSafeEqual} from "node:crypto";
import {catalogue,publicPlans} from "./membership-plans.mjs";

export class Problem extends Error {
  constructor(code,status=400){super(code);this.status=status}
}
function requireThat(ok,code,status){if(!ok)throw new Problem(code,status)}
const json={type:"json"};
const random=()=>randomBytes(32).toString("hex");
const tag=v=>[...Buffer.from(v.slice(0,16),"hex")].map(b=>String.fromCharCode(97+b%26)).join("");
const string=v=>typeof v==="string"?v:"";
export function memberships({store,stripe,env,mail,now=Date.now}){
 const live=env.PAYZIP_MODE==="live";
 const hash=s=>createHmac("sha256",env.PAYZIP_AUTH_SECRET).update(s).digest("hex");
 const get=k=>store.get(k,json);
 async function limit(key,max,interval){
   const path="rate/"+hash(key);
   for(let i=0;i<5;i++){
     const old=await store.getWithMetadata(path,json);
     const value=old?.data.until>now()?old.data:{until:now()+interval,count:0};
     requireThat(value.count<max,"rate_limited",429);
     const result=await store.setJSON(path,{...value,count:value.count+1},old?{onlyIfMatch:old.etag}:{onlyIfNew:true});
     if(result.modified)return;
   }
   throw new Problem("rate_limited",429);
 }
 async function authenticate(c,token){
   requireThat(/^[a-f0-9]{64}$/.test(string(token)),"sign_in",401);
   const id="session/"+hash(c.app+":"+token), session=await get(id);
   requireThat(session?.until>now()&&session.app===c.app,"sign_in",401);
   return {...session,id};
 }
 async function signIn(c,body,ip){
   const email=string(body.email).trim().toLowerCase();
   requireThat(email.length<=254&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email),"invalid_email");
   const user=hash(c.app+":"+email),key="otp/"+user;
   if(body.action==="send"){
     await limit("send:"+ip,10,600000);
     await limit("email:"+email,1,60000);
     const code=String(randomInt(100000,1000000));
     await store.setJSON(key,{digest:hash(user+code),until:now()+600000,tries:0});
     await mail(c.title,email,code);
     return {state:"sent"};
   }
   await limit("verify:"+ip,40,600000);
   const entry=await store.getWithMetadata(key,json),otp=entry?.data;
   requireThat(otp?.until>now()&&otp.tries<5&&!otp.used,"new_code",401);
   const valid=/^\d{6}$/.test(string(body.code))&&timingSafeEqual(Buffer.from(otp.digest),Buffer.from(hash(user+body.code)));
   const update=await store.setJSON(key,valid?{used:true}:{...otp,tries:otp.tries+1},{onlyIfMatch:entry.etag});
   requireThat(update.modified&&valid,"invalid_code",401);
   const token=random(),until=now()+30*86400000;
   await store.setJSON("session/"+hash(c.app+":"+token),{app:c.app,user,email,until});
   return {state:"signed_in",token,until};
 }
 async function customer(c,a){
   const key="customer/"+a.user;
   const existing=await get(key);
   if(existing){
     await store.setJSON("owner/"+existing.id,{user:a.user,app:c.app});
     return existing.id;
   }
   const created=await stripe.customers.create({email:a.email,metadata:{payzip_app:c.app,payzip_user:a.user}},
     {idempotencyKey:"member-"+a.user});
   requireThat(created.livemode===live,"environment_mismatch",503);
   await store.setJSON(key,{id:created.id},{onlyIfNew:true});
   const saved=await get(key);
   await store.setJSON("owner/"+saved.id,{user:a.user,app:c.app});
   return saved.id;
 }
 async function current(c,user,id){
   const empty={state:"none",plan:null,features:{}};
   if(!id)return empty;
   const subs=await stripe.subscriptions.list({customer:id,status:"all",limit:100,expand:["data.latest_invoice"]});
   const matches=subs.data.filter(s=>s.customer===id&&s.livemode===live&&s.metadata?.payzip_app===c.app&&s.metadata.payzip_user===user&&
     !["canceled","incomplete_expired"].includes(s.status));
   requireThat(!subs.has_more&&matches.length<=1,"review_billing",409);
   const sub=matches[0];
   let result=empty;
   if(sub){
     const items=sub.items.data,item=items[0],price=item?.price;
     const plan=Object.keys(c.plans).find(k=>c.plans[k].price===price?.id);
     const period=item?.current_period_end??sub.current_period_end;
     const valid=plan&&items.length===1&&item.quantity===1&&price.currency==="eur"&&
       price.unit_amount===c.plans[plan].amount&&price.recurring?.interval==="month"&&price.recurring.interval_count===1;
     const invoice=sub.latest_invoice;
     const allowed=valid&&sub.status==="active"&&!sub.pause_collection&&period*1000>now()&&invoice?.status==="paid"&&invoice.customer===id;
     result={state:allowed?"active":!valid?"review_billing":sub.status==="active"?"payment_pending":sub.status,
       plan:plan||null,features:allowed?c.plans[plan].features:{},periodEnd:period,cancelAt:sub.cancel_at||(sub.cancel_at_period_end?period:null)};
   }
   await store.setJSON("state/"+user,{...result,checkedAt:now()});
   return result;
 }
 async function checkout(c,a,plan,id){
   requireThat(typeof plan==="string"&&Object.hasOwn(c.plans,plan),"unknown_plan");
   const key="checkout/"+a.user;
   for(let i=0;i<4;i++){
     const last=await store.getWithMetadata(key,json);
     let record=last?.data;
     if(record?.session){
       const session=await stripe.checkout.sessions.retrieve(record.session);
       if(session.status==="open"){
         if(plan!==record.plan)return {state:"pending_other_plan",plan:record.plan};
         return {state:"checkout",url:session.url};
       }
       if(session.status==="complete"){
         const sub=await stripe.subscriptions.retrieve(session.subscription);
         requireThat(["canceled","incomplete_expired"].includes(sub.status),"refresh_billing",409);
       }
       record=null;
     }
     if(!record){
       record={plan,nonce:random()};
       const saved=await store.setJSON(key,record,last?{onlyIfMatch:last.etag}:{onlyIfNew:true});
       if(!saved.modified)continue;
     }
     requireThat(record.plan===plan,"pending_other_plan",409);
     const lock=await store.getWithMetadata(key,json);
     if(lock.data.nonce!==record.nonce)continue;
     const meta={payzip_app:c.app,payzip_user:a.user};
     const session=await stripe.checkout.sessions.create({
       customer:id,mode:"subscription",line_items:[{price:c.plans[plan].price,quantity:1}],
       metadata:meta,subscription_data:{metadata:meta,billing_mode:{type:"flexible"}},
       integration_identifier:"payzip_memberships_"+tag(record.nonce),
       success_url:env.URL+"/membership.html",cancel_url:env.URL+"/membership.html?cancel=1",
     },{idempotencyKey:"membership-"+record.nonce});
     requireThat(session.livemode===live&&session.url,"environment_mismatch",503);
     if((await store.setJSON(key,{...record,session:session.id},{onlyIfMatch:lock.etag})).modified)
       return {state:"checkout",url:session.url};
   }
   throw new Problem("refresh_billing",409);
 }
 async function run(body,ip){
   const c=catalogue(body?.app,env);
   requireThat(c,"unknown_app");
   if(body.action==="plans")return {plans:publicPlans(c)};
   if(["send","verify"].includes(body.action))return signIn(c,body,ip);
   const a=await authenticate(c,body.token);
   if(body.action==="logout"){await store.delete(a.id);return {state:"signed_out"}}
   requireThat(["checkout","portal","status","authorize","discard_checkout"].includes(body.action),"unknown_action");
   const id=body.action==="checkout"?await customer(c,a):(await get("customer/"+a.user))?.id;
   if(body.action==="discard_checkout"){
     const last=await get("checkout/"+a.user);
     requireThat(last?.session&&id,"refresh_billing",409);
     const session=await stripe.checkout.sessions.retrieve(last.session);
     requireThat(session.customer===id&&session.status==="open","refresh_billing",409);
     await stripe.checkout.sessions.expire(last.session);
     return {state:"expired"};
   }
   if(body.action==="portal"){
     requireThat(id,"no_customer");
     const portal=await stripe.billingPortal.sessions.create({customer:id,configuration:c.portal,return_url:env.URL+"/membership.html"});
     return {state:"portal",url:portal.url};
   }
   const access=await current(c,a.user,id);
   if(body.action==="authorize"){
     requireThat(typeof body.feature==="string"&&Object.hasOwn(access.features,body.feature)&&access.features[body.feature]!==false,"membership_required",403);
     return {...access,allowed:true,subject:a.user};
   }
   if(body.action==="checkout"&&access.state==="none")return checkout(c,a,body.plan,id);
   return access;
 }
 async function sync(event){
   if(event.livemode!==live)return;
   const id=event.data.object.customer;
   if(typeof id!=="string"||!/^cus_[a-zA-Z0-9]+$/.test(id))return;
   const owner=await get("owner/"+id);
   if(!owner)return;
   const c=catalogue(owner.app,env);
   if(!c||!c.portal)return;
   if(await get("event/"+event.id))return;
   // Re-read Stripe instead of applying stale or out-of-order event data.
   await current(c,owner.user,id);
   await store.setJSON("event/"+event.id,{at:now()});
 }
 return {run,sync};
}
