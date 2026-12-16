/** A checklist photo, stored in the private job-photos bucket. */

export const JOB_PHOTO_BUCKET = "job-photos";

/** {owner}/{checklist item}/{photo}.jpg — the first folder is the business. */
export function jobPhotoPath(ownerId: string, itemId: string, photoId: string): string {
  return `${ownerId.trim().toLowerCase()}/${itemId.trim().toLowerCase()}/${photoId.trim().toLowerCase()}.jpg`;
}
