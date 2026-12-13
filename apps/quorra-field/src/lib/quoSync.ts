/** The Quo contact id is written by quo-sync-contact. A customer save must not send it. */
export function customerWithoutQuoId<T extends object>(row: T): Omit<T, "quo_contact_id"> {
  const { quo_contact_id: _id, ...rest } = row as T & { quo_contact_id?: unknown };
  return rest;
}
