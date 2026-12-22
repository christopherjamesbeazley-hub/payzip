import {test} from "node:test";
import assert from "node:assert/strict";
import Stripe from "stripe";
import {memberships} from "../lib/memberships.mjs";
import {enabled} from "../lib/membership-runtime.mjs";
import {receive} from "../netlify/functions/membership-webhook.mjs";
import {toPaidEvent} from "../lib/stripe.mjs";
import endpoint from "../netlify/functions/memberships.mjs";
import {apps} from "../lib/membership-plans.mjs";

const env={PAYZIP_AUTH_SECRET:"x".repeat(36),PAYZIP_MODE:"test",URL:"https://example.test",
 PAYZIP_FLIPSIDE_CREATOR_PRICE:"price_a",PAYZIP_FLIPSIDE_STUDIO_PRICE:"price_b",PAYZIP_FLIPSIDE_PORTAL:"bpc_example"};
const app="flipside",email="example@example.org";
function fixture(){
 const values=new Map(), codes=[],sessions=[],subs=[],portals=[];
 let time=Date.now();
 const store={
  async get(k){return structuredClone(values.get(k)?.data)},
  async getWithMetadata(k){return structuredClone(values.get(k))},
  async delete(k){values.delete(k)},
  async setJSON(k,v,opt={}){
   const old=values.get(k);
   if((opt.onlyIfNew&&old)||(opt.onlyIfMatch&&opt.onlyIfMatch!==old?.etag))return {modified:false};
   values.set(k,{etag:String(1+Number(old?.etag||0)),data:structuredClone(v)});return {modified:true}
  }
 };
 const stripe={
  customers:{create:async()=>({id:"cus_123",livemode:false})},
  subscriptions:{list:async()=>({data:subs}),retrieve:async()=>subs[0]},
  billingPortal:{sessions:{create:async v=>{portals.push(v);return {url:"https://billing.stripe.com/test"}}}},
  checkout:{sessions:{
   create:async (v,opts)=>{
    const existing=sessions.find(x=>x.key===opts.idempotencyKey);
    if(existing)return existing;
    const s={...v,id:"cs_"+sessions.length,url:"https://checkout.stripe.com/test",livemode:false,status:"open",key:opts.idempotencyKey};sessions.push(s);return s
   },retrieve:async id=>sessions.find(s=>s.id===id)
  }}
 };
 const service=memberships({env,store,stripe,now:()=>time,mail:async(_,__,code)=>codes.push(code)});
 const call=(action,body={})=>service.run({app,email,action,...body},"ip");
 const login=async()=>{await call("send");return (await call("verify",{code:codes.at(-1)})).token};
 function activate(){
   const s=sessions[0];s.status="complete";s.subscription="sub1";
   subs.push({status:"active",livemode:false,customer:"cus_123",metadata:s.metadata,latest_invoice:{customer:"cus_123",status:"paid"},
    items:{data:[{quantity:1,price:{id:"price_a",unit_amount:499,currency:"eur",recurring:{interval:"month",interval_count:1}},current_period_end:time/1000+86400}]}});
   return subs[0]
 }
 return {call,codes,values,login,sessions,subs,portals,activate,service,advance:ms=>time+=ms}
}
test("plans are visible without enabling an unconfigured service",async()=>{
 const response=await endpoint(new Request(env.URL,{method:"POST",body:JSON.stringify({app,action:"plans"})}));
 const body=await response.json();assert.deepEqual(body.plans.map(p=>p.amount),[499,1299]);
 assert.equal(enabled(app,env),false);
 assert.equal(toPaidEvent({type:"checkout.session.completed",data:{object:{mode:"subscription",payment_status:"paid"}}}),null)
})
test("email authentication, rate limiting, one-use codes, app isolation, sign out and expiry",async()=>{
 const f=fixture();const token=await f.login()
 await assert.rejects(f.call("send"),/rate_limited/)
 await assert.rejects(f.call("verify",{code:f.codes[0]}),/new_code/)
 apps.second=apps.flipside
 try{await assert.rejects(f.call("status",{token,app:"second"}),/sign_in/)}finally{delete apps.second}
 await f.call("logout",{token})
 await assert.rejects(f.call("status",{token}),/sign_in/)
 f.advance(60001);await f.call("send");f.advance(600001)
 await assert.rejects(f.call("verify",{code:f.codes.at(-1)}),/new_code/)
 const second=await f.login();f.advance(31*86400000)
 await assert.rejects(f.call("status",{token:second}),/sign_in/)
})
test("checkout locks, active plans, portal, renewals, failures and cancellation",async()=>{
 const f=fixture(),token=await f.login(),buy=()=>f.call("checkout",{token,plan:"creator",amount:1})
 await assert.rejects(f.call("authorize",{token,feature:"exports"}),/membership_required/)
 await Promise.all([buy(),buy()])
 assert.equal(f.sessions.length,1);assert.deepEqual(f.sessions[0].line_items,[{price:"price_a",quantity:1}])
 assert.equal((await f.call("checkout",{token,plan:"studio"})).state,"pending_other_plan")
 const sub=f.activate(),grant=()=>f.call("authorize",{token,feature:"exports"})
 assert.equal((await grant()).features.brands,3)
 await assert.rejects(f.call("authorize",{token,feature:"workspaces"}),/membership_required/)
 await buy();assert.equal(f.sessions.length,1)
 await f.call("portal",{token,customer:"cus_bad"})
 assert.equal(f.portals[0].customer,"cus_123")
 const item=sub.items.data[0];item.price.id="price_b";item.price.unit_amount=1299
 assert.equal((await grant()).features.workspaces,true)
 sub.cancel_at_period_end=true;assert.ok((await grant()).cancelAt)
 sub.latest_invoice.status="open";await assert.rejects(grant(),/membership_required/)
 sub.latest_invoice.status="paid";sub.status="past_due";await assert.rejects(grant(),/membership_required/)
 sub.status="active";item.current_period_end=1;await assert.rejects(grant(),/membership_required/)
 item.current_period_end=Date.now()/1000+500;assert.ok((await grant()).allowed)
 sub.status="canceled";await assert.rejects(grant(),/membership_required/)
})
test("signed webhooks reconcile current Stripe status, reject forgery and deduplicate",async()=>{
 const f=fixture(),token=await f.login()
 await f.call("checkout",{token,plan:"creator"});const sub=f.activate()
 const stripe=new Stripe("test"),secret="unit-test"
 const send=async(id,signed=true)=>{
   const payload=JSON.stringify({id,livemode:false,type:"invoice.paid",data:{object:{customer:sub.customer}}})
   const sig=stripe.webhooks.generateTestHeaderString({payload,secret})
   return receive(new Request(env.URL,{method:"POST",body:payload,headers:{"stripe-signature":signed?sig:"invalid"}}),{stripe,...f.service},secret)
 }
 assert.equal((await send("evt_1",false)).status,400)
 assert.equal((await send("evt_1")).status,200)
 const key="state/"+sub.metadata.payzip_user
 assert.equal(f.values.get(key).data.state,"active")
 const before=f.values.get(key).etag;sub.status="canceled";await send("evt_1");assert.equal(f.values.get(key).etag,before)
 await send("evt_late");assert.equal(f.values.get(key).data.state,"none")
})

test("shared production gateway still requires explicit activation and email",async()=>{
 const {settings}=await import("../lib/membership-runtime.mjs")
 const base={...env,CONTEXT:"production",PAYZIP_USE_GATEWAY:"true",PAYZIP_MODE:"live",STRIPE_SECRET_KEY:"rk_live_example",STRIPE_WEBHOOK_SECRET:"whsec_example"}
 assert.equal(enabled(app,settings(base)),false)
 const full={...base,PAYZIP_MAIL_FROM:"billing@example.org",PAYZIP_RESEND_KEY:"example"}
 assert.equal(enabled(app,settings(full)),true)
 assert.equal(enabled(app,settings({...full,PAYZIP_MODE:""})),false)
 assert.equal(enabled(app,settings({...full,CONTEXT:"deploy-preview"})),false)
 assert.equal(enabled(app,settings({...full,PAYZIP_USE_GATEWAY:"false"})),false)
})

test("Netlify runtime metadata gates live billing without build variables",async()=>{
 const {functionSettings}=await import("../lib/membership-runtime.mjs")
 const base={...env,URL:undefined,CONTEXT:undefined,PAYZIP_MODE:"live",PAYZIP_USE_GATEWAY:"true",
   STRIPE_SECRET_KEY:"rk_live_example",STRIPE_WEBHOOK_SECRET:"whsec_example",
   PAYZIP_MAIL_FROM:"billing@example.org",PAYZIP_RESEND_KEY:"example"}
 const check=(context,published)=>enabled(app,functionSettings({deploy:{context,published},site:{url:"https://example.org"}},base))
 assert.equal(check("production",true),true)
 assert.equal(check("production",false),false)
 assert.equal(check("deploy-preview",true),false)
 assert.equal(check(undefined,true),false)
})
