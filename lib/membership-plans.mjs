// Register another OTBS app here. Use separate Stripe prices and a dedicated
// portal configuration for each app, even if the amounts are identical.
export const apps = {
  flipside: {
    title: "FLIPSIDE",
    plans: {
      creator: {name:"Creator", amount:499, features:{exports:true, brands:3, workspaces:false, advancedPrompts:true}},
      studio: {name:"Studio", amount:1299, features:{exports:true, brands:null, workspaces:true, advancedPrompts:true}},
    },
  },
};
export function catalogue(app, env=process.env) {
  if(typeof app!=="string"||!Object.hasOwn(apps,app)) return null;
  const {title,plans}=apps[app], prefix="PAYZIP_"+app.toUpperCase()+"_";
  return {app,title,portal:env[prefix+"PORTAL"],plans:Object.fromEntries(
    Object.entries(plans).map(([id,plan])=>[id,{...plan,price:env[prefix+id.toUpperCase()+"_PRICE"]}]))};
}
export function publicPlans(c) {
  return Object.entries(c.plans).map(([id,{name,amount,features}])=>({id,name,amount,features,currency:"EUR",interval:"month"}));
}
