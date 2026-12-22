import { products } from "../../products.mjs";
import { providers, availableProviders, defaultProvider } from "../../lib/providers.mjs";
import { notifyPending } from "../../lib/fulfil.mjs";

export const config = { path: "/api/checkout" };

const fail = (status, message) =>
  new Response(JSON.stringify({ error: message }), {
    status,
    headers: { "Content-Type": "application/json" },
  });

// The site the buyer clicked from (just its address, e.g.
// https://www.outside-the-box-solutions.com), so the thank-you page can
// offer a way back. Ignored when the click came from payzip itself.
function siteOf(referer, base) {
  try {
    const u = new URL(referer);
    if (!["http:", "https:"].includes(u.protocol)) return undefined;
    return u.origin === new URL(base).origin ? undefined : u.origin;
  } catch {
    return undefined;
  }
}

async function readParams(req) {
  const params = Object.fromEntries(new URL(req.url).searchParams);
  if (req.method === "POST") {
    const type = req.headers.get("content-type") || "";
    if (type.includes("application/json")) Object.assign(params, await req.json().catch(() => ({})));
    else if (type.includes("form")) Object.assign(params, Object.fromEntries(await req.formData()));
  }
  return params;
}

export default async (req) => {
  if (!["GET", "POST"].includes(req.method)) return fail(405, "Use GET or POST");

  const p = await readParams(req);
  const productId = String(p.product || "");
  const product = Object.hasOwn(products, productId) ? products[productId] : null;
  if (!product) return fail(400, `Unknown product "${productId}"`);
  if (product.requiresExportOrder) return fail(400, "Start this purchase from the export screen.");

  const providerName = p.provider ? String(p.provider).toLowerCase() : defaultProvider(product);
  if (!providerName || !Object.hasOwn(providers, providerName)) {
    return fail(400, `Unknown provider "${p.provider || ""}"`);
  }
  if (!availableProviders(product).includes(providerName)) {
    return fail(400, `"${providerName}" is not set up for this product`);
  }
  const provider = providers[providerName];

  const quantity = Math.min(99, Math.max(1, parseInt(p.qty, 10) || 1));
  if (providerName === "tikkie" && quantity !== 1) {
    return fail(400, "Tikkie links sell one item at a time");
  }
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email || "") ? p.email : undefined;
  const ref = p.ref ? String(p.ref).slice(0, 100) : undefined;

  const base = (process.env.URL || new URL(req.url).origin).replace(/\/$/, "");
  let successUrl = product.successUrl || `${base}/thanks.html`;
  let cancelUrl = product.cancelUrl || `${base}/cancelled.html`;
  if (product.requiresTarotOrder) {
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(ref || "") || quantity !== 1)
      return fail(400, "Start this reading from Parot Tarot.");
    // The reading is bound to an HttpOnly cookie on the site that started it.
    const referringOrigin = siteOf(req.headers.get("referer"), base);
    const tarotOrigins = ["https://parrot-tarot.com", "https://www.parrot-tarot.com",
      "https://parot-tarot-project.netlify.app"];
    const destination = new URL(tarotOrigins.includes(referringOrigin) ? referringOrigin : tarotOrigins[0]);
    cancelUrl = destination.href;
    destination.searchParams.set("order", ref);
    successUrl = destination.href;
  }
  const returnTo = product.returnUrl || siteOf(req.headers.get("referer"), base);

  try {
    const result = await provider.createCheckout({
      product,
      productId,
      quantity,
      email,
      ref,
      successUrl,
      cancelUrl,
      webhookUrl: `${base}/api/webhook/mollie`,
      returnTo,
    });
    if (result.pending) await notifyPending(result.pending);
    return new Response(null, { status: 303, headers: { Location: result.url } });
  } catch (err) {
    console.error(err);
    return fail(502, "Could not start the payment. Please try again.");
  }
};
