import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { decryptField, getDb, tables } from "@cod/db";
import { deriveTier, TIER_LABELS, type Relationship, type Tier } from "@cod/rules";
import { z } from "zod";
import { audit, SYSTEM, type Actor } from "./audit";
import { getCompany, UserError } from "./companies";
import { sendEmail } from "./messaging";
import { openTask } from "./tasks";

type Tx = Parameters<Parameters<Awaited<ReturnType<typeof getDb>>["transaction"]>[0]>[0];

/** CAR-1: find or create the shared carrier record for a plan's carrier name. */
export async function carrierIdFor(tx: Tx, name: string): Promise<string> {
  const clean = name.trim();
  await tx.insert(tables.carriers).values({ name: clean }).onConflictDoNothing({ target: tables.carriers.name });
  const [row] = await tx.select({ id: tables.carriers.id }).from(tables.carriers).where(eq(tables.carriers.name, clean));
  return row!.id;
}

export async function listCarriers() {
  const db = await getDb();
  return db.select().from(tables.carriers).orderBy(tables.carriers.name);
}

export const carrierSchema = z.object({
  contactName: z.string().trim().optional().default(""),
  contactEmail: z.string().trim().email("Enter a valid email, or leave it blank.").optional().or(z.literal("")),
  phone: z.string().trim().optional().default(""),
  enrollmentMethod: z.enum(["employer", "email", "portal", "edi"]),
  notes: z.string().trim().optional().default(""),
});

export async function updateCarrier(carrierId: string, input: z.infer<typeof carrierSchema>, actor: Actor) {
  if (input.enrollmentMethod === "email" && !input.contactEmail) {
    throw new UserError("Add the carrier's enrollment email to send updates to it directly.", "contactEmail");
  }
  const db = await getDb();
  await db
    .update(tables.carriers)
    .set({
      contactName: input.contactName || null,
      contactEmail: input.contactEmail || null,
      phone: input.phone || null,
      enrollmentMethod: input.enrollmentMethod,
      notes: input.notes || null,
    })
    .where(eq(tables.carriers.id, carrierId));
  await audit(actor, { action: "carrier.updated", entityType: "carrier", entityId: carrierId, after: input });
}

const ACTION_WORDS = {
  reinstate: { subject: "COBRA enrollment: reinstate coverage", verb: "Reinstate coverage (retroactive, no gap) for" },
  terminate: { subject: "COBRA termination: end coverage", verb: "End COBRA coverage for" },
} as const;

/**
 * CAR-2: tell the carrier about COBRA elections and terminations. Carriers
 * set up for email enrollment get the update directly; otherwise it goes to
 * the employer to key in or forward (launch stage of the carrier plan). Every
 * update is recorded so ops can see what is unconfirmed.
 */
export async function notifyCarriers(input: { eventId: string; action: "reinstate" | "terminate"; qbIds: string[]; effectiveDate: string; reason?: string }, actor: Actor = SYSTEM) {
  if (input.qbIds.length === 0) return [];
  const db = await getDb();
  const [event] = await db.select().from(tables.qualifyingEvents).where(eq(tables.qualifyingEvents.id, input.eventId));
  if (!event?.coverageSnapshot) return [];
  const company = await getCompany(event.companyId);
  const qbs = await db.select().from(tables.qualifiedBeneficiaries).where(inArray(tables.qualifiedBeneficiaries.id, input.qbIds));
  const elections = await db.select().from(tables.elections).where(eq(tables.elections.eventId, event.id));
  const [employee] = await db.select().from(tables.employees).where(eq(tables.employees.id, event.employeeId));
  const deps = await db.select().from(tables.dependents).where(eq(tables.dependents.employeeId, event.employeeId));

  const dob = (q: (typeof qbs)[number]) => {
    const enc = q.dependentId ? deps.find((d) => d.id === q.dependentId)?.dobEnc : employee?.dobEnc;
    return enc ? decryptField(enc) : "unknown";
  };
  const electedPlan = (qbId: string, planId: string) =>
    elections.filter((e) => e.qbId === qbId && e.planId === planId).sort((a, b) => +b.signedAt - +a.signedAt)[0]?.decision === "elect";

  const written: string[] = [];
  for (const snap of event.coverageSnapshot.plans) {
    const people = qbs.filter((q) => electedPlan(q.id, snap.planId));
    if (people.length === 0) continue;
    const [plan] = await db.select().from(tables.plans).where(eq(tables.plans.id, snap.planId));
    const [carrier] = plan?.carrierId ? await db.select().from(tables.carriers).where(eq(tables.carriers.id, plan.carrierId)) : [];
    const direct = carrier?.enrollmentMethod === "email" && carrier.contactEmail;
    const to = direct ? carrier!.contactEmail! : company.hrContactEmail;
    const words = ACTION_WORDS[input.action];
    const body = [
      direct
        ? `${words.verb} the people below.`
        : `${words.verb} the people below with ${snap.carrier}${carrier?.enrollmentMethod === "portal" ? " in the carrier's employer portal" : ""}. Please reply once it's done, or confirm it in your dashboard.`,
      "",
      `Employer: ${company.legalName}`,
      `Plan: ${snap.name} (${snap.carrier})${plan?.groupNumber ? `, group ${plan.groupNumber}` : ""}`,
      `Effective: ${input.effectiveDate}${input.reason ? ` (${input.reason.replace(/_/g, " ")})` : ""}`,
      "",
      ...people.map((q) => `• ${q.firstName} ${q.lastName}, ${q.relationship}, DOB ${dob(q)}, COBRA ${q.cobraStart} to ${q.maxCoverageEnd}`),
      input.action === "reinstate" ? `Coverage level: ${TIER_LABELS[deriveTier(people.map((q) => q.relationship as Relationship)) ?? (snap.tier as Tier)]}` : "",
    ]
      .filter((l) => l !== undefined)
      .join("\n");

    if (!to) {
      await openTask({ companyId: company.id, type: "carrier_update_undeliverable", title: `No contact for a ${input.action} with ${snap.carrier}`, detail: body, entityType: "qualifying_event", entityId: `${event.id}:${snap.planId}:${input.action}` });
      continue;
    }
    const [row] = await db
      .insert(tables.carrierUpdates)
      .values({
        companyId: company.id,
        eventId: event.id,
        planId: snap.planId,
        carrierId: carrier?.id ?? null,
        action: input.action,
        qbIds: people.map((q) => q.id),
        effectiveDate: input.effectiveDate,
        details: { plan: snap.name, carrier: snap.carrier, people: people.map((q) => `${q.firstName} ${q.lastName}`), reason: input.reason ?? null },
        sentTo: to,
        channel: direct ? "email_carrier" : "email_employer",
      })
      .returning();
    await sendEmail(to, `${words.subject}: ${company.legalName}, ${snap.name}`, body, { companyId: company.id, relatedType: "carrier_update", relatedId: row!.id });
    written.push(row!.id);
  }
  await audit(actor, { companyId: company.id, action: `carrier.${input.action}_sent`, entityType: "qualifying_event", entityId: event.id, after: { updates: written.length } });
  return written;
}

export async function confirmCarrierUpdate(updateId: string, actor: Actor, companyId?: string) {
  const db = await getDb();
  const where = companyId ? and(eq(tables.carrierUpdates.id, updateId), eq(tables.carrierUpdates.companyId, companyId)) : eq(tables.carrierUpdates.id, updateId);
  const [row] = await db.update(tables.carrierUpdates).set({ confirmedAt: new Date(), confirmedBy: actor.id ?? null }).where(where).returning();
  if (!row) throw new UserError("Carrier update not found.");
  await audit(actor, { companyId: row.companyId, action: "carrier.update_confirmed", entityType: "carrier_update", entityId: updateId });
}

export async function listCarrierUpdates(opts: { companyId?: string; eventId?: string; unconfirmedOnly?: boolean } = {}) {
  const db = await getDb();
  const conds = [
    opts.companyId ? eq(tables.carrierUpdates.companyId, opts.companyId) : undefined,
    opts.eventId ? eq(tables.carrierUpdates.eventId, opts.eventId) : undefined,
    opts.unconfirmedOnly ? isNull(tables.carrierUpdates.confirmedAt) : undefined,
  ].filter(Boolean);
  return db
    .select({ update: tables.carrierUpdates, companyName: tables.companies.legalName })
    .from(tables.carrierUpdates)
    .innerJoin(tables.companies, eq(tables.companies.id, tables.carrierUpdates.companyId))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(tables.carrierUpdates.sentAt));
}
