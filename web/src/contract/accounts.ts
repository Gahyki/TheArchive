import { z } from "zod";
import type { components } from "./api.gen.js";

type ApiSchemas = components["schemas"];

/** TheWeb's roles, highest first. */
export const ROLES = ["owner", "premium", "member"] as const;
export const Role = z.enum(ROLES);
export type Role = ApiSchemas["Role"];

/** Roles Archive admits. Members are refused. */
export const ARCHIVE_ROLES: readonly Role[] = ["owner", "premium"];

/** How app.gahyki.com names each role; the account panel shows the same. */
export const ROLE_LABELS: Readonly<Record<Role, string>> = { owner: "Owner", premium: "Premium", member: "Member" };

/** A first or last name, from app.gahyki.com's profile. Shown, never checked. */
export const AccountName = z.string().min(1).max(100);

export const Account = z.object({
  sub: z.string().min(1).max(255),
  email: z.email(),
  role: Role,
  firstName: AccountName.nullable(),
  lastName: AccountName.nullable(),
});
export type Account = ApiSchemas["Account"];

/** "First Last" when the account has both names, else null. */
export function accountName(account: Pick<Account, "firstName" | "lastName">): string | null {
  return account.firstName && account.lastName ? `${account.firstName} ${account.lastName}` : null;
}

export const MeResponse = z.object({ account: Account });
export type MeResponse = ApiSchemas["MeResponse"];
