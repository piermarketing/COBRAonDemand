import { listInboundEmails } from "@cod/core";
import { Badge, Card, PageHeader } from "@/components/ui";
import { dateTime, humanize } from "@/lib/format";

export const metadata = { title: "Ops · Inbound email" };

const TONE = { event_created: "ok", needs_review: "warn", duplicate: "neutral", rejected: "danger" } as const;

export default async function InboundEmailPage() {
  const rows = await listInboundEmails();
  return (
    <>
      <PageHeader title="Inbound email" subtitle="Termination emails forwarded by employers (for example from Employee Navigator), with what we read and what we did. Anything marked needs review also sits in the exception queue." />
      <div className="space-y-3">
        {rows.slice(0, 150).map((m) => (
          <Card key={m.id}>
            <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
              <Badge tone={TONE[m.status]}>{humanize(m.status)}</Badge>
              <span>from {m.fromAddress}</span>
              <span>· {dateTime(m.receivedAt)}</span>
            </div>
            {m.subject && <p className="mt-2 font-medium text-ink">{m.subject}</p>}
            {m.note && <p className="mt-1 text-sm text-ink-soft">{m.note}</p>}
            <details className="mt-2">
              <summary className="cursor-pointer text-xs text-brand">Original message</summary>
              <pre className="mt-2 whitespace-pre-wrap font-sans text-sm text-ink-soft">{m.textBody}</pre>
            </details>
          </Card>
        ))}
        {rows.length === 0 && <Card><p className="text-sm text-ink-muted">No inbound email yet.</p></Card>}
      </div>
    </>
  );
}
