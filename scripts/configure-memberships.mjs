// Operator setup. Run once per app and Stripe environment with provisioning rights.
import Stripe from "stripe";
import {apps} from "../lib/membership-plans.mjs";

const app=process.argv[2], mode=process.env.PAYZIP_MODE;
if(!Object.hasOwn(apps,app)||!["test","live"].includes(mode))
 throw Error("Set PAYZIP_MODE to test or live and supply the registered app name.");
const key=process.env.PAYZIP_PROVISION_KEY;
if(!new RegExp("^[rs]k_"+mode+"_").test(key||""))throw Error("Provide a matching provisioning key in the process environment.");
if(mode==="live"&&!process.argv.includes("--confirm-live"))throw Error("Live setup requires --confirm-live.");
const stripe=new Stripe(key);
const products=[],prefix="PAYZIP_"+app.toUpperCase()+"_";
for(const [id,p] of Object.entries(apps[app].plans)){
 const lookup_key="payzip_"+app+"_"+id+"_eur_month_v1";
 const found=await stripe.prices.list({lookup_keys:[lookup_key],limit:1});
 const metadata={payzip_app:app,plan:id};
 const price=found.data[0]||await stripe.prices.create({
   lookup_key,currency:"eur",unit_amount:p.amount,recurring:{interval:"month"},
   product_data:{name:apps[app].title+" "+p.name,metadata},metadata
 },{idempotencyKey:lookup_key});
 if(!price.active||price.currency!=="eur"||price.unit_amount!==p.amount||price.recurring?.interval!=="month"||
   price.recurring.interval_count!==1||price.metadata.payzip_app!==app||price.metadata.plan!==id)
   throw Error("Unexpected price for "+lookup_key);
 products.push({product:price.product,prices:[price.id]});
 console.log(prefix+id.toUpperCase()+"_PRICE="+price.id);
}
const tag="payzip_"+app+"_v1";
let portal;
for await (const existing of stripe.billingPortal.configurations.list({active:true,limit:100})){
 if(existing.metadata?.payzip_configuration===tag){portal=existing;break}
}
portal??=await stripe.billingPortal.configurations.create({
 name:apps[app].title+" memberships",
 metadata:{payzip_configuration:tag},
 features:{
   invoice_history:{enabled:true},payment_method_update:{enabled:true},
   subscription_cancel:{enabled:true,mode:"at_period_end"},
   subscription_update:{enabled:true,default_allowed_updates:["price"],products,proration_behavior:"always_invoice"}
 }
},{idempotencyKey:tag});
console.log(prefix+"PORTAL="+portal.id);
