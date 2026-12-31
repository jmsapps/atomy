import { isSensitive, type CredentialRole } from "@atomy/core";

export const ROLE_LABELS: Record<CredentialRole, string> = {
  username: "Username",
  password: "Password",
  pin: "PIN",
  other: "Other",
};

export const isHidden = isSensitive;
