import { and, eq } from "drizzle-orm";
import { bareAddress, parseTerminationEmail } from "@cod/integrations";
import { getDb, hashMatches, tables } from "@cod/db";
import { audit, SYSTEM } from "./audit";
import { rootDomain, today } from "./env";
import { createQualifyingEvent } from "./events";
import { sendEmail } from "./messaging";
import { openTask } from "./tasks";

/**
 * Termination by email (INT-1 fallback while Employee Navigator API access is
 * unavailable). The employer forwards Employee Navigator's termination
 * notice to their private inbound address; we parse it, match the employee in
 * the census and open a termination event. Email events always wait for the
 * employer's one-tap confirmation unless the notice deadline is imminent.
 * Anything we can't read or match with confidence becomes an ops task with
 * the original message attached, never a guess.
 */

export const INBOUND_LOCAL_PREFIX = "cobra-";

/** The domain inbound mail is received on (MX at the email provider). */
export function inboundDomain() {
  return process.env.INBOUND_EMAIL_DOMAIN ?? `inbound.${rootDomain()}`;
}

export function inboundAddressFor(token: string) {
  return `${INBOUND_LOCAL_PREFIX}${token}@${inboundDomain()}`;
}

/** Find the token in any recipient: cobra-{token}@domain, with or without +tags. */
export function tokenFromRecipients(recipients: string[]): string | undefined {
  for (const r of recipients) {
    const local = bareAddress(r).split("@")[0] ?? "";
    const m = local.match(/^cobra-([a-z0-9]+)/);
    if (m) return m[1];
  }
  return undefined;
}

export interface InboundEmail {
  messageId: string;
  from: string;
  /** Every recipient address on the message. */
  to: string[];
  subject?: string;
  text: string;
}

export type InboundResult = { status: "event_created" | "needs_review" | "duplicate" | "rejected" | "unknown_recipient"; eventId?: string; note?: string };

const norm = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z]/g, "");

export async function processInboundEmail(mail: InboundEmail): Promise<InboundResult> {
  const db = await getDb();
  const token = tokenFromRecipients(mail.to);
  const [company] = token ? await db.select().from(tables.companies).where(eq(tables.companies.inboundToken, token)) : [];
  if (!company) return { status: "unknown_recipient" };

  const toAddress = inboundAddressFor(company.inboundToken!);
  const [seen] = await db
    .select({ id: tables.inboundEmails.id })
    .from(tables.inboundEmails)
    .where(and(eq(tables.inboundEmails.messageId, mail.messageId), eq(tables.inboundEmails.toAddress, toAddress)));
  if (seen) return { status: "duplicate", note: "This message was already processed." };

  const parsed = parseTerminationEmail({ subject: mail.subject, text: `${mail.subject ? `Subject: ${mail.subject}\n` : ""}${mail.text}` });

  const finish = async (status: "event_created" | "needs_review" | "duplicate" | "rejected", note: string, eventId?: string): Promise<InboundResult> => {
    await db.insert(tables.inboundEmails).values({
      companyId: company.id,
      messageId: mail.messageId,
      fromAddress: bareAddress(mail.from),
      toAddress,
      subject: mail.subject ?? null,
      // The raw text can contain SSNs; keep it for the audit trail but cap its size.
      textBody: mail.text.slice(0, 20_000),
      status,
      parsed: parsed as unknown as Record<string, unknown>,
      eventId: eventId ?? null,
      note,
    });
    await audit(SYSTEM, { companyId: company.id, action: `inbound_email.${status}`, entityType: "inbound_email", entityId: mail.messageId, after: { from: bareAddress(mail.from), note } });
    return { status, eventId, note };
  };

  const review = async (note: string) => {
    await openTask({
      companyId: company.id,
      type: "inbound_email",
      title: `Termination email needs review${mail.subject ? `: ${mail.subject.slice(0, 80)}` : ""}`,
      detail: `${note}\nFrom ${bareAddress(mail.from)}. The original message is under Ops → Inbound email.`,
      entityType: "inbound_email",
      entityId: mail.messageId,
    });
    return finish("needs_review", note);
  };

  if (company.status !== "live") return finish("rejected", "The company isn't live yet, so termination emails aren't acted on.");
  if (!parsed.complete) return review(parsed.problems.join(" "));

  // Match the employee: source ID first, then name; SSN last 4 breaks ties.
  const employees = await db.select().from(tables.employees).where(eq(tables.employees.companyId, company.id));
  let matches = parsed.employeeId ? employees.filter((e) => e.sourceId === parsed.employeeId) : [];
  if (matches.length === 0) {
    matches = employees.filter((e) => norm(e.firstName) === norm(parsed.firstName!) && norm(e.lastName) === norm(parsed.lastName!));
  }
  if (matches.length > 1 && parsed.ssnLast4) {
    matches = matches.filter((e) => hashMatches(e.ssnLast4Hash, company.id, parsed.ssnLast4!));
  }
  if (matches.length === 0) return review(`No employee named "${parsed.employeeName}" in the census.`);
  if (matches.length > 1) return review(`More than one employee matches "${parsed.employeeName}"; the email doesn't say which.`);
  const employee = matches[0]!;
  if (parsed.ssnLast4 && !hashMatches(employee.ssnLast4Hash, company.id, parsed.ssnLast4)) {
    return review(`The SSN last 4 in the email doesn't match ${employee.firstName} ${employee.lastName}.`);
  }

  let result;
  try {
    result = await createQualifyingEvent({
      companyId: company.id,
      employeeId: employee.id,
      type: "termination",
      eventDate: parsed.terminationDate!,
      source: "email",
      reason: parsed.reason ?? "Termination notice received by email",
      actor: SYSTEM,
    });
  } catch (err) {
    return review(`Couldn't open the event: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (result.duplicate) return finish("duplicate", `A termination for ${employee.firstName} ${employee.lastName} on ${parsed.terminationDate} already exists.`, result.id);

  await db
    .update(tables.employees)
    .set({ terminationDate: parsed.terminationDate!, terminationReason: parsed.reason ?? "email", status: parsed.terminationDate! <= today() ? "terminated" : employee.status, updatedAt: new Date() })
    .where(eq(tables.employees.id, employee.id));

  if (company.hrContactEmail && result.status !== "pending_confirmation") {
    await sendEmail(company.hrContactEmail, "COBRA event created from a termination email", `A termination email for ${employee.firstName} ${employee.lastName} was processed. See your dashboard for status.`, { companyId: company.id, relatedType: "qualifying_event", relatedId: result.id });
  }
  return finish("event_created", `Termination on ${parsed.terminationDate} for ${employee.firstName} ${employee.lastName} (${result.status}).`, result.id);
}

export async function listInboundEmails(companyId?: string) {
  const db = await getDb();
  const rows = await db.select().from(tables.inboundEmails);
  return rows.filter((r) => !companyId || r.companyId === companyId).sort((a, b) => b.receivedAt.getTime() - a.receivedAt.getTime());
}
