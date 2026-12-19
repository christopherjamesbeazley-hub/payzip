import {runtime,enabled,billingReadable} from "../../lib/membership-runtime.mjs";
import {Problem} from "../../lib/memberships.mjs";
import {catalogue,publicPlans} from "../../lib/membership-plans.mjs";

export const config={path:"/api/memberships"};
const reply=(body,status=200)=>Response.json(body,{status,headers:{
 "Cache-Control":"no-store","Access-Control-Allow-Origin":"*","X-Content-Type-Options":"nosniff"
}});
export default async function handle(req,context){
 if(req.method!=="POST")return reply({error:"post_only"},405);
 try{
   const raw=await req.text();
   if(raw.length>2048)return reply({error:"too_large"},413);
   const body=JSON.parse(raw);
   const c=catalogue(body?.app);
   if(!c)return reply({error:"unknown_app"},400);
   const readable=await billingReadable();
   const available=enabled(c.app)&&readable;
   if(body.action==="plans")return reply({app:c.app,plans:publicPlans(c),available,mode:available?process.env.PAYZIP_MODE:"disabled",
     setup:available?null:!readable?"billing":(!process.env.PAYZIP_RESEND_KEY||!process.env.PAYZIP_MAIL_FROM)?"email":"configuration"});
   if(!available)return reply({error:"setup_required"},503);
   return reply(await runtime().run(body,context?.ip||"unknown"));
 }catch(e){
   if(e instanceof Problem)return reply({error:e.message},e.status);
   if(e instanceof SyntaxError)return reply({error:"invalid_request"},400);
   console.error("membership request failed", e.type||e.name);
   return reply({error:"service_unavailable"},503);
 }
}
