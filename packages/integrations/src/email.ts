import type { IsoDate } from "@cod/rules";

/**
 * Placeholder parser for termination emails (e.g. forwarded from Employee
 * Navigator). The real notification format isn't known yet, so this is
 * deliberately tolerant: it looks for labelled fields ("Termination Date:",
 * "Employee:") anywhere in the subject or body. Replace or extend `PATTERNS`
 * once a real sample email is available. Anything it can't read confidently
 * is routed to a person, never guessed.
 */

export interface ParsedTerminationEmail {
  /** Name exactly as written in the email, e.g. "Chen, Avery" or "Avery Chen". */
  employeeName?: string;
  firstName?: string;
  lastName?: string;
  employeeId?: string;
  ssnLast4?: string;
  terminationDate?: IsoDate;
  reason?: string;
  /** Every field needed to open an event was found. */
  complete: boolean;
  /** Human-readable reasons the email couldn't be fully read. */
  problems: string[];
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

const pad = (n: number) => String(n).padStart(2, "0");

function validIso(y: number, m: number, d: number): IsoDate | undefined {
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return undefined;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** Accepts 2026-12-31, 12/31/2026, 12/31/26, 12-31-2026, "December 31, 2026", "31 Dec 2026". */
export function parseDate(raw: string): IsoDate | undefined {
  const s = raw.trim().replace(/(\d)(st|nd|rd|th)\b/gi, "$1");
  let m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return validIso(+m[1]!, +m[2]!, +m[3]!);
  m = s.match(/(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})\b/);
  if (m) return validIso(m[3]!.length === 2 ? 2000 + +m[3]! : +m[3]!, +m[1]!, +m[2]!);
  m = s.match(/([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})/);
  if (m) {
    const mi = MONTHS.findIndex((x) => x.startsWith(m![1]!.toLowerCase().slice(0, 3)));
    if (mi >= 0) return validIso(+m[3]!, mi + 1, +m[2]!);
  }
  m = s.match(/(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})/);
  if (m) {
    const mi = MONTHS.findIndex((x) => x.startsWith(m![2]!.toLowerCase().slice(0, 3)));
    if (mi >= 0) return validIso(+m[3]!, mi + 1, +m[1]!);
  }
  return undefined;
}

/** Value after a label on the same line, e.g. "Termination Date: 12/31/2026". */
function labelled(text: string, labels: string[]): string | undefined {
  for (const label of labels) {
    const re = new RegExp(`^[>\\s*\\-•]*${label}\\s*[:\\-–]\\s*(.+?)\\s*$`, "im");
    const m = text.match(re);
    if (m?.[1]) return m[1].trim();
  }
  return undefined;
}

export function splitName(raw: string): { firstName: string; lastName: string } | undefined {
  const name = raw.replace(/\(.*?\)/g, "").replace(/\s+/g, " ").trim();
  if (!name) return undefined;
  if (name.includes(",")) {
    const [last, first] = name.split(",").map((x) => x.trim());
    if (first && last) return { firstName: first.split(" ")[0]!, lastName: last };
  }
  const parts = name.split(" ");
  if (parts.length < 2) return undefined;
  return { firstName: parts[0]!, lastName: parts[parts.length - 1]! };
}

export function parseTerminationEmail(input: { subject?: string; text: string }): ParsedTerminationEmail {
  const text = input.text.replace(/\r/g, "");
  const problems: string[] = [];

  const employeeName = labelled(text, ["Employee(?: Name)?", "Name", "Associate", "Terminated Employee"]);
  const dateRaw = labelled(text, ["(?:Termination|Term|Separation|Last Day Worked|Effective)(?: Date)?", "Date of Termination"]);
  const reason = labelled(text, ["(?:Termination )?Reason", "Type of Termination"]);
  const employeeId = labelled(text, ["Employee (?:ID|Number|#)", "Emp(?:loyee)? ID"]);
  const ssnRaw = labelled(text, ["SSN(?: \\(last 4\\))?", "Last 4(?: of SSN)?"]);

  const name = employeeName ? splitName(employeeName) : undefined;
  if (!employeeName) problems.push("Couldn't find the employee's name.");
  else if (!name) problems.push(`Couldn't read the employee name "${employeeName}".`);

  const terminationDate = dateRaw ? parseDate(dateRaw) : undefined;
  if (!dateRaw) problems.push("Couldn't find a termination date.");
  else if (!terminationDate) problems.push(`Couldn't read the termination date "${dateRaw}".`);

  const ssnDigits = ssnRaw?.replace(/\D/g, "");
  return {
    employeeName,
    firstName: name?.firstName,
    lastName: name?.lastName,
    employeeId: employeeId || undefined,
    ssnLast4: ssnDigits && ssnDigits.length >= 4 ? ssnDigits.slice(-4) : undefined,
    terminationDate,
    reason: reason || undefined,
    complete: Boolean(name && terminationDate),
    problems,
  };
}

/** Pull the address out of "Name <a@b.com>" or a bare address. */
export function bareAddress(raw: string): string {
  const m = raw.match(/<([^>]+)>/);
  return (m ? m[1]! : raw).trim().toLowerCase();
}
