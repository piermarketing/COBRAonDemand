import { timingSafeEqual } from "node:crypto";
import { processInboundEmail } from "@cod/core";

export const dynamic = "force-dynamic";

function authorized(req: Request, secret: string) {
  // Postmark posts to the URL you give it, so put the secret in the URL's
  // basic-auth password: https://postmark:SECRET@host/api/webhooks/email
  const header = req.headers.get("authorization") ?? "";
  const given = header.startsWith("Basic ") ? Buffer.from(header.slice(6), "base64").toString().split(":").slice(1).join(":") : "";
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

interface PostmarkInbound {
  MessageID?: string;
  From?: string;
  Subject?: string;
  TextBody?: string;
  HtmlBody?: string;
  OriginalRecipient?: string;
  ToFull?: { Email: string }[];
  CcFull?: { Email: string }[];
}

/**
 * Postmark inbound webhook: employers forward Employee Navigator termination
 * notices to cobra-{token}@inbound.<domain>. We always answer 200 for a
 * message we've accepted, including ones routed to a person, so the provider
 * doesn't retry; only auth and format failures return an error.
 */
export async function POST(req: Request) {
  const secret = process.env.INBOUND_EMAIL_SECRET;
  if (!secret) return Response.json({ error: "not configured" }, { status: 503 });
  if (!authorized(req, secret)) return Response.json({ error: "unauthorized" }, { status: 401 });

  let m: PostmarkInbound;
  try {
    m = (await req.json()) as PostmarkInbound;
  } catch {
    return Response.json({ error: "invalid JSON" }, { status: 400 });
  }
  if (!m.MessageID || !m.From) return Response.json({ error: "missing MessageID or From" }, { status: 400 });

  const to = [m.OriginalRecipient, ...(m.ToFull ?? []).map((x) => x.Email), ...(m.CcFull ?? []).map((x) => x.Email)].filter((x): x is string => Boolean(x));
  const text = m.TextBody?.trim() || (m.HtmlBody ?? "").replace(/<(br|\/p|\/div|\/tr)\s*\/?>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ");
  const result = await processInboundEmail({ messageId: m.MessageID, from: m.From, to, subject: m.Subject, text });
  return Response.json({ received: true, status: result.status });
}
