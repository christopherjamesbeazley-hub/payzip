import Stripe from "stripe";
import {getStore} from "@netlify/blobs";
import {memberships,Problem} from "./memberships.mjs";
import {catalogue} from "./membership-plans.mjs";

export function functionSettings(context,base=process.env){
 const stage=context?.deploy?.context??base.CONTEXT;
 const unpublished=stage==="production"&&context?.deploy?.published===false;
 return settings({...base,CONTEXT:unpublished?"unpublished":stage,URL:context?.site?.url||base.URL});
}
export function settings(base=process.env){
 if(base.PAYZIP_USE_GATEWAY!=="true"||base.CONTEXT!=="production")return base;
 return {...base,PAYZIP_MEMBER_KEY:base.PAYZIP_MEMBER_KEY||base.STRIPE_SECRET_KEY,
   PAYZIP_MEMBER_WEBHOOK_SECRET:base.PAYZIP_MEMBER_WEBHOOK_SECRET||base.STRIPE_WEBHOOK_SECRET};
}
export function enabled(app,env=settings()){
 return setupIssue(app,env)===null;
}
export function setupIssue(app,env=settings()){
 const c=catalogue(app,env),live=env.PAYZIP_MODE==="live";
 if(!c||!["test","live"].includes(env.PAYZIP_MODE))return "configuration";
 if(live&&env.CONTEXT!=="production")return "context";
 if(!/^https:\/\//.test(env.URL||""))return "origin";
 if(!(env.PAYZIP_AUTH_SECRET?.length>=32))return "authentication";
 if(!env.PAYZIP_RESEND_KEY||!env.PAYZIP_MAIL_FROM)return "email";
 if(!env.PAYZIP_MEMBER_WEBHOOK_SECRET?.startsWith("whsec_"))return "webhook";
 if(!env.PAYZIP_MEMBER_KEY?.match(live?/^[rs]k_live_/:/^[rs]k_test_/))return "billing";
 if(!c.portal?.startsWith("bpc_"))return "portal";
 const prices=Object.values(c.plans).map(p=>p.price);
 if(!prices.every(p=>p?.startsWith("price_"))||new Set(prices).size!==prices.length)return "prices";
 return null;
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
