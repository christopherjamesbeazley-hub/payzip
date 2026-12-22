import {runtime,functionSettings} from "../../lib/membership-runtime.mjs";
import {apps} from "../../lib/membership-plans.mjs";
import {enabled} from "../../lib/membership-runtime.mjs";

export const config={path:"/api/webhook/memberships"};
export const events=["checkout.session.completed","checkout.session.async_payment_succeeded",
 "checkout.session.async_payment_failed","customer.subscription.created","customer.subscription.updated",
 "customer.subscription.deleted","customer.subscription.paused","customer.subscription.resumed",
 "invoice.paid","invoice.payment_failed","invoice.payment_action_required"];
export async function receive(req,service,secret){
 let event;
 try{event=service.stripe.webhooks.constructEvent(await req.text(),req.headers.get("stripe-signature"),secret)}
 catch{return new Response("Invalid signature",{status:400})}
 try{
   if(events.includes(event.type))await service.sync(event);
   return new Response("ok");
 }catch{return new Response("Retry",{status:500})}
}
export default async function handle(req,context){
 if(req.method!=="POST")return new Response("POST only",{status:405});
 const env=functionSettings(context);
 if(!process.env.PAYZIP_MEMBER_WEBHOOK_SECRET||!Object.keys(apps).some(app=>enabled(app,env)))return new Response("Not ready",{status:503});
 return receive(req,runtime(env),process.env.PAYZIP_MEMBER_WEBHOOK_SECRET);
}
