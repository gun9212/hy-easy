import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { pickAdminEvidence } from "../src/lib/admin-evidence";
import { errorResponse, HttpError } from "../src/lib/auth";
import { checkSignIn, type SchoolUser } from "../src/lib/auth-policy";
import { assertEvidence, type Classification, type Posting } from "../src/lib/domain";
import { classificationInput } from "../src/lib/normalize";
import { samplePostings } from "../src/lib/sample";
import {
  clearLoadedPostingBodies,
  loadPostingBody,
  resolvePostingBody,
} from "../src/components/workspace/use-posting-bodies";

describe("checkSignIn (CODE-01)", () => {
  const student: SchoolUser = {
    email: "student@hanyang.ac.kr",
    email_confirmed_at: "2026-11-30T00:00:00Z",
    identities: [{ provider: "google", identity_data: { email: "student@hanyang.ac.kr", email_verified: true } }],
  };
  const lookup = (user: SchoolUser | null, error: unknown = null) => {
    const auth = {
      calls: 0,
      getUser: async () => {
        auth.calls += 1;
        return { data: { user }, error };
      },
    };
    return auth;
  };

  it("토큰 응답으로 학교 계정이 확인되면 인증 서버를 다시 부르지 않음", async () => {
    const auth = lookup(null, new Error("down"));
    assert.equal(await checkSignIn(auth, student), "school");
    assert.equal(auth.calls, 0);
  });
  it("방금 연결된 Google identity가 토큰 응답에 없으면 한 번 더 조회해 통과", async () => {
    const auth = lookup(student);
    assert.equal(await checkSignIn(auth, { ...student, identities: [] }), "school");
    assert.equal(auth.calls, 1);
  });
  it("재조회 장애를 학교 계정 거부로 바꾸지 않음", async () => {
    assert.equal(await checkSignIn(lookup(null, new Error("503")), { ...student, identities: [] }), "unavailable");
  });
  it("학교 계정이 아니면 거부", async () => {
    const outsider = { ...student, email: "someone@gmail.com" };
    assert.equal(await checkSignIn(lookup(outsider), outsider), "denied");
  });
});

describe("pickAdminEvidence (CODE-03)", () => {
  const base: Posting = { ...samplePostings[0], tasks: "-", practiceInfo: "첨부", qualifications: " \n " };
  const attachment = (text: string) => ({ ...samplePostings[0].attachment, text }) as Posting["attachment"];
  const accepts = (p: Posting) => {
    const evidence = pickAdminEvidence(p);
    assert.ok(evidence);
    const result: Classification = {
      primaryRole: "기타",
      secondaryRoles: [],
      summary: "설명",
      evidence: [evidence],
      needsReview: false,
    };
    // The same check POST /api/admin/classification/[id] runs.
    assert.doesNotThrow(() => assertEvidence(classificationInput(p), result));
    return evidence;
  };

  it("본문이 4자 미만이면 첨부 본문을 인용하고 서버 검증을 통과", () => {
    assert.equal(accepts({ ...base, attachment: attachment("  첨부 운영계획서의 직무 개요  ") }).field, "attachment");
  });
  it("첫 본문이 너무 짧으면 다음 본문을 인용", () => {
    assert.equal(accepts({ ...base, qualifications: "엑셀 활용 가능자" }).field, "qualifications");
  });
  it("앞부분이나 300자 경계에 연락처가 있어도 서버 검증을 통과", () => {
    accepts({ ...base, tasks: "문의 hr@example.com 010-1234-5678 데이터 정리 업무" });
    accepts({ ...base, tasks: `${"가".repeat(293)} hr@example.com 데이터 정리 업무` });
  });
  it("인용할 원문이 없으면 null", () => {
    assert.equal(pickAdminEvidence({ ...base, attachment: undefined }), null);
  });
});

describe("posting body memory (CODE-04)", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
    clearLoadedPostingBodies();
  });
  const full: Posting = { ...samplePostings[0], applicants: 1, lastCheckedAt: "2026-11-30T00:00:00Z" };
  const listed: Posting = { ...full, tasks: "", bodyOmitted: true };

  it("캐시된 원문에 목록의 최신 지원자 수와 확인 시각을 덧씌움", async () => {
    globalThis.fetch = async () => Response.json(full);
    await loadPostingBody(listed);
    const newer = { ...listed, applicants: 9, lastCheckedAt: "2026-11-30T01:00:00Z" };
    for (const body of [resolvePostingBody(newer), await loadPostingBody(newer)]) {
      assert.equal(body.applicants, 9);
      assert.equal(body.lastCheckedAt, "2026-11-30T01:00:00Z");
      assert.equal(body.tasks, full.tasks);
      assert.equal(body.bodyOmitted, undefined);
    }
  });
  it("비운 뒤에는 원문이 남지 않고, 진행 중이던 응답도 다시 채우지 않음", async () => {
    globalThis.fetch = async () => Response.json(full);
    await loadPostingBody(listed);
    clearLoadedPostingBodies();
    assert.equal(resolvePostingBody(listed), listed);

    let answer: (response: Response) => void = () => {};
    globalThis.fetch = () => new Promise<Response>(resolve => (answer = resolve));
    const pending = loadPostingBody(listed);
    clearLoadedPostingBodies();
    answer(Response.json(full));
    await assert.rejects(pending);
    assert.equal(resolvePostingBody(listed), listed);
  });
  it("원문 조회가 403이면 이미 받은 원문도 비움", async () => {
    globalThis.fetch = async () => Response.json(full);
    await loadPostingBody(listed);
    globalThis.fetch = async () => Response.json({ error: "거부" }, { status: 403 });
    await assert.rejects(loadPostingBody({ ...listed, id: "other" }), /거부/);
    assert.equal(resolvePostingBody(listed), listed);
  });
});

it("오류 응답은 항상 private, no-store (CODE-11)", () => {
  for (const response of [errorResponse(new HttpError(404, "없음")), errorResponse(new Error("db"))])
    assert.equal(response.headers.get("cache-control"), "private, no-store");
});
