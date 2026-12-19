import test from "node:test";
import assert from "node:assert/strict";
import handle from "../netlify/functions/export-order.mjs";
import checkout from "../netlify/functions/checkout.mjs";
import catalog from "../netlify/functions/products.mjs";

test("one live export, correct reference and payment only", async t=>{
  const original=global.fetch;
  const env={...process.env};
  t.after(()=>{global.fetch=original;process.env=env});
  const ref="a".repeat(96), session="cs_live_1234", url="https://checkout.stripe.com/test";
  const request = (action,changes={})=>handle(new Request("https://example.org/api/export-order",{method:"POST",body:JSON.stringify({ref,action,session,...changes})})).then(r=>r.json());
  process.env.CONTEXT="production";
  process.env.STRIPE_SECRET_KEY="sk_test_example";
  assert.equal((await request("start")).state,"live_unavailable");
  process.env.STRIPE_SECRET_KEY="rk_live_example";
  assert.equal((await request("start",{ref:"bad"})).state,"invalid_reference");
  assert.equal((await checkout(new Request("https://example.org/api/checkout?product=flipside-export"))).status,400);
  assert.equal((await (await catalog(new Request("https://example.org/api/products"))).json())["flipside-export"],undefined);
  let body,key;
  global.fetch=async (_,options)=>{body=options.body;key=options.headers["Idempotency-Key"];return Response.json({id:session,url})};
  assert.equal((await request("start")).session,session);
  assert.equal(body.get("line_items[0][price_data][unit_amount]"),"100");
  assert.equal(body.get("line_items[0][price_data][currency]"),"eur");
  assert.equal(key,"export-"+ref);
  const paid={id:session,mode:"payment",livemode:true,metadata:{productId:"flipside-export",quantity:"1",ref},client_reference_id:ref,amount_total:100,currency:"eur",status:"complete",payment_status:"paid",payment_intent:"pi_example"};
  for(const [changes,state] of [[{},"paid"],[{amount_total:1},"mismatch"],[{livemode:false},"mismatch"],[{currency:"usd"},"mismatch"],[{metadata:{...paid.metadata,quantity:"2"}},"mismatch"],[{client_reference_id:"other"},"mismatch"],[{payment_status:"unpaid"},"processing"],[{status:"expired",payment_status:"unpaid"},"expired"]]){
    global.fetch=async()=>Response.json({...paid,...changes});
    assert.equal((await request("check")).state,state);
  }
});

