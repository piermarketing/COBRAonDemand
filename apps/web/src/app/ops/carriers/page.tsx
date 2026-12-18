import { listCarriers, listCarrierUpdates } from "@cod/core";
import { ActionForm, SubmitButton } from "@/components/form";
import { Badge, Card, Input, PageHeader, Select, Table } from "@/components/ui";
import { dateTime, humanize } from "@/lib/format";
import { confirmCarrierUpdateAction, saveCarrierAction } from "../actions";

export const metadata = { title: "Ops · Carriers" };

const METHODS = [
  { value: "employer", label: "Through the employer" },
  { value: "email", label: "Email to the carrier" },
  { value: "portal", label: "Carrier portal (employer keys it in)" },
  { value: "edi", label: "EDI 834 file (later)" },
];

export default async function Carriers() {
  const [carriers, pending] = await Promise.all([listCarriers(), listCarrierUpdates({ unconfirmedOnly: true })]);
  return (
    <div className="space-y-6">
      <PageHeader title="Carriers" subtitle="How each carrier learns about COBRA elections and terminations. Carriers are added automatically when plans are imported." />
      <Card title={`Unconfirmed carrier updates (${pending.length})`}>
        <Table
          headers={["Sent", "Employer", "Action", "Plan", "People", "Effective", "Sent to", ""]}
          rows={pending.map(({ update: u, companyName }) => [
            dateTime(u.sentAt),
            companyName,
            <Badge key="a" tone={u.action === "terminate" ? "warn" : "brand"}>{humanize(u.action)}</Badge>,
            String(u.details.plan ?? ""),
            (u.details.people as string[] | undefined)?.join(", ") ?? "",
            u.effectiveDate,
            `${u.sentTo} (${u.channel === "email_carrier" ? "carrier" : "employer"})`,
            <ActionForm key="c" action={confirmCarrierUpdateAction.bind(null, u.id)} className="">
              <SubmitButton variant="secondary">Confirmed</SubmitButton>
            </ActionForm>,
          ])}
          empty="Every carrier update has been confirmed."
        />
      </Card>
      {carriers.map((c) => (
        <Card key={c.id} title={c.name} action={<Badge tone={c.enrollmentMethod === "email" ? "ok" : "neutral"}>{METHODS.find((m) => m.value === c.enrollmentMethod)?.label}</Badge>}>
          <ActionForm action={saveCarrierAction.bind(null, c.id)} className="grid gap-3 sm:grid-cols-5">
            <Select name="enrollmentMethod" defaultValue={c.enrollmentMethod}>
              {METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
            </Select>
            <Input name="contactEmail" type="email" placeholder="Enrollment email" defaultValue={c.contactEmail ?? ""} />
            <Input name="contactName" placeholder="Contact name" defaultValue={c.contactName ?? ""} />
            <Input name="phone" placeholder="Phone" defaultValue={c.phone ?? ""} />
            <SubmitButton variant="secondary">Save</SubmitButton>
            <Input name="notes" placeholder="Notes (group setup, portal URL)" defaultValue={c.notes ?? ""} className="sm:col-span-5" />
          </ActionForm>
        </Card>
      ))}
      {carriers.length === 0 && <Card><p className="text-sm text-ink-muted">No carriers yet.</p></Card>}
    </div>
  );
}
