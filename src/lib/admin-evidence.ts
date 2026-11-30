import { stripContactInfo } from "./contact-info";
import { collapseWhitespace, MIN_QUOTE_CHARS, type Classification, type Posting } from "./domain";

const QUOTE_CHARS = 300;

/**
 * The quote the admin editor saves with a role: the start of the first source text long enough for assertEvidence,
 * the attached file last. Contacts are removed first because the server checks quotes against text without them.
 */
export function pickAdminEvidence(
  p: Pick<Posting, "tasks" | "practiceInfo" | "qualifications" | "attachment">,
): Classification["evidence"][number] | null {
  const sources = [
    ["tasks", p.tasks],
    ["practiceInfo", p.practiceInfo],
    ["qualifications", p.qualifications],
    ["attachment", p.attachment?.text ?? ""],
  ] as const;
  for (const [field, text] of sources) {
    const quote = stripContactInfo(text).trim().slice(0, QUOTE_CHARS);
    if (collapseWhitespace(quote).length >= MIN_QUOTE_CHARS) return { field, quote };
  }
  return null;
}
