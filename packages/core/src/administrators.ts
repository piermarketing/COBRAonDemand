import { eq } from "drizzle-orm";
import { getDb, HOUSE_ADMINISTRATOR_ID, tables } from "@cod/db";
import { ADMINISTRATOR } from "./env";

/** The administrator details printed on notices, invoices and portals for one employer (PLT-1). */
export interface AdministratorParty {
  id: string;
  kind: string;
  name: string;
  addressLines: string[];
  phone?: string;
  email?: string;
  website?: string;
  caAdministratorCertificate?: string;
  /** Where mailed checks go: the lockbox address, else the administrator's own address. */
  paymentAddressLines: string[];
}

function lockboxAddress(): string[] | null {
  return process.env.LOCKBOX_ADDRESS ? process.env.LOCKBOX_ADDRESS.split("|") : null;
}

/**
 * Details of an administrator. The house administrator (COBRA on Demand)
 * fills blanks from environment configuration, so a fresh install needs no
 * data entry; other administrators use only what is stored for them.
 */
export async function getAdministrator(administratorId: string): Promise<AdministratorParty> {
  const db = await getDb();
  const [row] = await db.select().from(tables.administrators).where(eq(tables.administrators.id, administratorId));
  if (!row) throw new Error(`Administrator ${administratorId} not found`);
  const house = row.id === HOUSE_ADMINISTRATOR_ID;
  const addressLines = row.addressLines.length ? row.addressLines : house ? ADMINISTRATOR.addressLines : [];
  return {
    id: row.id,
    kind: row.kind,
    name: house && row.name === "COBRA on Demand" ? ADMINISTRATOR.name : row.name,
    addressLines,
    phone: row.phone ?? (house ? ADMINISTRATOR.phone : undefined),
    email: row.email ?? (house ? ADMINISTRATOR.email : undefined),
    website: row.website ?? (house ? ADMINISTRATOR.website : undefined),
    caAdministratorCertificate: row.caAdministratorCertificate ?? (house ? ADMINISTRATOR.caAdministratorCertificate : undefined),
    paymentAddressLines: row.paymentAddressLines ?? (house ? lockboxAddress() : null) ?? addressLines,
  };
}

export async function administratorForCompany(companyId: string): Promise<AdministratorParty> {
  const db = await getDb();
  const [company] = await db.select({ administratorId: tables.companies.administratorId }).from(tables.companies).where(eq(tables.companies.id, companyId));
  return getAdministrator(company?.administratorId ?? HOUSE_ADMINISTRATOR_ID);
}

export async function listAdministrators() {
  const db = await getDb();
  return db.select().from(tables.administrators);
}
