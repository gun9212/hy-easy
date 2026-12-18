import type { ClassificationInput, PostingMajors, Role } from "./domain";
import { SEOUL_COLLEGES, SEOUL_MAJORS, type Major } from "./majors";

const college = (name: (typeof SEOUL_COLLEGES)[number]["college"]): Major[] => [
  ...SEOUL_COLLEGES.find(c => c.college === name)!.majors,
];
const ENGINEERING: Major[] = [...college("공과대학"), "정보공학전공"];
const COMPUTING: Major[] = ["컴퓨터소프트웨어학부", "데이터사이언스학부", "정보시스템학과", "정보공학전공"];

/**
 * Groups a posting names instead of single majors, and the Seoul majors each one stands for. The model reads the
 * major list by college, so it leaves out 정보공학전공 and 경영공학전공 (기술혁신대학) when a posting says 공학계열 or
 * 상경계열, lists one major for "컴퓨터공학", and skips most of a college list. Agreed with the operator on 2026-12-17:
 * 정보공학 is engineering, 경영공학 is business, and design postings map to the three design-related Seoul majors
 * (디자인대학 is on the ERICA campus). Phrases added after a scan of all 522 stored postings' major lines (2026-12-17):
 * 인문사회계열 is the most common (39 lines) and covers the humanities, social science and policy colleges.
 * Patterns run on the line with whitespace removed (HY-WEP splits words: "경 영대학").
 * byName: false for groups named by topic ("컴퓨터", "디자인"); they only count outside the Seoul major names on the
 * line, so "컴퓨터소프트웨어학부" or "실내건축디자인" (a posting naming exactly who may apply) adds nothing.
 */
const BUSINESS: Major[] = [...college("경영대학"), ...college("경제금융대학"), "경영공학전공"];
/** Every Seoul college by name ("생활과학대학", "예술·체육대학"), so a list of colleges needs no group of its own. */
const COLLEGE_GROUPS = SEOUL_COLLEGES.filter(c => c.majors.length > 1 || c.majors[0] !== c.college).map(c => ({
  pattern: new RegExp(c.college.replace("·", "·?")),
  majors: () => (c.college === "공과대학" ? ENGINEERING : [...c.majors]),
  byName: true,
}));
const GROUPS: readonly { pattern: RegExp; majors: () => Major[]; byName: boolean }[] = [
  ...COLLEGE_GROUPS,
  { pattern: /이공계/, majors: () => [...ENGINEERING, ...college("자연과학대학")], byName: true },
  { pattern: /(^|[^가-힣]|등|및|외|의|·)공학계열|공과계열/, majors: () => ENGINEERING, byName: true },
  { pattern: /자연계열|자연과학계열/, majors: () => college("자연과학대학"), byName: true },
  { pattern: /상경계열|상경대|경상계열|경영계열/, majors: () => BUSINESS, byName: true },
  {
    pattern: /인문사회계열/,
    majors: () => [...college("인문과학대학"), ...college("사회과학대학"), ...college("정책과학대학")],
    byName: true,
  },
  { pattern: /사회과학계열|사회계열/, majors: () => college("사회과학대학"), byName: true },
  { pattern: /법.?행정계열|행정계열/, majors: () => college("정책과학대학"), byName: true },
  { pattern: /인문계열/, majors: () => college("인문과학대학"), byName: true },
  { pattern: /사범계열|사범·?교육학?계열|교육학?계열/, majors: () => college("사범대학"), byName: true },
  {
    pattern: /어문계열/,
    majors: () => ["국어국문학과", "중어중문학과", "영어영문학과", "독어독문학과", "국어교육과", "영어교육과"],
    byName: true,
  },
  {
    pattern: /미디어·?영상계열|미디어계열/,
    majors: () => ["미디어커뮤니케이션학과", "연극영화학과", "글로벌콘텐츠융합학부"],
    byName: true,
  },
  { pattern: /마케팅계열/, majors: () => ["경영학부", "미디어커뮤니케이션학과"], byName: true },
  { pattern: /광고계열/, majors: () => ["미디어커뮤니케이션학과"], byName: true },
  {
    pattern: /전자공학계열|전자전기계열|전기전자계열/,
    majors: () => ["융합전자공학부", "전기공학전공", "반도체공학과"],
    byName: true,
  },
  {
    pattern: /예체능|예술계열|체육계열/,
    majors: () => [...college("음악대학"), ...college("예술·체육대학")],
    byName: true,
  },
  {
    // "전산세무회계" is a certificate, not a major.
    pattern: /컴퓨터|소프트웨어|SW|전산(?!세무|회계)/i,
    majors: () => COMPUTING,
    byName: false,
  },
  { pattern: /디자인/, majors: () => ["실내건축디자인학과", "응용미술교육과", "의류학과"], byName: false },
];
/** Lines that talk about majors; other lines ("SW 개발 경험", "디자인 툴 활용") are about skills or tasks. */
const MAJOR_LINE = /전공|학과|학부|계열|선발대상|단과대/;
const PREFERENCE = /우대|선호/;
/** The line HY-WEP uses to set who may apply ("*전공 : 공학계열", "선발대상: 경영대학"), read with whitespace removed. */
const ELIGIBILITY_LINE = /^[^가-힣A-Za-z0-9]*(전공|선발대상):/;
/** The 자격 요건 전공 line. It is more detailed than the 선발대상 summary, so it wins when the two disagree. */
const MAJOR_REQUIREMENT_LINE = /^[^가-힣A-Za-z0-9]*전공:/;
const NO_RESTRICTION = /무관|제한없|관계없|상관없|불문|모든전공|전공전체|전학과/;
/** Same cap as majorsSchema: a posting may list every college. */
const MAX_LISTED = SEOUL_MAJORS.length;

/** A skill line that only says 계열 ("MS Office 계열 소프트웨어 활용 가능자"), not a major. */
const SKILL_LINE = /^(?!.*(전공|학과|학부|선발대상)).*(활용|가능자|office|오피스)/i;
/**
 * "상경, 미디어, 어문 계열" → "상경계열,미디어계열,어문계열", so each word before a shared 계열 is read as a group.
 * Only when 계열 stands apart after a space: in "교육학 / 교육공학 / 인문사회계열" it belongs to the last word alone.
 * Runs on the raw line and returns it with whitespace removed.
 */
export function distributeGroupWord(line: string): string {
  return line
    .replace(/((?:[가-힣]+\s*[,/·.]\s*)+)([가-힣]+)\s+계열/g, (_, head: string, last: string) => {
      // Share 계열 only back to the last item that is complete on its own ("인문사회계열 / 예체능, 디자인 계열").
      const words = head.split(/\s*[,/·.]\s*/).filter(Boolean);
      const complete = words.map(w => /(계열|학과|학부|전공)$/.test(w));
      const cut = complete.lastIndexOf(true) + 1;
      return [...words.slice(0, cut), ...[...words.slice(cut), last].map(w => `${w}계열`)].join(",");
    })
    .replace(/\s+/g, "");
}

/**
 * Seoul major names without their 학과/학부/전공 ending, for postings that write "실내건축디자인" or "컴퓨터소프트웨어".
 * Two-letter stems ("경영", "화학") are left out: they also name subjects and groups.
 */
const MAJOR_STEMS = SEOUL_MAJORS.map(m => m.replace(/(학과|학부|전공|과)$/, "")).filter(stem => stem.length >= 3);
/** The text with Seoul major names taken out, so "컴퓨터" in "컴퓨터소프트웨어학부" does not read as the 컴퓨터 group. */
function withoutSeoulMajors(compact: string): string {
  return MAJOR_STEMS.reduce((text, stem) => text.split(stem).join(" "), compact);
}

/**
 * Adds every major of a group the posting names in its 선발대상 or 자격요건 lines: to required when the line sets who
 * may apply and the model found a major restriction (or the line is the posting's 전공:/선발대상: line, whatever the model
 * read), to preferred when the line (or a parenthesis in it) says 우대/선호. A line in a no-restriction posting that is
 * not a preference ("이공계 전공자" under 요구 역량 of a 전공무관 posting) adds nothing, as the prompt only lets 우대/선호
 * majors into preferred. Attachments are left alone: they often list many
 * departments. Preferred never repeats a required major.
 */
export function expandMajorGroups(input: ClassificationInput, majors: PostingMajors): PostingMajors {
  const required = new Set<Major>(majors.required as Major[]);
  const preferred = new Set<Major>(majors.preferred as Major[]);
  let requirement = majors.requirement;
  const lines = `${input.practiceInfo}\n${input.qualifications}`.split("\n");
  // The model sometimes reads "*전공 : 공학계열" as any major. A 전공:/선발대상: line that names a group decides, unless
  // the 전공: line says the posting is open to every major ("*전공 : 전공 무관, 소프트웨어/컴퓨터 …" under a 선발대상
  // that lists the same fields). A 선발대상 that says 전공무관 does not stop a 전공: line that names colleges: the
  // operator labelled "선발대상: 전공무관 / *전공 : 공과대학, 인문과학대학, …" as those colleges (holdout v4).
  const open = lines.some(line => {
    const compact = line.replace(/\s+/g, "");
    return MAJOR_REQUIREMENT_LINE.test(compact) && NO_RESTRICTION.test(compact.replace(/\([^)]*\)?/g, ""));
  });
  const add = (text: string, target: Set<Major>) => {
    const groups = GROUPS.filter(g => g.pattern.test(g.byName ? text : withoutSeoulMajors(text)));
    for (const g of groups) for (const m of g.majors()) target.add(m);
    return groups.length > 0;
  };
  for (const line of lines) {
    const compact = distributeGroupWord(line);
    if (!MAJOR_LINE.test(compact) || SKILL_LINE.test(compact)) continue;
    // A parenthesis may add a preference ("법행정계열(행정학과 우대)") or an aside ("(교직 이수자 우대)") to a line that
    // sets who may apply, so 우대 counts for the whole line only outside parentheses ("상경계열(경영) 전공자 우대").
    const asides = [...compact.matchAll(/\(([^)]*)\)?/g)].map(m => m[1]);
    const outside = compact.replace(/\([^)]*\)?/g, "");
    if (PREFERENCE.test(outside)) {
      add(compact, preferred);
      continue;
    }
    for (const aside of asides) if (PREFERENCE.test(aside)) add(aside, preferred);
    const setsWhoMayApply = requirement !== "any" || (!open && ELIGIBILITY_LINE.test(compact));
    if (setsWhoMayApply && !NO_RESTRICTION.test(outside) && add(outside, required)) requirement = "listed";
  }
  return {
    ...majors,
    requirement,
    required: [...required].slice(0, MAX_LISTED),
    preferred: [...preferred].filter(m => !required.has(m)).slice(0, MAX_LISTED),
  };
}

/** Same cap as majorsSchema.related. */
const MAX_RELATED = 5;
const COMPUTING_ROLES: readonly Role[] = ["개발", "데이터·AI", "인프라·보안"];

/**
 * Software, data and infrastructure work fits the four computing majors whatever the posting asks for, so they go
 * first in related ("내 전공 관련 업무"), ahead of the model's picks. Not preferred: that would show "내 전공 우대" for a
 * preference the posting never states (operator decision, 2026-12-17). Majors already required or preferred are skipped.
 */
export function addComputingRelated(primaryRole: Role, majors: PostingMajors): PostingMajors {
  if (!COMPUTING_ROLES.includes(primaryRole)) return majors;
  const listed = new Set<string>([...majors.required, ...majors.preferred]);
  const related = [...new Set<Major>([...COMPUTING, ...(majors.related as Major[])])].filter(m => !listed.has(m));
  return { ...majors, related: related.slice(0, MAX_RELATED) };
}
