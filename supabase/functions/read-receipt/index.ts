// Reads a photo of a shop receipt into the list of items bought.
//
// Called by the Month Ledger app when someone taps "Scan a receipt" on an entry. The app sends the photo and its ledger
// code; this function checks the code, asks Claude to read the photo, and returns the items. The photo is not stored here.
//
// Who may call it: only someone holding a ledger code. The check reuses the ledger's own door (the ml_sync database
// function), so there is no second list of who is allowed. The platform's JWT check is off for this function, because the
// app has no user accounts; the ledger code is the credential.
// ponytail: there is no per-ledger limit on how many receipts are read. Add a counter table if a code ever leaks.
//
// Needs one secret, set in the Supabase dashboard (Edge Functions > Secrets): ANTHROPIC_API_KEY.
import Anthropic from "npm:@anthropic-ai/sdk@1.11.0";
import { zodOutputFormat } from "npm:@anthropic-ai/sdk@1.11.0/helpers/zod";
import { z } from "npm:zod@4.6.7";

const APP_ORIGIN = "https://ibrahimfneich.github.io";
const cors = {
  "Access-Control-Allow-Origin": APP_ORIGIN,
  "Access-Control-Allow-Headers": "apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

// about 2 MB of picture; the app sends a JPEG no larger than 1600px on its long side, far below this
const MAX_IMAGE_CHARS = 2_800_000;
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

const Receipt = z.object({
  items: z.array(z.object({
    name: z.string(),
    quantity: z.number(),
    price: z.number().nullable(),
  })),
  currency: z.string(),
  total: z.number().nullable(),
});

const INSTRUCTIONS = `You read a photo of a shop receipt and list what was bought.

Return each purchased line once:
- name: the item's name exactly as printed. Keep Arabic and any other script as written; do not translate or tidy it.
- quantity: how many, as printed. Use 1 when the receipt does not say.
- price: the total for that line as printed, after quantity and discount. Use null when no price is printed for it.

Many receipts print one item on two lines: a line with a barcode, the quantity and the prices, then the name on the line below. Join them into one item, and leave the barcode out.

Leave out everything that is not a purchased item: the shop's name, address and phone, the date, order and receipt numbers, column headings, subtotals, tax, totals, payment and change lines, and thank-you lines.

currency is the currency the item prices are printed in, written the way the receipt writes it, for example L.L or USD. Use an empty string when the receipt does not say.
total is the receipt's own total in that same currency, or null when it is not printed.

If the photo is not a receipt, or nothing on it can be read, return an empty items list.`;

// the ledger code is valid when the ledger's own sync function accepts it; asking from a very high sequence returns no rows
async function codeIsValid(key: string): Promise<boolean> {
  const keys = JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") ?? "{}");
  const apikey = keys.default ?? Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/rest/v1/rpc/ml_sync`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey },
    body: JSON.stringify({ p_key: key, p_since: 9007199254740991, p_items: [] }),
  });
  return res.ok;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return reply(405, { error: "method" });

  let body: { key?: unknown; image?: unknown; type?: unknown };
  try {
    body = await req.json();
  } catch {
    return reply(400, { error: "bad_request" });
  }
  const { key, image, type } = body;
  if (typeof key !== "string" || key.length < 20 || key.length > 64) return reply(403, { error: "not_found" });
  if (typeof image !== "string" || !image.length || image.length > MAX_IMAGE_CHARS) return reply(413, { error: "image_size" });
  const mediaType = IMAGE_TYPES.find((t) => t === type);
  if (!mediaType) return reply(400, { error: "image_type" });

  if (!Deno.env.get("ANTHROPIC_API_KEY")) return reply(503, { error: "not_configured" });
  if (!(await codeIsValid(key))) return reply(403, { error: "not_found" });

  try {
    const client = new Anthropic(); // reads ANTHROPIC_API_KEY
    // Fallbacks are on: if the model declines a photo, the API re-runs the request on a fallback model in the same call.
    const res = await client.beta.messages.create({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low", format: zodOutputFormat(Receipt) },
      system: INSTRUCTIONS,
      messages: [{
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: mediaType, data: image } },
          { type: "text", text: "List the items on this receipt." },
        ],
      }],
    });
    if (res.stop_reason === "refusal") return reply(422, { error: "refused" });
    if (res.stop_reason === "max_tokens") return reply(422, { error: "too_long" });
    const text = res.content.find((b) => b.type === "text");
    if (!text || text.type !== "text") return reply(502, { error: "no_answer" });
    const receipt = Receipt.parse(JSON.parse(text.text));
    return reply(200, {
      items: receipt.items.map((it) => [it.name, it.quantity, it.price]),
      currency: receipt.currency,
      total: receipt.total,
      tokens: { in: res.usage.input_tokens, out: res.usage.output_tokens },
    });
  } catch (err) {
    // most specific first: the app tells the person something different for each
    if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) return reply(503, { error: "not_configured" });
    if (err instanceof Anthropic.RateLimitError) return reply(429, { error: "busy" });
    if (err instanceof Anthropic.APIError) {
      console.error("read-receipt: the reading service answered", err.status, err.message);
      return reply(502, { error: "reader" });
    }
    console.error("read-receipt:", err instanceof Error ? err.message : String(err));
    return reply(500, { error: "failed" });
  }
});
