import Stripe from "stripe";
import {getStore} from "@netlify/blobs";
import {memberships,Problem} from "./memberships.mjs";
import {catalogue} from "./membership-plans.mjs";

export function settings(base=process.env){
 if(base.PAYZIP_USE_GATEWAY!=="true"||base.CONTEXT!=="production")return base;
 return {...base,PAYZIP_MEMBER_KEY:base.PAYZIP_MEMBER_KEY||base.STRIPE_SECRET_KEY,
   PAYZIP_MEMBER_WEBHOOK_SECRET:base.PAYZIP_MEMBER_WEBHOOK_SECRET||base.STRIPE_WEBHOOK_SECRET};
}
export function enabled(app,env=settings()){
 const c=catalogue(app,env),live=env.PAYZIP_MODE==="live";
 return Boolean(c&&["test","live"].includes(env.PAYZIP_MODE)&&(!live||env.CONTEXT==="production")&&
   /^https:\/\//.test(env.URL||"")&&env.PAYZIP_AUTH_SECRET?.length>=32&&
   env.PAYZIP_RESEND_KEY&&env.PAYZIP_MAIL_FROM&&env.PAYZIP_MEMBER_WEBHOOK_SECRET?.startsWith("whsec_")&&
   env.PAYZIP_MEMBER_KEY?.match(live?/^[rs]k_live_/:/^[rs]k_test_/)&&
   c.portal?.startsWith("bpc_")&&Object.values(c.plans).every(p=>p.price?.startsWith("price_"))&&
   new Set(Object.values(c.plans).map(p=>p.price)).size===Object.keys(c.plans).length);
}
// Fail closed if a restricted checkout key cannot read subscription invoices.
// Only retain the boolean result, never subscription data.
let probe,expires=0;
export async function billingReadable(env=settings()){
 if(env.PAYZIP_USE_GATEWAY!=="true"||env.CONTEXT!=="production")return true;
 if(!/^[rs]k_live_/.test(env.PAYZIP_MEMBER_KEY||""))return false;
 if(!probe||Date.now()>expires){
   expires=Date.now()+300000;
   const stripe=new Stripe(env.PAYZIP_MEMBER_KEY,{timeout:5000,maxNetworkRetries:0});
   probe=stripe.subscriptions.list({limit:1,expand:["data.latest_invoice"]})
     .then(()=>true).catch(e=>{console.error("Subscription read check",e.type,e.statusCode);return false});
 }
 return probe;
}
export function runtime(env=settings()){
 const stripe=new Stripe(env.PAYZIP_MEMBER_KEY,{timeout:7000,maxNetworkRetries:1});
 const store=getStore({name:"payzip-members-"+env.PAYZIP_MODE,consistency:"strong"});
 const mail=async (title,email,code)=>{
   const response=await fetch("https://api.resend.com/emails",{method:"POST",
     headers:{"Content-Type":"application/json",Authorization:"Bearer "+env.PAYZIP_RESEND_KEY},
     body:JSON.stringify({from:env.PAYZIP_MAIL_FROM,to:[email],subject:title+" sign-in code",
       text:"Your "+title+" code is "+code+". It expires in 10 minutes. Do not share it. If you did not request it, ignore this email."}),
     signal:AbortSignal.timeout(8000)});
   if(!response.ok)throw new Problem("delivery_unavailable",503);
 };
 return {stripe,...memberships({stripe,store,env,mail})};
}
