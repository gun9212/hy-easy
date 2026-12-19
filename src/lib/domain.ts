import type { Classification, ClassificationOutput, PostingMajors } from "./classification-schema";
import { periodMonths, regionOf } from "./filter-options";
import { neighborMajors, type Major } from "./majors";

export const ROLES = [
  "개발",
  "데이터·AI",
  "인프라·보안",
  "기획",
  "디자인",
  "마케팅",
  "영업",
  "경영지원",
  "재무·회계",
  "금융·보험",
  "연구개발",
  "생산·품질",
  "기타",
] as const;
export type Role = (typeof ROLES)[number];
export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}
/** Most characters a search query may have; longer input is cut so URLs never hit HTTP 431 header limits. */
export const MAX_SEARCH_QUERY_CHARS = 100;
export const APPLICATION_STATUSES = ["in_progress", "rejection_pending", "rejected", "accepted", "unknown"] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];
export const STATUS_LABELS: Record<ApplicationStatus, string> = {
  in_progress: "지원 진행 중",
  rejection_pending: "탈락 통보 · 처리 대기",
  rejected: "HY-WEP 탈락 처리 완료",
  accepted: "합격",
  unknown: "상태 확인 필요",
};
export const MAJOR_REQUIREMENTS = ["any", "listed", "unknown"] as const;
/** Most secondary-role quotes the model may give; at most two roles survive verifySecondaryRoles. */
export const MAX_SECONDARY_EVIDENCE = 4;
// Zod schemas live in classification-schema.ts so client bundles that only need these types skip zod.
export type { Classification, ClassificationOutput, PostingMajors };

export type MajorFit = "required" | "preferred" | "adjacent" | "related" | "stale" | "other" | "none";
export const MAJOR_FIT_LABELS: Record<Exclude<MajorFit, "none">, string> = {
  required: "내 전공 지원 대상",
  preferred: "내 전공 우대",
  adjacent: "비슷한 전공 대상",
  related: "내 전공 관련 업무",
  stale: "원문 확인 필요",
  other: "다른 전공 대상",
};
/** How a student's major fits a posting. "none" means nothing to say (no major chosen or no data). */
export function majorFit(posting: Posting, major: Major | null): MajorFit {
  const m = posting.classification?.majors;
  if (!major || !m) return "none";
  // Source text changed since classification: keep the posting visible until re-classified instead of hiding by stale majors.
  if (posting.classificationStale) return "stale";
  if (m.requirement === "listed" && m.required.includes(major)) return "required";
  if (m.preferred.includes(major)) return "preferred";
  // Restricted to majors in the student's field (e.g. 컴퓨터소프트웨어학부 for 정보공학전공): often open as 관련 전공.
  if (m.requirement === "listed") return neighborMajors(major).some(n => m.required.includes(n)) ? "adjacent" : "other";
  return m.related.includes(major) ? "related" : "none";
}
/**
 * What the classifier reads. attachment/department are present only for postings whose tasks just point to an
 * attached file (see worker/attachments.ts); other postings keep the three-field shape and their hashes.
 */
export type ClassificationInput = {
  practiceInfo: string;
  qualifications: string;
  tasks: string;
  attachment?: string;
  department?: string;
};
/** Text pulled out of the posting's attached PDF with a plain PDF reader (no AI). The file itself is not kept. */
export type PostingAttachment = {
  fileName: string;
  /** sha256 of the downloaded file. */
  fileHash: string;
  pages: number;
  text: string;
  truncated: boolean;
  extractedAt: string;
};
export type Posting = {
  id: string;
  sourceId: string;
  sourceUrl: string;
  company: string;
  department: string;
  title: string;
  term: string;
  location: string;
  period: string;
  headcount: number | null;
  /** Live applicant count from the HY-WEP list. Excluded from change history. */
  applicants: number | null;
  programType: string;
  majors: string;
  stipend: { amount: number | null; unit: "month" | "hour" | "total" | "unknown"; raw: string };
  deadline: { raw: string; at: string | null; date: string | null; precision: "minute" | "date" | "unknown" };
  recruitment: "open" | "closed" | "unknown";
  practiceInfo: string;
  qualifications: string;
  tasks: string;
  benefits: string;
  events: { label: string; raw: string }[];
  /** Only for postings whose tasks say "see the attached file" and whose attachment is a readable PDF. */
  attachment?: PostingAttachment;
  firstSeenAt: string;
  updatedAt: string;
  lastCheckedAt: string;
  /** Latest change to the source text or classification (from posting_view); browsers sync from it. */
  changedAt?: string;
  classification: Classification | null;
  classificationSource: "ai" | "admin" | "sample" | null;
  classificationStale: boolean;
  /**
   * Set on the list copy the browser syncs: the source texts, attachment text and classification evidence are left
   * out (see posting-body.ts) and fetched from /api/postings/[id] when a detail or comparison opens.
   */
  bodyOmitted?: true;
};
export type Application = { id: string; postingId: string; status: ApplicationStatus; updatedAt: string };
export type Decision = { status: "available" | "blocked" | "closed" | "unknown"; label: string; reason: string };

export function isBlocking(status: ApplicationStatus) {
  return status !== "rejected";
}

/** The fields the recruitment and deadline rules read, so callers can check them without the whole posting. */
export type PostingSchedule = Pick<Posting, "recruitment" | "deadline"> & Partial<Posting>;

export function eligibility(posting: PostingSchedule, applications: Application[], now = new Date()): Decision {
  if (posting.recruitment === "closed")
    return { status: "closed", label: "모집 마감", reason: "원문에서 모집 마감이 확인되었습니다." };
  const deadline = posting.deadline;
  if (deadline.at && Date.parse(deadline.at) <= now.getTime())
    return { status: "closed", label: "모집 마감", reason: "지원 마감 시각이 지났습니다." };
  const today = kstDate(now);
  if (deadline.precision === "date" && deadline.date && deadline.date < today)
    return { status: "closed", label: "모집 마감", reason: "마감일이 지났습니다. 원문의 마감 시각은 미기재입니다." };
  const active = applications.find(a => isBlocking(a.status));
  if (active)
    return {
      status: active.status === "unknown" ? "unknown" : "blocked",
      label: active.status === "unknown" ? "확인 필요" : "진행 중 지원으로 제한",
      reason:
        active.status === "rejection_pending"
          ? "탈락 통보를 받았더라도 HY-WEP의 탈락 처리 완료를 확인해야 다음 지원이 가능합니다."
          : active.status === "accepted"
            ? "합격 상태입니다. 다음 지원 가능 여부는 현장실습지원팀에 확인해야 합니다."
            : active.status === "unknown"
              ? "진행 중인 지원 상태를 먼저 확인해 주세요."
              : "HY-WEP에서 진행 중인 지원이 있습니다. 해당 지원의 탈락 처리가 완료되어야 다음 지원이 가능합니다.",
    };
  if (
    posting.recruitment === "unknown" ||
    deadline.precision !== "minute" ||
    !deadline.at ||
    !Number.isFinite(Date.parse(deadline.at))
  )
    return {
      status: "unknown",
      label: "확인 필요",
      reason: "정확한 마감 시각 또는 모집 상태가 확인되지 않았습니다. 원문을 확인해 주세요.",
    };
  return {
    status: "available",
    label: "일정상 지원 가능",
    reason: "진행 중인 지원이 없고 마감 전입니다. 학과·학년 등 지원 자격과 HY-WEP의 현재 상태는 별도로 확인해 주세요.",
  };
}

export function simulate(posting: Posting, releaseAt: string, now = new Date()): Decision {
  const at = new Date(releaseAt);
  if (!releaseAt || !Number.isFinite(at.getTime()) || at < now)
    return {
      status: "unknown",
      label: "가정 시각 확인 필요",
      reason: "현재 이후의 HY-WEP 탈락 처리 완료 예상 시각을 입력해 주세요.",
    };
  const result = eligibility(posting, [], at);
  if (result.status === "available")
    return {
      ...result,
      label: "조건부 지원 가능",
      reason:
        "가정한 시각까지 이전 지원의 HY-WEP 탈락 처리가 완료되고, 이 공고가 조기 마감되지 않는 경우 지원할 수 있습니다.",
    };
  return result;
}

/** How many weekdays (KST) a posting stays "new": today and the two before it, so a Monday still shows Thu–Fri. */
export const NEW_BUSINESS_DAYS = 3;
const DAY_MS = 86_400_000;

/** The first KST date of the "new" window: the earliest of the last NEW_BUSINESS_DAYS weekdays up to `now`. */
export function newWindowStart(now = new Date()): string {
  let day = new Date(`${kstDate(now)}T00:00:00Z`);
  let weekdays = 0;
  for (;;) {
    const weekday = day.getUTCDay();
    if (weekday !== 0 && weekday !== 6) weekdays++;
    if (weekdays === NEW_BUSINESS_DAYS) return day.toISOString().slice(0, 10);
    day = new Date(day.getTime() - DAY_MS);
  }
}

/** 신규 badge and the "신규 공고" view: first seen by the collector within the last three KST business days. */
export function isNewPosting(posting: Posting, now = new Date()) {
  const firstSeen = new Date(posting.firstSeenAt);
  return Number.isFinite(firstSeen.getTime()) && kstDate(firstSeen) >= newWindowStart(now);
}
/**
 * The collector's first full sweep (2026-11-10 14:51–17:11 KST) picked up every posting already open, so its
 * first-seen time says nothing about when HY-WEP published them. Postings first seen after that sweep were found
 * within one collector interval of going up, so their first-seen time stands in for the registration time.
 */
export const TRACKING_START = "2026-11-11T00:00:00+09:00";

/** When HY-WEP published the posting, as far as we can tell; null for postings that predate tracking. */
export function postedAt(posting: Posting): string | null {
  const seen = Date.parse(posting.firstSeenAt);
  return Number.isFinite(seen) && seen >= Date.parse(TRACKING_START) ? posting.firstSeenAt : null;
}
export function kstDate(date: Date) {
  return new Date(date.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
}
export function formatDate(value: string | null, time = false) {
  if (!value) return "확인 필요";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "확인 필요";
  return new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul",
    month: "numeric",
    day: "numeric",
    ...(time ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" as const } : {}),
  }).format(date);
}
export function stipendLabel(posting: Posting) {
  return posting.stipend.raw || "미기재";
}
export function deadlineLabel(posting: Posting) {
  if (posting.deadline.precision !== "minute") return posting.deadline.raw || "마감 미기재";
  const { at, date } = posting.deadline;
  if (at && date) {
    const parsed = new Date(at);
    if (Number.isFinite(parsed.getTime()) && kstDate(parsed) !== date) {
      const time = new Intl.DateTimeFormat("ko-KR", {
        timeZone: "Asia/Seoul",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).format(parsed);
      if (time === "00:00") {
        const [, m, d] = date.split("-");
        return `${Number(m)}. ${Number(d)}. 24:00`;
      }
    }
  }
  return formatDate(at, true);
}
export function remainingDays(posting: Posting, now = new Date()) {
  if (!posting.deadline.date) return null;
  return Math.ceil(
    (Date.parse(posting.deadline.date + "T00:00:00+09:00") - Date.parse(kstDate(now) + "T00:00:00+09:00")) / 86400_000,
  );
}
/** A quote must carry at least this many visible characters to count as evidence. */
export const MIN_QUOTE_CHARS = 4;
type EvidenceField = Classification["evidence"][number]["field"];
const EVIDENCE_FIELDS: EvidenceField[] = ["practiceInfo", "qualifications", "tasks", "attachment"];
/**
 * Every quote must appear verbatim in the posting. Models sometimes quote the right sentence but name the wrong
 * field (job duties written under 자격사항, cited as tasks), so a quote found in another field is accepted and its
 * field corrected to where it actually is.
 */
export function assertEvidence(input: ClassificationInput, result: Classification): Classification {
  if (
    result.secondaryRoles.includes(result.primaryRole) ||
    new Set(result.secondaryRoles).size !== result.secondaryRoles.length
  )
    throw new Error("직군이 중복되었습니다.");
  const evidence = result.evidence.map(e => {
    const quote = collapseWhitespace(e.quote);
    const contains = (field: EvidenceField) => collapseWhitespace(input[field] ?? "").includes(quote);
    const field = contains(e.field) ? e.field : EVIDENCE_FIELDS.find(contains);
    if (quote.length < MIN_QUOTE_CHARS || !field) throw new Error("원문에서 분류 근거를 찾을 수 없습니다.");
    return field === e.field ? e : { ...e, field };
  });
  return { ...result, evidence };
}

/** A secondary role needs a longer quote than the primary role: a bare "SQL" or "데이터 분석" is not a task. */
export const MIN_SECONDARY_QUOTE_CHARS = 8;
/**
 * Sentences that are not work the student does: a skill or experience the posting asks for ("SQL 가능한 학생",
 * "분석해 본 경험", "Python 우대") or something the student only learns ("M&A 절차를 실습을 통해 습득합니다").
 * The field alone cannot tell: some postings describe the job itself under 자격사항
 * (삼성생명 "포트폴리오 영업 업무를 주로 합니다"), so quotes from any field are checked this way instead.
 */
const NOT_TASK_QUOTE =
  /가능한(분|자|학생|사람)|가능자|우대|선호|수강자|경험자|본경험|한경험|능숙|다룰수있|할수있는(분|자|학생)|습득|배우|배웁|익히|익힙/;
/**
 * Role-specific checks on a secondary quote (matched against the quote with whitespace removed). Haiku keeps adding
 * roles from sentences the prompt says do not count, so the prompt's role definitions are enforced here too.
 * - 데이터·AI: the quote must name model, pipeline, crawler, dashboard, Python/R/SQL or statistics work, and must not
 *   be about monitoring or looking up metrics, controlling equipment, fixing research code, or making content.
 * - 디자인: not when the images or video come from generative AI.
 * - 마케팅, 영업: the quote must name the work the prompt defines for them (ads, SNS, PR and campaigns; proposals,
 *   clients, deals and sales). Market research, speaker booking and handling complaints only sound like them
 *   (added 2026-12-17 after the first holdout review).
 * - 재무·회계, 연구개발: the quote must name that role's own work (money, accounts and IR; experiments, design and
 *   testing), not a sales report or market research that only sounds like it.
 */
const SECONDARY_QUOTE_RULES: Partial<Record<Role, { requires?: RegExp; excludes?: RegExp }>> = {
  "데이터·AI": {
    requires:
      /머신러닝|딥러닝|강화학습|인공지능|모델(을|의)?(학습|개발|훈련|구축)|파인튜닝|파이프라인|크롤|스크래핑|대시보드|통계|SQL|Python|파이썬|(^|[^a-z])R([^a-z&]|$)|챗봇|데이터(를)?(수집|가공|처리|구조화|연동)|machinelearning|deeplearning|pipeline|crawl|dashboard/i,
    excludes: /모니터링|조회|제어|코딩개선|코드개선|영상|이미지|콘텐츠/,
  },
  디자인: { excludes: /생성형|AI(를|로)|AI기반|AI활용/i },
  마케팅: {
    requires:
      /광고|SNS|소셜|인스타|유튜브|블로그|커뮤니티|홍보|보도자료|언론|PR|캠페인|퍼포먼스|바이럴|프로모션|브랜딩|뉴스레터|그로스|마케팅/i,
    // Research alone ("마케팅 리서치", "트렌드 분석") is not marketing work; research that feeds a named task is
    // ("트렌드 분석을 바탕으로 SNS 캠페인을 기획하고 집행").
    excludes:
      /^(?!.*(광고|SNS|소셜|인스타|유튜브|블로그|커뮤니티|홍보|보도자료|언론|PR|캠페인|퍼포먼스|바이럴|프로모션|브랜딩|뉴스레터|그로스)).*(리서치|시장조사|트렌드|인사이트)/i,
  },
  영업: {
    requires:
      /영업|세일즈|sales|고객사|거래처|딜러|대리점|바이어|수주|입찰|견적|제안|계약|매출|판매|B2B|파트너십|고객발굴|신규고객|리드/i,
  },
  "재무·회계": {
    requires:
      /재무|회계|결산|세금|세무|급여|정산|결제|예산|비용|자금|증빙|전표|손익|P&L|가치평가|valuation|공시|IR|투자자|settlement/i,
  },
  연구개발: { requires: /실험|연구|시뮬레이션|설계|시제품|측정|시험|소재|공정|논문|검수|기술기준/ },
};

/**
 * Keeps a secondary role only when one of its secondaryEvidence quotes is found verbatim in the posting, is not a
 * skill requirement or something learned (NOT_TASK_QUOTE), and passes that role's SECONDARY_QUOTE_RULES. Unsupported roles are dropped silently (the
 * list may end up empty, which is normal); the primary-role evidence is still checked strictly by assertEvidence.
 * Returns the stored shape with at most two roles.
 */
export function verifySecondaryRoles(input: ClassificationInput, output: ClassificationOutput): Classification {
  const supported = (role: Role) =>
    output.secondaryEvidence.some(claim => {
      if (claim.role !== role) return false;
      const quote = collapseWhitespace(claim.quote);
      if (quote.length < MIN_SECONDARY_QUOTE_CHARS) return false;
      const rule = SECONDARY_QUOTE_RULES[role];
      if (rule?.requires && !rule.requires.test(quote)) return false;
      if (rule?.excludes?.test(quote) || NOT_TASK_QUOTE.test(quote)) return false;
      return EVIDENCE_FIELDS.some(field => collapseWhitespace(input[field] ?? "").includes(quote));
    });
  const roles = [...new Set(output.secondaryRoles)]
    .filter(role => role !== output.primaryRole && supported(role))
    .slice(0, 2);
  const { primaryRole, summary, evidence, needsReview, majors } = output;
  return assertEvidence(input, { primaryRole, secondaryRoles: roles, summary, evidence, needsReview, majors });
}

/**
 * Quotes are compared ignoring all whitespace and invisible control/format characters. HY-WEP text has stray
 * ones (U+009F, "비교 /분석") that models drop or normalise when quoting. Visible characters must match in order.
 */
export function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, "").replace(/[\p{Cc}\p{Cf}]/gu, "");
}

export type Filters = {
  q?: string;
  role?: string;
  term?: string;
  location?: string;
  duration?: string;
  stipend?: string;
  sort?: string;
  saved?: string;
  /** Side-nav shortcuts: "open" (not closed), "soon" (open, closing within three days) or "new" (first seen in the last three KST business days). */
  when?: string;
  mine?: string;
  /**
   * "hide": with a major chosen, leave out postings that name only other majors. Shown by default: companies often
   * take students from other majors anyway, so a listed major is what the company asks for, not a hard rule.
   */
  others?: string;
  /** "hide": leave out postings whose recruitment has ended (the "마감된 공고" group), whatever the sort. */
  closed?: string;
  /** Pre-selected posting id when opening the planner from a posting detail. */
  posting?: string;
  /** The posting whose detail is open, so a detail can be linked to and closed with Back. */
  open?: string;
  page?: string;
};
const FILTER_KEYS: (keyof Filters)[] = [
  "q",
  "role",
  "term",
  "location",
  "duration",
  "stipend",
  "sort",
  "saved",
  "when",
  "mine",
  "others",
  "closed",
  "posting",
  "open",
  "page",
];
const POSTING_SORTS = new Set(["deadline", "stipend", "latest"]);
const WHEN_VALUES = new Set(["open", "soon", "new"]);
const SAVED_VALUES = new Set(["true", "planner"]);
const POSITIVE_INT = /^[1-9]\d*$/;
/** Posting ids are UUIDs (live) or short slugs (demo); anything else in ?open= or ?posting= is not one. */
const POSTING_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Collapses Next.js duplicate query values (string[]) into single strings, caps search length, and drops malformed
 * enum/numeric filter values before they can become invisible filters or arbitrary headings.
 */
export function normalizeFilters(raw: Record<string, string | string[] | undefined>): Filters {
  const filters: Filters = {};
  for (const key of FILTER_KEYS) {
    const value = raw[key];
    const first = Array.isArray(value) ? value[0] : value;
    if (typeof first !== "string" || !first) continue;
    if (key === "q") {
      const clipped = first.slice(0, MAX_SEARCH_QUERY_CHARS);
      if (clipped) filters.q = clipped;
      continue;
    }
    if (key === "role" && !isRole(first)) continue;
    if (key === "sort" && !POSTING_SORTS.has(first)) continue;
    if (key === "when" && !WHEN_VALUES.has(first)) continue;
    if (key === "saved" && !SAVED_VALUES.has(first)) continue;
    if (key === "mine" && first !== "true") continue;
    if (key === "others" && first !== "hide") continue;
    if (key === "closed" && first !== "hide") continue;
    if ((key === "duration" || key === "stipend" || key === "page") && !POSITIVE_INT.test(first)) continue;
    if ((key === "open" || key === "posting") && !POSTING_ID.test(first)) continue;
    filters[key] = first;
  }
  return filters;
}
/** The search box text as matched: trimmed and lower-cased, or "" for no search. */
export function searchQuery(q: unknown): string {
  return (typeof q === "string" ? q : "").toLocaleLowerCase().trim();
}
/**
 * Whether a posting's company, title, department, tasks, qualifications or attachment text contains the query.
 * On a list copy without bodies (bodyOmitted) only the first three are present; the server answers for the rest
 * (/api/postings/search), and filterPostings takes those ids as textMatchIds.
 */
export function matchesSearch(p: Posting, query: string): boolean {
  return [p.company, p.title, p.department, p.tasks, p.qualifications, p.attachment?.text ?? ""]
    .join(" ")
    .toLowerCase()
    .includes(query);
}
const MINE_FITS: MajorFit[] = ["required", "preferred", "adjacent", "related"];
export function filterPostings(
  postings: Posting[],
  filters: Filters,
  favoriteIds: string[] = [],
  major: Major | null = null,
  textMatchIds: ReadonlySet<string> | null = null,
) {
  const query = searchQuery(filters.q);
  const rows = postings.filter(p => {
    const role = p.classification;
    return (
      (!query || matchesSearch(p, query) || Boolean(textMatchIds?.has(p.id))) &&
      (!filters.role || role?.primaryRole === filters.role || role?.secondaryRoles.includes(filters.role as Role)) &&
      (!filters.term || p.term === filters.term) &&
      (!filters.location || regionOf(p.location) === filters.location) &&
      (!filters.duration || String(periodMonths(p.period)) === filters.duration) &&
      (!filters.stipend ||
        (p.stipend.unit === "month" && p.stipend.amount !== null && p.stipend.amount >= Number(filters.stipend))) &&
      (filters.saved !== "true" || favoriteIds.includes(p.id)) &&
      (!major || filters.others !== "hide" || majorFit(p, major) !== "other") &&
      (filters.mine !== "true" || !major || MINE_FITS.includes(majorFit(p, major)))
    );
  });
  return rows.sort((a, b) => {
    if (filters.sort === "deadline")
      return (
        deadlineSortKey(a) - deadlineSortKey(b) ||
        b.firstSeenAt.localeCompare(a.firstSeenAt) ||
        a.id.localeCompare(b.id)
      );
    if (filters.sort === "stipend")
      return monthly(b) - monthly(a) || b.firstSeenAt.localeCompare(a.firstSeenAt) || a.id.localeCompare(b.id);
    return b.firstSeenAt.localeCompare(a.firstSeenAt) || a.id.localeCompare(b.id);
  });
}
function monthly(p: Posting) {
  return p.stipend.unit === "month" && p.stipend.amount !== null ? p.stipend.amount : -1;
}
function deadlineSortKey(p: Posting) {
  return p.deadline.at
    ? Date.parse(p.deadline.at)
    : p.deadline.date
      ? Date.parse(p.deadline.date + "T23:59:59+09:00")
      : Infinity;
}
