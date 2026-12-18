import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { addComputingRelated, distributeGroupWord, expandMajorGroups } from "../src/lib/major-groups";
import type { PostingMajors } from "../src/lib/domain";

const input = (qualifications: string, practiceInfo = "유형: 직무체험형") => ({
  practiceInfo,
  qualifications,
  tasks: "",
});
const majors = (m: Partial<PostingMajors>): PostingMajors => ({
  requirement: "listed",
  required: [],
  preferred: [],
  related: [],
  ...m,
});

describe("expandMajorGroups", () => {
  it("lists every engineering major, 정보공학전공 included, for 공학계열", () => {
    const out = expandMajorGroups(
      input("*전공 : 공학계열", "선발대상: 공학계열"),
      majors({ required: ["컴퓨터소프트웨어학부"] }),
    );
    assert.equal(out.required.length, 22);
    assert.ok(out.required.includes("정보공학전공"));
    assert.ok(!out.required.includes("경영공학전공"));
  });

  it("puts 경영공학전공 under 상경계열", () => {
    const out = expandMajorGroups(input("-전공 :상경계열"), majors({ required: ["경영학부"] }));
    assert.deepEqual(new Set(out.required), new Set(["경영학부", "파이낸스경영학과", "경제금융대학", "경영공학전공"]));
  });

  it("reads college names split by stray spaces", () => {
    const out = expandMajorGroups(
      input("-전공 :교육학과, 교육공 학과, 사범대학, 경 영대학, 사회과학 대학, 인문과학대 학"),
      majors({ required: ["교육학과"] }),
    );
    for (const m of ["국어교육과", "파이낸스경영학과", "관광학부", "철학과"])
      assert.ok(out.required.includes(m as never), m);
  });

  it("adds preferred majors from a 우대 line and keeps them out of required", () => {
    const out = expandMajorGroups(
      input("-전공 : 상경계열\n*  회계/재무, 경영/경제, 컴퓨터공학, 산업공학 등 분야 전공자 우대"),
      majors({ required: ["경영학부", "파이낸스경영학과", "경제금융대학"], preferred: ["산업공학과"] }),
    );
    assert.ok(out.required.includes("경영공학전공"));
    assert.deepEqual(
      new Set(out.preferred),
      new Set(["산업공학과", "컴퓨터소프트웨어학부", "데이터사이언스학부", "정보시스템학과", "정보공학전공"]),
    );
  });

  it("adds a preferred group to a posting open to any major", () => {
    const out = expandMajorGroups(
      input("-전공 :무관, 광고계열학과 및 상경계열 학과 우대(2명)"),
      majors({ requirement: "any" }),
    );
    assert.equal(out.requirement, "any");
    assert.deepEqual(out.required, []);
    assert.ok(out.preferred.includes("미디어커뮤니케이션학과"));
    assert.ok(out.preferred.includes("경영공학전공"));
  });

  it("adds nothing from a non-preference line when the posting is open to any major", () => {
    const m = majors({ requirement: "any" });
    assert.deepEqual(
      expandMajorGroups(input("*전공 : 전공무관\n- 이공계/공학 및 수학 등 데이터 관련 학부 전공자"), m),
      m,
    );
  });

  it("keeps a posting's own list of majors as is", () => {
    const m = majors({ required: ["컴퓨터소프트웨어학부", "정보시스템학과", "데이터사이언스학부"] });
    const out = expandMajorGroups(input("-전공 : 컴퓨터소프트웨어학부, 정보시스템학과, 데이터사이언스학부 중 1명"), m);
    assert.deepEqual(out, m);
  });

  it("does not read 전산세무회계 (a certificate) as a computing major", () => {
    const m = majors({ required: ["경영학부", "파이낸스경영학과", "경제금융대학", "경영공학전공"] });
    assert.deepEqual(expandMajorGroups(input("-. 세무관련 전공자 또는 전산세무회계 자격증 준비/취득자"), m), m);
  });

  it("ignores skill lines that are not about majors", () => {
    const m = majors({ requirement: "any" });
    assert.deepEqual(expandMajorGroups(input("*요구 역량 : SW 개발에 관련 관심이 많은 자\n- 디자인 툴 활용"), m), m);
  });

  it("turns an unknown requirement into listed when a group sets who may apply", () => {
    const out = expandMajorGroups(
      input("*전공:시각디자인 학과, 산업디자인학과, 커뮤니케이션디자인학과"),
      majors({ requirement: "unknown" }),
    );
    assert.equal(out.requirement, "listed");
    assert.deepEqual(new Set(out.required), new Set(["실내건축디자인학과", "응용미술교육과", "의류학과"]));
  });
});

describe("expandMajorGroups when the model reads a 전공: line as any major", () => {
  const any = majors({ requirement: "any" });
  it("lists the group a 전공: or 선발대상: line names (v3 misses)", () => {
    const gc = expandMajorGroups(
      input("*전공 : 컴퓨터공학 · 소프트웨어 · AI 관련", "선발대상: 컴퓨터공학, 소프트웨어, AI 관련"),
      any,
    );
    assert.equal(gc.requirement, "listed");
    assert.deepEqual(
      new Set(gc.required),
      new Set(["컴퓨터소프트웨어학부", "데이터사이언스학부", "정보시스템학과", "정보공학전공"]),
    );
    const eng = expandMajorGroups(input("-전공 : 공학계열", "선발대상: 공학계열"), any);
    assert.equal(eng.requirement, "listed");
    assert.equal(eng.required.length, 22);
    const biz = expandMajorGroups(input("*전공 : 경영대학", "선발대상: 경영대학"), any);
    assert.deepEqual(new Set(biz.required), new Set(["경영학부", "파이낸스경영학과"]));
  });

  it("keeps any when a 전공: line says the posting is open, even with a 요구 역량 major line", () => {
    const out = expandMajorGroups(
      input(
        "*전공 : 전공무관\n*요구 역량 : 인공지능, 전기전자, 컴퓨터공학, 데이터사이언스학과, 의공학과 등 관련 이공계열 전공",
        "선발대상: 전공무관",
      ),
      any,
    );
    assert.equal(out.requirement, "any");
    assert.deepEqual(out.required, []);
  });

  it("keeps any for other no-restriction wording and for lines that are not 전공: lines", () => {
    for (const line of ["*전공 : 제한 없음", "-전공: 관계없음", "선발대상: 전학과"])
      assert.deepEqual(expandMajorGroups(input(`${line}\n- 공학계열 전공자`, ""), any), any, line);
    assert.deepEqual(expandMajorGroups(input("- 컴퓨터공학 관련 전공자", ""), any), any);
  });

  it("lets the 전공: line win over the 선발대상 summary", () => {
    const colleges = expandMajorGroups(input("*전공 : 공과대학, 인문과학대학, 경영대학", "선발대상: 전공무관"), any);
    assert.equal(colleges.requirement, "listed");
    assert.ok(colleges.required.includes("철학과") && colleges.required.includes("정보공학전공"));
    const open = expandMajorGroups(
      input(
        "*전공 : 전공 무관, 소프트웨어/컴퓨터, AI/인공지능/데이터 관련 학부",
        "선발대상: 소프트웨어/컴퓨터/AI/인공지능/데이터 등",
      ),
      any,
    );
    assert.deepEqual(open, any);
  });
});

describe("addComputingRelated", () => {
  it("puts the four computing majors first in related for software, data and infrastructure work", () => {
    const out = addComputingRelated(
      "개발",
      majors({ requirement: "any", related: ["산업공학과", "융합전자공학부", "수학과"] }),
    );
    assert.deepEqual(out.related, [
      "컴퓨터소프트웨어학부",
      "데이터사이언스학부",
      "정보시스템학과",
      "정보공학전공",
      "산업공학과",
    ]);
    assert.deepEqual(out.preferred, []);
  });

  it("skips majors the posting already requires or prefers", () => {
    const out = addComputingRelated(
      "데이터·AI",
      majors({ required: ["데이터사이언스학부"], preferred: ["컴퓨터소프트웨어학부"], related: ["수학과"] }),
    );
    assert.deepEqual(out.related, ["정보시스템학과", "정보공학전공", "수학과"]);
  });

  it("leaves other roles alone", () => {
    const m = majors({ requirement: "any", related: ["경영학부"] });
    assert.deepEqual(addComputingRelated("마케팅", m), m);
  });
});

describe("expandMajorGroups for 예체능", () => {
  it("lists the music and arts and sports majors", () => {
    const out = expandMajorGroups(
      input("*전공 : 교육학 / 상경계열 / 예체능, 디자인 계열"),
      majors({ required: ["교육학과"] }),
    );
    for (const m of ["스포츠매니지먼트전공", "무용학과", "피아노과", "경영공학전공", "의류학과"])
      assert.ok(out.required.includes(m as never), m);
  });
});

describe("expandMajorGroups for phrases found in stored postings", () => {
  const listed = (line: string) =>
    new Set(expandMajorGroups(input(line), majors({ required: ["경영학부"] })).required as string[]);
  it("reads 인문사회계열 as the humanities, social science and policy colleges", () => {
    const out = listed("*전공 : 인문사회계열, 자연과학계열 (부서별 상이)");
    for (const m of ["철학과", "사회학과", "행정학과", "물리학과"]) assert.ok(out.has(m), m);
  });
  it("reads every college name, keeping all majors of a long college list", () => {
    const out = listed(
      "*전공 : 공과대학, 인문과학대학, 사회과학대학, 자연과학대학, 정책과학대학, 경제금융대학, 경영대학,생활과학대학, 국제대학, 기술혁신대학",
    );
    for (const m of ["식품영양학과", "국제학부", "경영공학전공", "정보공학전공", "반도체공학과", "철학과"])
      assert.ok(out.has(m), m);
    assert.ok(out.size > 30);
  });
  it("reads the other group phrases", () => {
    assert.ok(listed("-전공 :상경계열 및법∙행정계열").has("정책학과"));
    assert.ok(listed("*전공 : 산업공학과, 전자전기계열, 기계공학부, 화학공학과 및 그 외 공과계열").has("원자력공학과"));
    assert.ok(listed("*전공:사범·교육학 계열, 상경 계열 (교직 이수자 우대)").has("수학교육과"));
    assert.ok(listed("선발대상: 이공계, 국제학, 교육계열").has("국어교육과"));
    assert.ok(listed("-전공 : 경영계열, 심리학과, 전기전자과, 기계과 등").has("경영공학전공"));
    assert.ok(listed("-전공 : 상경계열/사회계열/법행정계열/인문사회계열/어문계열").has("영어교육과"));
    assert.ok(listed("-전공 : 디자인계열, 미디어·영상계열, 상경계열").has("연극영화학과"));
    assert.ok(listed("선발대상: 마케팅 계열").has("미디어커뮤니케이션학과"));
    assert.ok(listed("선발대상: 전자공학 계열").has("반도체공학과"));
  });
});

describe("expandMajorGroups with 우대 inside or outside parentheses", () => {
  const run = (line: string, requirement: PostingMajors["requirement"] = "listed") =>
    expandMajorGroups(input(line), majors({ requirement }));
  it("keeps a listed group required when only a parenthesis says 우대", () => {
    const out = run(
      "-전공 :사회과학계열, 상경계열, 법행정계열(미디어커뮤니케이션학과, 경영학부, 행정학과, 정책학과 우대)",
    );
    assert.ok(out.required.includes("관광학부"));
    assert.ok(out.required.includes("경영공학전공"));
  });
  it("treats a group as preferred when 우대 follows it outside the parenthesis", () => {
    const out = run("*전공 : 상경계열(경영) 전공자 우대", "any");
    assert.deepEqual(out.required, []);
    assert.ok(out.preferred.includes("경영공학전공"));
  });
  it("adds a preferred group from inside a parenthesis", () => {
    const out = run("*전공 : 전공무관(상경계열 우대)", "any");
    assert.ok(out.preferred.includes("파이낸스경영학과"));
  });
  it("adds nothing required from a line that says 무관", () => {
    assert.deepEqual(run("*전공 : 전공무관, 공학계열 지원 가능").required, []);
  });
});

describe("shared 계열 and skill lines", () => {
  it("reads each word before a shared 계열", () => {
    assert.equal(distributeGroupWord("선발대상: 상경, 미디어, 어문 계열"), "선발대상:상경계열,미디어계열,어문계열");
    assert.equal(distributeGroupWord("교육학 / 교육공학 / 인문사회계열"), "교육학/교육공학/인문사회계열");
    assert.equal(
      distributeGroupWord("교육학 / 교육공학 / 데이터관련학과 / 인문사회계열 / 상경계열 / 예체능, 디자인 계열"),
      "교육학,교육공학,데이터관련학과,인문사회계열,상경계열,예체능계열,디자인계열",
    );
    const out = expandMajorGroups(input("*전공 : 경영·경제·통계·산업공학 등 상경·공학 계열"), majors({}));
    assert.ok(out.required.includes("경영공학전공") && out.required.includes("반도체공학과"));
    const pref = expandMajorGroups(input("*전공:인문사회, 상경, 사회, 어문 계열 우대"), majors({ requirement: "any" }));
    for (const m of ["철학과", "경영학부", "영어교육과"]) assert.ok(pref.preferred.includes(m as never), m);
  });
  it("ignores an office-software line that only says 계열", () => {
    const m = majors({});
    assert.deepEqual(expandMajorGroups(input("• MS Office 계열 소프트웨어 활용 가능자(Excel, PPT, Word)"), m), m);
  });
});

describe("majors written without their ending", () => {
  it("keeps a posting that names one major without 학과 as is", () => {
    const m = majors({ required: ["실내건축디자인학과"] });
    assert.deepEqual(expandMajorGroups(input("*전공 : 실내건축디자인"), m), m);
    const cs = majors({ required: ["컴퓨터소프트웨어학부", "데이터사이언스학부"] });
    assert.deepEqual(expandMajorGroups(input("- 전공 : 경영학, 경제금융, 컴퓨터소프트웨어, 데이터사이언스"), cs), cs);
  });
});

describe("공학계열 as a group of its own", () => {
  it("does not read one engineering major's 계열 as all of engineering", () => {
    const one = expandMajorGroups(input("*전공 : 금속공학, 신소재공학, 재료공학, 화학공학계열"), majors({}));
    assert.ok(!one.required.includes("건축학부"));
    const list = expandMajorGroups(
      input("*전공 : 교육학 / 교육공학 / 데이터관련학과 / 인문사회계열 / 상경계열 / 예체능, 디자인 계열"),
      majors({}),
    );
    assert.ok(!list.required.includes("건축학부"));
    assert.ok(
      list.required.includes("철학과") && list.required.includes("무용학과") && list.required.includes("의류학과"),
    );
  });
  it("still reads 공학계열 after a list", () => {
    const out = expandMajorGroups(
      input("선발대상: 산업공학, 전기전자, 기계공학, 화학공학 등 공학계열 (외)"),
      majors({}),
    );
    assert.ok(out.required.includes("건축학부"));
  });
});
