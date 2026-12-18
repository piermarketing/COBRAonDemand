import type { IsoDate } from "@cod/rules";
import { formatDate, TEMPLATE_VERSIONS } from "./templates";
import type { Packet, Party } from "./types";

export interface GeneralNoticeContext {
  noticeDate: IsoDate;
  employer: Party & { state: string };
  administrator: Party;
  planName: string;
  /** The covered employee and, when covered, the spouse: the notice goes to both at their address. */
  addressee: { name: string; addressLines: string[]; email?: string };
  coveredNames: string[];
  coverageStart: IsoDate;
  portalUrl: string;
}

/**
 * General (initial) COBRA notice (29 CFR 2590.606-1), due within 90 days of
 * coverage starting, to the employee and covered spouse. Condensed from the
 * DOL model general notice. DRAFT: ERISA counsel to review before go-live.
 */
export function buildGeneralNotice(ctx: GeneralNoticeContext): Packet {
  const contact = `${ctx.administrator.name}, ${ctx.administrator.addressLines.join(", ")}${ctx.administrator.phone ? `, ${ctx.administrator.phone}` : ""}${ctx.administrator.email ? `, ${ctx.administrator.email}` : ""}`;
  return {
    kind: "general",
    noticeDate: ctx.noticeDate,
    addressee: ctx.addressee,
    enrolleeUrl: ctx.portalUrl,
    documents: [
      {
        id: "general_notice",
        title: "Model general notice of COBRA continuation coverage rights",
        templateVersion: TEMPLATE_VERSIONS.general_notice,
        rule: "29 CFR 2590.606-1",
        sections: [
          {
            paragraphs: [
              formatDate(ctx.noticeDate),
              [ctx.addressee.name, ...ctx.addressee.addressLines].join("\n"),
              `You are getting this notice because you recently gained coverage under the ${ctx.planName} (the Plan), sponsored by ${ctx.employer.name}, starting ${formatDate(ctx.coverageStart)}. It explains COBRA continuation coverage, when it may become available to you and your family, and what you need to do to protect your right to get it.`,
              `Covered by this notice: ${ctx.coveredNames.join(", ")}. This notice has only a summary of your rights; for more, see the Plan's Summary Plan Description or contact the Plan Administrator.`,
            ],
            callout: "Keep this notice. You may need it if your health coverage ends.",
          },
          {
            heading: "What is COBRA continuation coverage?",
            paragraphs: [
              "COBRA continuation coverage is a continuation of Plan coverage when it would otherwise end because of a life event called a \"qualifying event.\" After a qualifying event, COBRA continuation coverage must be offered to each person who is a \"qualified beneficiary.\" You, your spouse and your dependent children could become qualified beneficiaries if coverage under the Plan is lost because of the qualifying event. Qualified beneficiaries who elect COBRA may have to pay for it.",
              "There may be other options for you and your family. When coverage is lost, you may be able to buy coverage through the Health Insurance Marketplace, where you could qualify for lower costs, or enroll in another group health plan (such as a spouse's plan) during a special enrollment period.",
            ],
          },
          {
            heading: "Qualifying events",
            bullets: [
              "Employee: your hours of employment are reduced, or your employment ends for any reason other than gross misconduct.",
              "Spouse: the employee dies; the employee's hours are reduced; the employee's employment ends (other than for gross misconduct); the employee becomes entitled to Medicare (Part A, Part B, or both); or you become divorced or legally separated from the employee.",
              "Dependent children: any of the events for the spouse above, or the child stops being eligible as a \"dependent child.\"",
            ],
          },
          {
            heading: "You must give notice of some qualifying events",
            paragraphs: [
              `For divorce or legal separation, or a dependent child losing eligibility, you must notify the Plan Administrator within 60 days after the event. Send notice to: ${contact}.`,
              "The employer notifies the Plan Administrator when employment ends, hours are reduced, the employee dies, or the employee becomes entitled to Medicare.",
            ],
          },
          {
            heading: "How long COBRA lasts, and how it can be extended",
            bullets: [
              "Coverage generally lasts up to 18 months after employment ends or hours are reduced, and up to 36 months for the other qualifying events.",
              "Disability extension: if anyone in your family is determined by Social Security to be disabled and you notify the Plan Administrator in time, the whole family may get up to 11 more months (29 in total). The disability must start before the 60th day of COBRA coverage and last at least until the end of the 18 months.",
              "Second qualifying event: the spouse and children can get up to 18 more months (36 in total) if a second qualifying event happens during the first 18 months and the Plan is properly notified.",
            ],
          },
          {
            heading: "Questions and keeping us informed",
            paragraphs: [
              `Plan contact: ${contact}. Manage your notices and contact details at ${ctx.portalUrl}.`,
              "To protect your family's rights, let the Plan Administrator know about any changes in address for you or your family members, and keep a copy of any notices you send.",
              "For more information about your rights under ERISA, the Affordable Care Act and other laws affecting group health plans, contact the U.S. Department of Labor's Employee Benefits Security Administration at www.dol.gov/ebsa or 1-866-444-3272. For more about the Marketplace, visit www.HealthCare.gov.",
            ],
          },
        ],
      },
    ],
  };
}
