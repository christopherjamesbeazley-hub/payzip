import {products} from "../../products.mjs";
import {createCheckout} from "../../lib/stripe.mjs";

export const config = {path: "/api/export-order"};
const productId = "flipside-export";
const product = products[productId];
const headers = {"Access-Control-Allow-Origin":"*", "Cache-Control":"no-store", "Content-Type":"application/json"};
const reply = (status,state,extra={}) => new Response(JSON.stringify({state,...extra}),{status,headers});

export default async function handle(req) {
  if(req.method!=="POST") return reply(405,"post_only");
  const {action, ref, session} = await req.json().catch(()=>null) || {};
  if(typeof ref!=="string" || !/^[a-f0-9]{96}$/.test(ref)) return reply(400,"invalid_reference");
  const key = process.env.STRIPE_SECRET_KEY || "";
  if(!/^(sk|rk)_live_/.test(key) || (process.env.CONTEXT && process.env.CONTEXT!=="production"))
    return reply(503,"live_unavailable");
  const base=(process.env.URL||new URL(req.url).origin).replace(/\/$/,"");
  try {
    if(action==="start"){
      const result=await createCheckout({product,productId,quantity:1,ref,
        successUrl:base+"/thanks.html",cancelUrl:base+"/cancelled.html",
        idempotencyKey:"export-"+ref});
      if(!/^cs_live_[a-zA-Z0-9]+$/.test(result.id)||!result.url) return reply(503,"unavailable");
      return reply(200,"open",{session:result.id,url:result.url});
    }
    if(action!=="check"||typeof session!=="string"||!/^cs_live_[a-zA-Z0-9]+$/.test(session))
      return reply(400,"invalid_request");
    const result=await fetch("https://api.stripe.com/v1/checkout/sessions/"+session,
      {headers:{Authorization:"Bearer "+key}});
    if(!result.ok) return reply(502,"unavailable");
    const s=await result.json();
    if(s.id!==session||s.mode!=="payment"||s.livemode!==true||s.client_reference_id!==ref||
       s.metadata?.productId!==productId||s.metadata.ref!==ref||s.metadata.quantity!=="1"||
       s.amount_total!==product.amount||s.currency!==product.currency.toLowerCase())
      return reply(409,"mismatch");
    if(s.status==="complete"&&s.payment_status==="paid"&&s.payment_intent) return reply(200,"paid");
    if(s.status==="expired")return reply(200,"expired");
    if(s.status==="open"&&s.url)return reply(200,"open",{url:s.url});
    return reply(200,"processing");
  } catch {return reply(502,"unavailable")}
}

