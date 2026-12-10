export const META_IDENTIFIER_PREFIXES = {
  metaLeadId: "l:",
  adId: "ag:",
  adsetId: "as:",
  campaignId: "c:",
  formId: "f:",
} as const;

export type MetaIdentifierField = keyof typeof META_IDENTIFIER_PREFIXES;
export type SheetMetaIdentifiers = Record<MetaIdentifierField, string | null>;

const META_PERMISSION_PLACEHOLDER = "You don't have enough permission. Please refer to this help: https://www.facebook.com/business/help/766393076839635";
const OPTIONAL_AD_FIELDS = ["adId", "adsetId", "campaignId"] as const;

/** This exact provider error is unavailable metadata, never a guessed Meta ID. */
export function unavailableSheetAdIdentifiers(row: Partial<Record<MetaIdentifierField, unknown>>) {
  const unavailable: Partial<Record<MetaIdentifierField, string>> = {};
  for (const field of OPTIONAL_AD_FIELDS) {
    const value = row[field];
    if (typeof value === "string" && value.trim() === META_IDENTIFIER_PREFIXES[field] + META_PERMISSION_PLACEHOLDER) {
      unavailable[field] = value;
    }
  }
  return unavailable;
}

/** Meta identifiers must remain strings: a JS number can already have lost digits. */
export function normalizeMetaIdentifier(value: unknown, field: MetaIdentifierField): string | null {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  const prefix = META_IDENTIFIER_PREFIXES[field];
  const id = raw.startsWith(prefix) ? raw.slice(prefix.length) : raw;
  return /^[1-9]\d{0,31}$/.test(id) ? id : null;
}

export function sheetMetaIdentifiers(row: Partial<Record<MetaIdentifierField, unknown>>, bodyFormId?: unknown) {
  const formValue = row.formId == null || (typeof row.formId === "string" && !row.formId.trim())
    ? bodyFormId : row.formId;
  const values = { ...row, formId: formValue };
  const ids = {} as SheetMetaIdentifiers;
  const invalidFields: MetaIdentifierField[] = [];
  for (const field of Object.keys(META_IDENTIFIER_PREFIXES) as MetaIdentifierField[]) {
    const value = values[field];
    ids[field] = normalizeMetaIdentifier(value, field);
    const supplied = value != null && !(typeof value === "string" && !value.trim());
    if (supplied && !ids[field]) invalidFields.push(field);
  }
  return { ids, invalidFields };
}
