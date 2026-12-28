/** The Quo contact id is written by quo-sync-contact. A customer save must not send it. */
export function customerWithoutQuoId<T extends object>(row: T): Omit<T, "quo_contact_id"> {
  const { quo_contact_id: _id, ...rest } = row as T & { quo_contact_id?: unknown };
  return rest;
}

let quoContactWarning = "";

export function setQuoContactWarning(message: string) {
  quoContactWarning = message.trim();
}

/** Last Quo warning from a customer save. Reading it clears it. */
export function takeQuoContactWarning(): string {
  const message = quoContactWarning;
  quoContactWarning = "";
  return message;
}
