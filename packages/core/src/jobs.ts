import { and, eq, inArray, isNull, lt, lte } from "drizzle-orm";
import { getDb, tables } from "@cod/db";
import { premiumInvoicedPosting } from "@cod/billing";
import {
  addDays,
  addMonths,
  assertTransition,
  autoProceedOn,
  COMPANY_POLICY,
  compareDates,
  daysBetween,
  endOfMonth,
  formatCents,
  graceEnd,
  premiumPeriods,
  splitSubsidy,
  startOfMonth,
  type QbStatus,
} from "@cod/rules";
import { audit, SYSTEM } from "./audit";
import { postLedger, recordEmployerCharge } from "./billing";
import { getCompany } from "./companies";
import { householdPremiums, payInvoice, refreshInvoiceStatus } from "./enrollment";
import { today } from "./env";
import { sendLifecycleNotice } from "./lifecycle-notices";
import { sendEmail } from "./messaging";
import { sendEventPackets, sendGeneralNotice } from "./notices";
import { notifyCarriers } from "./carriers";
import { openTask } from "./tasks";

/**
 * Scheduled jobs (Cloud Scheduler → /api/jobs/{name}). Every job is
 * idempotent, so a retry or a double fire never sends twice or double-bills.
 */

async function setQbStatus(ids: string[], from: QbStatus[], to: QbStatus, extra: Partial<typeof tables.qualifiedBeneficiaries.$inferInsert> = {}) {
  if (ids.length === 0) return;
  const db = await getDb();
  const rows = await db.select().from(tables.qualifiedBeneficiaries).where(inArray(tables.qualifiedBeneficiaries.id, ids));
  const movable = rows.filter((r) => from.includes(r.status as QbStatus));
  for (const r of movable) assertTransition(r.status as QbStatus, to);
  if (movable.length) {
    await db.update(tables.qualifiedBeneficiaries).set({ status: to, ...extra }).where(inArray(tables.qualifiedBeneficiaries.id, movable.map((r) => r.id)));
  }
  return movable;
}

/** Hourly: release scheduled and held events, send packets, alert ops 2 days before any deadline. */
export async function sendElectionNoticesJob(asOf = today()) {
  const db = await getDb();
  let released = 0;
  let sent = 0;

  const scheduled = await db.select().from(tables.qualifyingEvents).where(and(eq(tables.qualifyingEvents.status, "scheduled"), lte(tables.qualifyingEvents.eventDate, asOf)));
  for (const ev of scheduled) {
    const company = await getCompany(ev.companyId);
    const hold = ev.source !== "manual" && company.settings.sendMode === "hold";
    await db
      .update(tables.qualifyingEvents)
      .set(hold ? { status: "pending_confirmation", autoProceedOn: autoProceedOn(asOf, company.settings.autoProceedDays, ev.sendBy) } : { status: "ready", confirmedAt: new Date() })
      .where(eq(tables.qualifyingEvents.id, ev.id));
    released++;
  }

  const held = await db
    .select()
    .from(tables.qualifyingEvents)
    .where(and(eq(tables.qualifyingEvents.status, "pending_confirmation"), lte(tables.qualifyingEvents.autoProceedOn, asOf)));
  for (const ev of held) {
    await db.update(tables.qualifyingEvents).set({ status: "ready" }).where(eq(tables.qualifyingEvents.id, ev.id));
    await audit(SYSTEM, { companyId: ev.companyId, action: "event.auto_proceeded", entityType: "qualifying_event", entityId: ev.id });
    released++;
  }

  const ready = await db.select().from(tables.qualifyingEvents).where(eq(tables.qualifyingEvents.status, "ready"));
  for (const ev of ready) sent += (await sendEventPackets(ev.id)).sent;

  const unsent = await db.select().from(tables.qualifyingEvents).where(inArray(tables.qualifyingEvents.status, ["pending_confirmation", "ready"]));
  for (const ev of unsent) {
    if (daysBetween(asOf, ev.sendBy) <= COMPANY_POLICY.opsAlertDaysBeforeDeadline) {
      await openTask({ companyId: ev.companyId, type: "deadline_risk", title: "Election notice close to its legal deadline", detail: `Send by ${ev.sendBy}; legal deadline ${ev.electionNoticeDue}.`, entityType: "qualifying_event", entityId: ev.id, dueAt: ev.sendBy });
    }
  }
  return { released, sent };
}

/** Daily: expire beneficiaries who didn't elect by day 60. */
export async function closeElectionWindowsJob(asOf = today()) {
  const db = await getDb();
  const due = await db
    .select()
    .from(tables.qualifiedBeneficiaries)
    .where(and(inArray(tables.qualifiedBeneficiaries.status, ["notice_sent", "waived"]), lt(tables.qualifiedBeneficiaries.electionDeadline, asOf)));
  const expired = (await setQbStatus(due.map((q) => q.id), ["notice_sent", "waived"], "expired")) ?? [];
  const byCompany = new Map<string, typeof expired>();
  for (const q of expired) byCompany.set(q.companyId, [...(byCompany.get(q.companyId) ?? []), q]);
  for (const [companyId, qbs] of byCompany) {
    const company = await getCompany(companyId);
    if (company.hrContactEmail) {
      await sendEmail(company.hrContactEmail, "COBRA election periods closed", `These people did not elect COBRA by their deadline, so their rights have expired:\n${qbs.map((q) => `• ${q.firstName} ${q.lastName}`).join("\n")}`, { companyId, relatedType: "job", relatedId: `close-election-windows:${asOf}` });
    }
    for (const q of qbs) await audit(SYSTEM, { companyId, action: "qb.expired", entityType: "qualified_beneficiary", entityId: q.id });
  }
  return { expired: expired.length };
}

/** Daily: end COBRA when the first premium isn't paid within 45 days of electing. */
export async function initialPremiumCheckJob(asOf = today()) {
  const db = await getDb();
  const overdue = await db
    .select()
    .from(tables.premiumInvoices)
    .where(and(eq(tables.premiumInvoices.kind, "initial"), inArray(tables.premiumInvoices.status, ["open", "shortfall_cure"]), lt(tables.premiumInvoices.finalPaymentDate, asOf)));
  let terminated = 0;
  for (const inv of overdue) {
    const result = await refreshInvoiceStatus(inv.id);
    if (result.status !== "lapsed") continue;
    const qbs = await db.select().from(tables.qualifiedBeneficiaries).where(eq(tables.qualifiedBeneficiaries.eventId, inv.eventId));
    const ended = (await setQbStatus(qbs.map((q) => q.id), ["elected"], "terminated", { terminatedOn: asOf, terminationReason: "initial_premium_not_paid" })) ?? [];
    terminated += ended.length;
    if (ended.length) {
      await sendLifecycleNotice({
        eventId: inv.eventId,
        qbIds: ended.map((q) => q.id),
        type: "early_termination",
        subject: "Your COBRA coverage has ended",
        body: `Your first COBRA premium was due by ${inv.finalPaymentDate} and was not paid in full, so COBRA coverage will not be reinstated.`,
        dedupeKey: "early-termination-initial",
      });
    }
  }
  return { terminated };
}

/** Monthly (1st), safe to run daily: create each household's invoice for the month and charge autopay. */
export async function generateInvoicesJob(asOf = today()) {
  const db = await getDb();
  const monthStart = startOfMonth(asOf);
  const activeQbs = await db.select().from(tables.qualifiedBeneficiaries).where(inArray(tables.qualifiedBeneficiaries.status, ["active", "grace"]));
  const eventIds = [...new Set(activeQbs.map((q) => q.eventId))];
  let created = 0;
  let charged = 0;
  for (const eventId of eventIds) {
    const invoices = await db.select().from(tables.premiumInvoices).where(eq(tables.premiumInvoices.eventId, eventId));
    if (invoices.some((i) => i.status !== "void" && compareDates(i.periodStart, monthStart) <= 0 && compareDates(i.periodEnd, monthStart) >= 0)) continue;
    const { event, covered, lines, monthly, maxEnd } = await householdPremiums(eventId, monthStart);
    if (monthly === 0 || compareDates(maxEnd, monthStart) < 0) continue;
    const periods = premiumPeriods(covered[0]!.cobraStart, asOf, maxEnd, monthly);
    const index = periods.findIndex((p) => p.dueDate === monthStart);
    if (index < 0) continue;
    const period = periods[index]!;
    const subsidy = event.subsidyMonths && event.subsidyPercent ? { months: event.subsidyMonths, percent: event.subsidyPercent } : null;
    const split = splitSubsidy(period.amount, index, subsidy);
    const accountId = covered.find((q) => q.accountId)?.accountId ?? null;
    const [inv] = await db
      .insert(tables.premiumInvoices)
      .values({
        companyId: event.companyId,
        eventId,
        accountId,
        kind: "monthly",
        periodStart: period.periodStart,
        periodEnd: period.periodEnd,
        dueDate: period.dueDate,
        finalPaymentDate: graceEnd(period.dueDate),
        amountDue: split.enrollee,
        subsidyAmount: split.employer,
        status: split.enrollee === 0 ? "paid" : "open",
        lines: lines.map((l) => ({ planName: l.planName, tier: l.tier, amount: l.amount })),
      })
      .returning();
    await postLedger(event.companyId, premiumInvoicedPosting(inv!.id, split.enrollee, split.employer));
    created++;
    if (split.enrollee > 0 && accountId) {
      const [method] = await db
        .select()
        .from(tables.paymentMethods)
        .where(and(eq(tables.paymentMethods.accountId, accountId), eq(tables.paymentMethods.autopay, true), eq(tables.paymentMethods.status, "active")));
      if (method) {
        await payInvoice(inv!.id, method.id, SYSTEM);
        charged++;
      } else {
        await sendLifecycleNotice({
          eventId,
          qbIds: covered.map((q) => q.id),
          type: "premium_due",
          subject: `COBRA premium due ${period.dueDate}`,
          body: `Your COBRA premium of ${formatCents(split.enrollee)} for ${period.periodStart} to ${period.periodEnd} is due ${period.dueDate}. The grace period ends ${graceEnd(period.dueDate)}.`,
          dedupeKey: `premium-due-${period.dueDate}`,
        });
      }
    }
  }
  return { created, charged };
}

/** Daily: grace tracking, day 15/25 warnings, shortfall cure notices, termination after grace. */
export async function gracePeriodCheckJob(asOf = today()) {
  const db = await getDb();
  const open = await db.select().from(tables.premiumInvoices).where(and(eq(tables.premiumInvoices.kind, "monthly"), inArray(tables.premiumInvoices.status, ["open", "shortfall_cure"])));
  let warned = 0;
  let terminated = 0;
  for (const inv of open) {
    const r = await refreshInvoiceStatus(inv.id);
    const qbs = await db.select().from(tables.qualifiedBeneficiaries).where(eq(tables.qualifiedBeneficiaries.eventId, inv.eventId));
    const ids = qbs.map((q) => q.id);
    if (r.status === "open" && compareDates(asOf, inv.dueDate) > 0) {
      await setQbStatus(ids, ["active"], "grace");
      const day = daysBetween(inv.dueDate, asOf);
      for (const w of COMPANY_POLICY.gracePeriodWarningDays) {
        if (day >= w) {
          const sentNow = await sendLifecycleNotice({
            eventId: inv.eventId,
            qbIds: ids,
            type: "grace_warning",
            subject: "Your COBRA premium is past due",
            body: `We haven't received your premium of ${formatCents(inv.amountDue)} due ${inv.dueDate}. Pay by ${inv.finalPaymentDate} to keep your coverage.`,
            dedupeKey: `grace-${inv.id}-${w}`,
          });
          if (sentNow) warned++;
        }
      }
    }
    if (r.status === "shortfall_cure") {
      await sendLifecycleNotice({
        eventId: inv.eventId,
        qbIds: ids,
        type: "shortfall_cure",
        subject: "Your COBRA payment was a little short",
        body: `Your payment was ${formatCents(r.evaluation.shortfall)} short. Please pay the difference by ${r.evaluation.cureBy} to keep your coverage.`,
        dedupeKey: `shortfall-${inv.id}`,
      });
    }
    if (r.status === "lapsed") {
      const ended = (await setQbStatus(ids, ["active", "grace"], "terminated", { terminatedOn: asOf, terminationReason: "nonpayment" })) ?? [];
      terminated += ended.length;
      if (ended.length) {
        await sendLifecycleNotice({
          eventId: inv.eventId,
          qbIds: ended.map((q) => q.id),
          type: "early_termination",
          subject: "Your COBRA coverage has ended for nonpayment",
          body: `The premium due ${inv.dueDate} was not paid in full by the end of the grace period (${inv.finalPaymentDate}). Coverage ended as of ${addDays(inv.periodStart, -1)}.`,
          dedupeKey: `early-termination-${inv.id}`,
        });
        await notifyCarriers({ eventId: inv.eventId, action: "terminate", qbIds: ended.map((q) => q.id), effectiveDate: addDays(inv.periodStart, -1), reason: "nonpayment" });
      }
    }
  }
  return { warned, terminated };
}

const CONVERSION_TEXT =
  "If your plan offers a conversion option, you can convert to an individual policy with the carrier when COBRA ends. Ask the carrier within 180 days before your COBRA ends. Losing COBRA at the end of the maximum period also opens a 60-day Marketplace special enrollment period.";

/**
 * Daily: reminders before the maximum coverage date, starting 180 days out
 * with the conversion-rights notice (NOT-17); then the completion letter and a
 * carrier termination on the date. Only the nearest reminder due is sent.
 */
export async function maxCoverageCheckJob(asOf = today()) {
  const db = await getDb();
  const live = await db.select().from(tables.qualifiedBeneficiaries).where(inArray(tables.qualifiedBeneficiaries.status, ["active", "grace"]));
  let warned = 0;
  let ended = 0;
  for (const q of live) {
    const daysLeft = daysBetween(asOf, q.maxCoverageEnd);
    if (daysLeft < 0) {
      await setQbStatus([q.id], ["active", "grace"], "terminated", { terminatedOn: q.maxCoverageEnd, terminationReason: "max_coverage_reached" });
      const company = await getCompany(q.companyId);
      await sendLifecycleNotice({
        eventId: q.eventId,
        qbIds: [q.id],
        type: "completion",
        subject: "Your COBRA coverage is complete",
        body: `COBRA coverage for ${q.firstName} ${q.lastName} ended on ${q.maxCoverageEnd}, the end of the maximum coverage period.${company.stateExtensionApplies ? " You may be able to continue coverage through Cal-COBRA with your carrier for up to 36 months total; your carrier will contact you." : ""} ${CONVERSION_TEXT}`,
        dedupeKey: `max-end-${q.id}`,
      });
      await notifyCarriers({ eventId: q.eventId, action: "terminate", qbIds: [q.id], effectiveDate: q.maxCoverageEnd, reason: "max_coverage_reached" });
      ended++;
      continue;
    }
    const due = [...COMPANY_POLICY.maxCoverageWarningDays].sort((a, b) => a - b).find((w) => daysLeft <= w);
    if (due !== undefined) {
      const sentNow = await sendLifecycleNotice({
        eventId: q.eventId,
        qbIds: [q.id],
        type: due >= 180 ? "conversion_notice" : "coverage_ending",
        subject: `Your COBRA coverage ends ${q.maxCoverageEnd}`,
        body: `COBRA coverage for ${q.firstName} ${q.lastName} ends on ${q.maxCoverageEnd}. ${CONVERSION_TEXT}`,
        dedupeKey: `max-warn-${q.id}-${due}`,
      });
      if (sentNow) warned++;
    }
  }
  return { warned, ended };
}

/** Monthly: bill employers the per-enrollee fee for the previous month (BIL-1). */
export async function employerBillingJob(asOf = today()) {
  const db = await getDb();
  const period = addMonths(startOfMonth(asOf), -1).slice(0, 7);
  const periodEnd = endOfMonth(`${period}-01`);
  const qbs = await db.select().from(tables.qualifiedBeneficiaries).where(inArray(tables.qualifiedBeneficiaries.status, ["active", "grace", "terminated"]));
  const byCompany = new Map<string, number>();
  for (const q of qbs) {
    const wasActive = compareDates(q.cobraStart, periodEnd) <= 0 && (q.status !== "terminated" || (q.terminatedOn && compareDates(q.terminatedOn, `${period}-01`) >= 0 && q.terminationReason !== "initial_premium_not_paid"));
    if (wasActive) byCompany.set(q.companyId, (byCompany.get(q.companyId) ?? 0) + 1);
  }
  let charged = 0;
  for (const [companyId, count] of byCompany) {
    const existing = await db
      .select({ id: tables.employerCharges.id })
      .from(tables.employerCharges)
      .where(and(eq(tables.employerCharges.companyId, companyId), eq(tables.employerCharges.type, "enrollee_month"), eq(tables.employerCharges.period, period)));
    if (existing.length) continue;
    await recordEmployerCharge(companyId, "enrollee_month", count, { type: "period", id: period }, period);
    charged++;
  }
  return { period, companiesCharged: charged };
}

/**
 * Daily: general (initial) notices (NOT-17) for employees whose coverage
 * began on or after the employer went live, within the 90-day window. Plan
 * members covered before go-live got theirs from the prior administrator.
 */
export async function generalNoticesJob(asOf = today()) {
  const db = await getDb();
  const companies = await db.select().from(tables.companies).where(eq(tables.companies.status, "live"));
  let sent = 0;
  for (const company of companies) {
    if (!company.liveAt) continue;
    const liveOn = company.liveAt.toISOString().slice(0, 10);
    const already = new Set(
      (await db.select({ employeeId: tables.notices.employeeId }).from(tables.notices).where(and(eq(tables.notices.companyId, company.id), eq(tables.notices.type, "general_notice")))).map((r) => r.employeeId),
    );
    const employees = await db.select().from(tables.employees).where(and(eq(tables.employees.companyId, company.id), eq(tables.employees.status, "active")));
    for (const employee of employees) {
      if (already.has(employee.id)) continue;
      const covs = await db.select().from(tables.coverages).where(and(eq(tables.coverages.employeeId, employee.id), isNull(tables.coverages.endDate)));
      const start = covs.map((c) => c.startDate).sort()[0];
      if (!start || compareDates(start, liveOn) < 0 || compareDates(start, asOf) > 0) continue;
      if (daysBetween(start, asOf) > 90) continue;
      if (await sendGeneralNotice(company.id, employee.id)) sent++;
    }
  }
  return { sent };
}

/**
 * Daily: tell each covered household about a premium change at least 30 days
 * before new plan rates take effect (NOT-17). Rates are loaded from the plan
 * feed or the plans module with a future effective date.
 */
export async function rateChangeNoticesJob(asOf = today()) {
  const db = await getDb();
  const horizon = addDays(asOf, COMPANY_POLICY.rateChangeNoticeDays);
  const qbs = await db.select().from(tables.qualifiedBeneficiaries).where(inArray(tables.qualifiedBeneficiaries.status, ["elected", "active", "grace"]));
  const eventIds = [...new Set(qbs.map((q) => q.eventId))];
  let sent = 0;
  for (const eventId of eventIds) {
    const [event] = await db.select().from(tables.qualifyingEvents).where(eq(tables.qualifyingEvents.id, eventId));
    const planIds = event!.coverageSnapshot?.plans.map((p) => p.planId) ?? [];
    if (planIds.length === 0) continue;
    const upcoming = [
      ...new Set(
        (await db.select({ effectiveFrom: tables.planRates.effectiveFrom }).from(tables.planRates).where(inArray(tables.planRates.planId, planIds)))
          .map((r) => r.effectiveFrom)
          .filter((d) => compareDates(d, asOf) > 0 && compareDates(d, horizon) <= 0),
      ),
    ].sort();
    for (const effective of upcoming) {
      const before = await householdPremiums(eventId, addDays(effective, -1));
      const after = await householdPremiums(eventId, effective);
      if (before.monthly === after.monthly || after.covered.length === 0) continue;
      if (compareDates(after.maxEnd, effective) < 0) continue;
      const changes = after.lines
        .map((l) => {
          const prior = before.lines.find((b) => b.planId === l.planId);
          return prior && prior.amount !== l.amount ? `${l.planName}: ${formatCents(prior.amount)} to ${formatCents(l.amount)} a month` : null;
        })
        .filter(Boolean);
      const ok = await sendLifecycleNotice({
        eventId,
        qbIds: after.covered.map((q) => q.id),
        type: "rate_change",
        subject: `Your COBRA premium changes on ${effective}`,
        body: [
          `The group health plan's rates change on ${effective}. Your COBRA premium changes from ${formatCents(before.monthly)} to ${formatCents(after.monthly)} a month, starting with the payment due ${effective}.`,
          ...changes,
          "Your COBRA premium is based on the plan's cost, calculated the same way as before. If you pay by autopay, the new amount is charged automatically.",
        ].join("\n"),
        dedupeKey: `rate-change-${effective}`,
      });
      if (ok) sent++;
    }
  }
  return { sent };
}

export const JOBS = {
  "general-notices": generalNoticesJob,
  "send-election-notices": sendElectionNoticesJob,
  "close-election-windows": closeElectionWindowsJob,
  "initial-premium-check": initialPremiumCheckJob,
  "rate-change-notices": rateChangeNoticesJob,
  "generate-invoices": generateInvoicesJob,
  "grace-period-check": gracePeriodCheckJob,
  "max-coverage-check": maxCoverageCheckJob,
  "employer-billing": employerBillingJob,
} as const;
export type JobName = keyof typeof JOBS;

export async function runJob<N extends JobName>(name: N, asOf = today()): Promise<Awaited<ReturnType<(typeof JOBS)[N]>>> {
  const fn = JOBS[name] as (asOf: string) => Promise<Awaited<ReturnType<(typeof JOBS)[N]>>>;
  if (!fn) throw new Error(`Unknown job ${name}`);
  const result = await fn(asOf);
  await audit(SYSTEM, { action: "job.ran", entityType: "job", entityId: name, after: { asOf, result } });
  return result;
}

/** Everything a daily scheduler tick should run, in dependency order. */
export async function runAllJobs(asOf = today()) {
  const results: Record<string, unknown> = {};
  for (const name of Object.keys(JOBS) as JobName[]) results[name] = await runJob(name, asOf);
  return results;
}
