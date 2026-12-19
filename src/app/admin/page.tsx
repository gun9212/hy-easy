import type { SupabaseClient } from "@supabase/supabase-js";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AdminEditor } from "@/components/admin-editor";
import { AdminAlerts } from "@/components/admin/admin-alerts";
import { FeedbackList, type FeedbackItem } from "@/components/admin/feedback-list";
import { UsageCharts, type UsageDay } from "@/components/admin/usage-charts";
import {
  AuditTable,
  ChangesTable,
  QueueTable,
  RunStatus,
  RunsTable,
  type Audit,
  type PostingName,
  type QueueItem,
  type Run,
  type Version,
} from "@/components/admin/admin-tables";
import { AuthUnavailable, requireAdmin, HttpError } from "@/lib/auth";
import { normalizeMonthlyAiCost } from "@/lib/classification-ledger";
import { formatDate, type Posting } from "@/lib/domain";
import { splitByClosed } from "@/lib/posting-format";
import { ADMIN_FEEDBACK_PAGE_SIZE, parseFeedbackQuery } from "@/lib/feedback";

export const dynamic = "force-dynamic";
const ADMIN_LIST_LIMIT = 30;
// Review rows are read up to this many so open and closed postings can be told apart before each list is cut.
const REVIEW_FETCH_LIMIT = 300;
const RECENT_LIMIT = 20;
const USAGE_DAYS = 30;
const AI_COST_MONTHS = 6;
type UserStats = { total: number; active7d: number; new7d: number };

export default async function Admin({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { db } = await requireAdmin().catch((e: unknown) => {
    if (e instanceof HttpError && !(e instanceof AuthUnavailable)) redirect(e.status === 403 ? "/postings" : "/login");
    throw e;
  });
  const { filter: feedbackFilter, page: feedbackPage } = parseFeedbackQuery(await searchParams);
  const feedbackFrom = (feedbackPage - 1) * ADMIN_FEEDBACK_PAGE_SIZE;
  const feedbackTo = feedbackFrom + ADMIN_FEEDBACK_PAGE_SIZE - 1;
  let feedbackQuery = db
    .from("feedback")
    // No count here: with an exact count PostgREST answers 416 (PGRST103) for a page past the end, e.g. unread page 2
    // after everything was marked read. Totals come from the two head counts below.
    .select("id,message,page,created_at,read_at")
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(feedbackFrom, feedbackTo);
  if (feedbackFilter === "unread") feedbackQuery = feedbackQuery.is("read_at", null);

  // Reads only what the page shows: the postings that need review and a count, not the whole posting list.
  const [review, total, runs, queue, versions, audit, feedback, allFeedback, unreadFeedback, userStats, usage, aiCost] =
    await Promise.all([
      db
        .from("posting_view")
        .select("document", { count: "exact" })
        // Unclassified, ambiguous or source-changed postings.
        .or(
          "document->>classification.is.null,document->classification->>needsReview.eq.true,document->>classificationStale.eq.true",
        )
        .order("first_seen_at", { ascending: false })
        .limit(REVIEW_FETCH_LIMIT),
      db.from("postings").select("id", { count: "exact", head: true }),
      db.from("collector_runs").select("*").order("started_at", { ascending: false }).limit(RECENT_LIMIT),
      // Most failed first, so postings that stopped retrying stay within the rows shown.
      db
        .from("classification_queue")
        .select(
          "posting_id,attempts,last_error,posting:postings(recruitment:document->>recruitment,deadline:document->deadline)",
          { count: "exact" },
        )
        .order("attempts", { ascending: false })
        .order("updated_at", { ascending: false }),
      db
        .from("posting_versions")
        .select("posting_id,captured_at")
        .order("captured_at", { ascending: false })
        .limit(RECENT_LIMIT),
      db
        .from("classification_audit")
        .select("posting_id,edited_at,editor_id,result")
        .order("edited_at", { ascending: false })
        .limit(RECENT_LIMIT),
      feedbackQuery,
      db.from("feedback").select("id", { count: "exact", head: true }),
      db.from("feedback").select("id", { count: "exact", head: true }).is("read_at", null),
      // Counts only (supabase/migrations/202611230002_admin_user_stats.sql): verified school accounts.
      db.rpc("admin_user_stats"),
      // Per KST day for the last 30 days (supabase/migrations/202611230003_usage_daily.sql).
      db.rpc("admin_usage_daily", { p_days: USAGE_DAYS }),
      // Append-only monthly AI call & cost ledger (supabase/migrations/202611240001_classification_calls.sql).
      db.rpc("admin_ai_cost_monthly", { p_months: AI_COST_MONTHS }),
    ]);
  // A page past the end of the list shows the empty state instead of failing the whole admin page.
  for (const r of [
    review,
    total,
    runs,
    queue,
    versions,
    audit,
    feedback,
    allFeedback,
    unreadFeedback,
    userStats,
    usage,
    aiCost,
  ])
    if (r.error && !(r === feedback && r.error.code === "PGRST103")) throw r.error;
  const users = (userStats.data ?? { total: 0, active7d: 0, new7d: 0 }) as UserStats;
  const monthlyAiCosts = normalizeMonthlyAiCost(aiCost.data);
  const currentMonthAi = monthlyAiCosts[0];
  const feedbackRows = (feedback.data ?? []) as FeedbackItem[];
  const allFeedbackCount = allFeedback.count ?? 0;
  const unreadCount = unreadFeedback.count ?? 0;
  const filteredFeedbackCount = feedbackFilter === "unread" ? unreadCount : allFeedbackCount;
  const now = new Date();
  const reviewPostings = (review.data ?? []).map(row => row.document as Posting);
  const reviewCount = review.count ?? reviewPostings.length;
  const { open: openReview, closed: closedReview } = splitByClosed(reviewPostings, now);
  const reviewTruncated = reviewCount > reviewPostings.length;
  // Past the fetch limit both counts cover only the rows read, so they are lower bounds.
  const orMore = reviewTruncated ? " 이상" : "";
  const runRows = (runs.data ?? []) as Run[];
  // posting_id references postings, so the API returns one object; the untyped client infers an array.
  const queueRows = (queue.data ?? []) as unknown as QueueItem[];
  const queueCount = queue.count ?? queueRows.length;
  const versionRows = (versions.data ?? []) as Version[];
  const auditRows = (audit.data ?? []) as Audit[];
  const lastRun = runRows[0];
  const names = await postingNames(db, [
    ...queueRows.slice(0, ADMIN_LIST_LIMIT).map(q => q.posting_id),
    ...versionRows.map(v => v.posting_id),
    ...auditRows.map(a => a.posting_id),
  ]);

  return (
    <div className="admin-page">
      <header className="login-header">
        <Link href="/postings" className="brand">
          <span className="brand-name">HY-Easy</span>
        </Link>
        <Link className="back-link" href="/postings">
          공고 목록으로 돌아가기
        </Link>
      </header>
      <main className="admin-body">
        <h1>운영 관리</h1>
        <p className="admin-lead">수집이 멈추면 원문을 확인하고, 세션이 만료되면 운영자 세션을 갱신해 주세요.</p>
        <AdminAlerts runs={runRows} queue={queueRows} now={now} />

        <dl className="admin-stats">
          <div>
            <dt>공고</dt>
            <dd>{total.count ?? 0}건</dd>
          </div>
          <div>
            <dt>최근 수집</dt>
            <dd>
              {lastRun ? (
                <>
                  {formatDate(lastRun.started_at, true)} <RunStatus status={lastRun.status} />
                </>
              ) : (
                "기록 없음"
              )}
            </dd>
          </div>
          <div>
            <dt>분류 대기</dt>
            <dd>{queueCount}건</dd>
          </div>
          <div>
            <dt>직군 검토 필요</dt>
            <dd>
              {openReview.length}건{orMore}
              {closedReview.length > 0 && (
                <small>
                  {" "}
                  마감 {closedReview.length}건{orMore} 별도
                </small>
              )}
            </dd>
          </div>
          <div>
            <dt>새 피드백</dt>
            <dd>{unreadCount}건</dd>
          </div>
        </dl>
        <dl className="admin-stats admin-users">
          <div>
            <dt>가입 학생</dt>
            <dd>{users.total}명</dd>
          </div>
          <div>
            <dt>최근 7일 접속</dt>
            <dd>{users.active7d}명</dd>
          </div>
          <div>
            <dt>최근 7일 신규</dt>
            <dd>{users.new7d}명</dd>
          </div>
          <div>
            <dt>이번 달 AI 비용</dt>
            <dd>
              ${(currentMonthAi?.costUsd ?? 0).toFixed(4)} ({currentMonthAi?.calls ?? 0}회)
            </dd>
          </div>
        </dl>

        <section className="admin-section">
          <h2>
            월간 AI 호출·비용 <span>최근 {AI_COST_MONTHS}개월</span>
          </h2>
          <p className="admin-note">
            수집기와 분류 대기열 스크립트의 호출을 재분류·실패(잘리거나 거절된 답의 토큰 포함)까지 모두 누적 기록합니다.
            정답표 평가(evaluate)와 미리보기 스크립트 비용은 기록하지 않으니 Anthropic 콘솔 청구서와 함께 확인하세요.
          </p>
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>월 (KST)</th>
                  <th>호출</th>
                  <th>실패</th>
                  <th>입력 토큰</th>
                  <th>출력 토큰</th>
                  <th>추정 비용 (USD)</th>
                </tr>
              </thead>
              <tbody>
                {monthlyAiCosts.map(row => (
                  <tr key={row.month}>
                    <td>{row.month}</td>
                    <td>{row.calls.toLocaleString("ko-KR")}회</td>
                    <td>{row.failedCalls.toLocaleString("ko-KR")}회</td>
                    <td>{row.inputTokens.toLocaleString("ko-KR")}</td>
                    <td>{row.outputTokens.toLocaleString("ko-KR")}</td>
                    <td>${row.costUsd.toFixed(4)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="admin-section">
          <h2>
            이용 추이 <span>최근 {USAGE_DAYS}일</span>
          </h2>
          <p className="admin-note">
            접속 학생은 2026-11-23부터 공고 화면을 연 날을 학생당 하루 한 번 셉니다. 신규 가입은 가입일 기준입니다.
          </p>
          <UsageCharts days={(usage.data ?? []) as UsageDay[]} />
        </section>

        <section id="feedback" className="admin-section">
          <h2>
            피드백 <span>새 피드백 {unreadCount}건</span>
          </h2>
          <p className="admin-note">
            학생이 앱에서 보낸 익명 피드백입니다. 보낸 사람은 저장하지 않습니다. 페이지당 {ADMIN_FEEDBACK_PAGE_SIZE}
            건씩 보여줍니다.
          </p>
          <FeedbackList
            items={feedbackRows}
            unread={unreadCount}
            total={filteredFeedbackCount}
            allTotal={allFeedbackCount}
            page={feedbackPage}
            pageSize={ADMIN_FEEDBACK_PAGE_SIZE}
            filter={feedbackFilter}
          />
        </section>

        <section className="admin-section">
          <h2>
            직군 검토{" "}
            <span>
              {openReview.length}건{orMore}
            </span>
          </h2>
          <p className="admin-note">
            분류가 없거나, AI가 확신하지 못했거나, 원문이 바뀐 공고 중 아직 마감되지 않은 공고입니다.
            {openReview.length > ADMIN_LIST_LIMIT && ` 앞의 ${ADMIN_LIST_LIMIT}건만 보여줍니다.`}
            {reviewTruncated && ` 검토 대상이 ${reviewCount}건이라 최근 ${REVIEW_FETCH_LIMIT}건만 나눴습니다.`}
          </p>
          {openReview.length ? (
            <div className="admin-review-list">
              {openReview.slice(0, ADMIN_LIST_LIMIT).map(p => (
                <AdminEditor key={p.id} posting={p} />
              ))}
            </div>
          ) : (
            <p className="admin-empty">검토할 공고가 없습니다.</p>
          )}
          {closedReview.length > 0 && (
            <details className="admin-closed-review">
              <summary>
                마감된 공고{" "}
                <span>
                  {closedReview.length}건{orMore}
                </span>
              </summary>
              <p className="admin-note">
                학생 화면에는 마감으로 표시되는 공고입니다. 다음 프롬프트 개선 때 틀린 사례로 모아 볼 수 있습니다.
                {closedReview.length > ADMIN_LIST_LIMIT && ` 앞의 ${ADMIN_LIST_LIMIT}건만 보여줍니다.`}
              </p>
              <div className="admin-review-list">
                {closedReview.slice(0, ADMIN_LIST_LIMIT).map(p => (
                  <AdminEditor key={p.id} posting={p} />
                ))}
              </div>
            </details>
          )}
        </section>

        <section className="admin-section">
          <h2>최근 수집 실행</h2>
          <RunsTable runs={runRows} />
        </section>

        <section className="admin-section">
          <h2>
            분류 대기 <span>{queueCount}건</span>
          </h2>
          <QueueTable queue={queueRows.slice(0, ADMIN_LIST_LIMIT)} postings={names} />
        </section>

        <div className="admin-columns">
          <section className="admin-section">
            <h2>최근 원문 변경</h2>
            <ChangesTable versions={versionRows} postings={names} />
          </section>
          <section className="admin-section">
            <h2>관리자 수정 이력</h2>
            <AuditTable audit={auditRows} postings={names} />
          </section>
        </div>
      </main>
    </div>
  );
}

/** Company and title of the postings the tables name, read in one query. */
async function postingNames(db: SupabaseClient, ids: string[]): Promise<PostingName[]> {
  const unique = [...new Set(ids)];
  if (!unique.length) return [];
  const { data, error } = await db
    .from("postings")
    .select("id,company:document->>company,title:document->>title")
    .in("id", unique);
  if (error) throw error;
  return (data ?? []) as PostingName[];
}
