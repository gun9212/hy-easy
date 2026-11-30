// Apart from normalize.ts (which needs node:crypto) so the admin editor can use it in the browser.
const EMAIL_CONTACT = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const SEPARATED_PHONE_CONTACT =
  /(?<!\d)(?:\+?82[-\s.]?0?(?:1[016789]|2|[3-6]\d|70|50\d|80)[-\s.]|\(0\d{1,2}\)\s*|0(?:1[016789]|2|[3-6]\d|70|50\d|80)[-\s.])\d{3,4}[-\s.]\d{4}(?!\d)/g;
const COMPACT_MOBILE_CONTACT = /(?<!\d)01[016789]\d{7,8}(?!\d)/g;
const REPRESENTATIVE_PHONE_CONTACT = /(?<!\d)1(?:5|6|8)\d{2}-\d{4}(?!\d)/g;
export const CONTACT_REDACTED = "[연락처 제외]";

/**
 * Removes display-only recruiter/staff contact details (emails and Korean phone numbers) before text is sent to the
 * external AI classifier, while leaving dates, stipends, and ordinary posting text byte-for-byte unchanged.
 */
export function stripContactInfo(text: string): string {
  return text
    .replace(EMAIL_CONTACT, CONTACT_REDACTED)
    .replace(SEPARATED_PHONE_CONTACT, CONTACT_REDACTED)
    .replace(COMPACT_MOBILE_CONTACT, CONTACT_REDACTED)
    .replace(REPRESENTATIVE_PHONE_CONTACT, CONTACT_REDACTED);
}
