import Stripe from "stripe";
import {getStore} from "@netlify/blobs";
import {memberships,Problem} from "./memberships.mjs";
import {catalogue} from "./membership-plans.mjs";

export function enabled(app,env=process.env){
 const c=catalogue(app,env),live=env.PAYZIP_MODE==="live";
 return Boolean(c&&["test","live"].includes(env.PAYZIP_MODE)&&(!live||env.CONTEXT==="production")&&
   /^https:\/\//.test(env.URL||"")&&env.PAYZIP_AUTH_SECRET?.length>=32&&
   env.PAYZIP_RESEND_KEY&&env.PAYZIP_MAIL_FROM&&env.PAYZIP_MEMBER_WEBHOOK_SECRET?.startsWith("whsec_")&&
   env.PAYZIP_MEMBER_KEY?.match(live?/^[rs]k_live_/:/^[rs]k_test_/)&&
   c.portal?.startsWith("bpc_")&&Object.values(c.plans).every(p=>p.price?.startsWith("price_"))&&
   new Set(Object.values(c.plans).map(p=>p.price)).size===Object.keys(c.plans).length);
}
export function runtime(env=process.env){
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
