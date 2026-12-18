import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { filterPostings, ROLES, type Posting } from "../src/lib/domain";
import { ALL_TERMS, betweenRounds, currentTerms, sanitizeFiltersForPostings } from "../src/lib/filter-options";
import { matchesWhen } from "../src/lib/posting-format";
import { DEFAULT_POSTING_SORT, filtersFromSearchParams, listTitle, queryPostings } from "../src/lib/posting-query";
import { samplePostings } from "../src/lib/sample";

const now = new Date("2026-11-10T13:00:00+09:00");

describe("queryPostings parity between /api/postings and PostingsView", () => {
  it("defaults to deadline sort and matches the screen's exact IDs and order for major and when filters", () => {
    const base = samplePostings[0];
    const items: Posting[] = [
      {
        ...base,
        id: "p-later-open",
        recruitment: "open",
        deadline: { raw: "2026.11.20", at: "2026-11-20T18:00:00+09:00", date: "2026-11-20", precision: "minute" },
        firstSeenAt: "2026-11-10T12:00:00+09:00",
        classification: {
          ...base.classification!,
          majors: { requirement: "any", required: [], preferred: [], related: [] },
        },
      },
      {
        ...base,
        id: "p-soon-open",
        recruitment: "open",
        deadline: { raw: "2026.11.12", at: "2026-11-12T18:00:00+09:00", date: "2026-11-12", precision: "minute" },
        firstSeenAt: "2026-11-10T09:00:00+09:00",
        classification: {
          ...base.classification!,
          majors: { requirement: "listed", required: ["컴퓨터소프트웨어학부"], preferred: [], related: [] },
        },
      },
      {
        ...base,
        id: "p-other-major",
        recruitment: "open",
        deadline: { raw: "2026.11.11", at: "2026-11-11T18:00:00+09:00", date: "2026-11-11", precision: "minute" },
        firstSeenAt: "2026-11-10T11:00:00+09:00",
        classification: {
          ...base.classification!,
          majors: { requirement: "listed", required: ["경영학부"], preferred: [], related: [] },
        },
      },
      {
        ...base,
        id: "p-closed",
        recruitment: "closed",
        deadline: { raw: "2026.11.09", at: "2026-11-09T18:00:00+09:00", date: "2026-11-09", precision: "minute" },
        firstSeenAt: "2026-11-09T09:00:00+09:00",
        classification: {
          ...base.classification!,
          majors: { requirement: "any", required: [], preferred: [], related: [] },
        },
      },
    ];

    const params = new URLSearchParams("when=open&when=ignored&others=hide");
    const filters = filtersFromSearchParams(params);
    assert.deepEqual(filters, { when: "open", others: "hide" });

    const apiResult = queryPostings(items, filters, { major: "컴퓨터소프트웨어학부", now });
    const screenResult = filterPostings(
      items,
      { ...filters, sort: DEFAULT_POSTING_SORT },
      [],
      "컴퓨터소프트웨어학부",
    ).filter(p => matchesWhen(p, filters.when, now));

    assert.deepEqual(
      apiResult.map(p => p.id),
      screenResult.map(p => p.id),
    );
    // p-other-major is hidden by others=hide, p-closed is excluded by when=open, and p-soon-open sorts before p-later-open.
    assert.deepEqual(
      apiResult.map(p => p.id),
      ["p-soon-open", "p-later-open"],
    );

    // when=soon narrows to closing soon only.
    assert.deepEqual(
      queryPostings(items, { when: "soon", others: "hide" }, { major: "컴퓨터소프트웨어학부", now }).map(p => p.id),
      ["p-soon-open"],
    );

    // Explicit sort=latest overrides the default deadline sort; without others=hide the other-major posting stays.
    assert.deepEqual(
      queryPostings(items, { when: "open", sort: "latest" }, { major: "컴퓨터소프트웨어학부", now }).map(p => p.id),
      ["p-later-open", "p-other-major", "p-soon-open"],
    );
  });

  it("ignores URL filter values missing from selector options and accepts only ROLES for listTitle", () => {
    const allIds = queryPostings(samplePostings, {}, { now }).map(p => p.id);
    const bogusParams = new URLSearchParams(
      "stipend=abc&duration=999&role=아무문자열이나제목이됩니다&term=없는학기&location=화성기지",
    );
    const parsed = filtersFromSearchParams(bogusParams);
    assert.deepEqual(sanitizeFiltersForPostings(parsed, samplePostings), {});
    assert.deepEqual(
      queryPostings(samplePostings, parsed, { now }).map(p => p.id),
      allIds,
    );
    // An open detail for a posting that is not in the list (deleted, or a mistyped link) is dropped.
    const firstId = samplePostings[0].id;
    assert.deepEqual(sanitizeFiltersForPostings({ open: firstId }, samplePostings), { open: firstId });
    assert.deepEqual(sanitizeFiltersForPostings({ open: "missing-id" }, samplePostings), {});
    // Empty postings (before live sync finishes) keep candidate option filters until options arrive.
    assert.deepEqual(sanitizeFiltersForPostings({ duration: "2", role: "없는직무" }, []), { duration: "2" });

    assert.equal(listTitle({ role: "아무문자열이나제목이됩니다" }), "전체 공고");
    assert.equal(listTitle({ when: "__proto__" }), "전체 공고");
    for (const role of ROLES) {
      assert.equal(listTitle({ role }), role);
    }
    assert.equal(listTitle({ saved: "true", role: "개발" }), "관심 공고");
    assert.equal(listTitle({ when: "soon", role: "개발" }), "마감 임박");
    assert.equal(listTitle({ when: "new" }), "신규 공고");
  });
});

describe("hiding closed postings (?closed=hide)", () => {
  const base = samplePostings[0];
  const posting = (id: string, recruitment: Posting["recruitment"], date: string, firstSeenAt: string): Posting => ({
    ...base,
    id,
    recruitment,
    deadline: { raw: date, at: `${date}T18:00:00+09:00`, date, precision: "minute" },
    firstSeenAt,
  });
  const items: Posting[] = [
    posting("open", "open", "2026-11-20", "2026-11-01T09:00:00+09:00"),
    posting("unknown", "unknown", "2026-11-21", "2026-11-02T09:00:00+09:00"),
    posting("closed-by-source", "closed", "2026-11-25", "2026-11-03T09:00:00+09:00"),
    posting("past-deadline", "open", "2026-11-09", "2026-11-04T09:00:00+09:00"),
  ];

  it("leaves closed postings out in every sort but keeps unconfirmed ones", () => {
    for (const sort of ["deadline", "stipend", "latest"]) {
      const ids = queryPostings(items, { closed: "hide", sort }, { now }).map(p => p.id);
      assert.deepEqual(ids.sort(), ["open", "unknown"], sort);
    }
    assert.equal(queryPostings(items, {}, { now }).length, 4);
  });

  it("applies to saved postings too", () => {
    const favoriteIds = ["open", "past-deadline"];
    const ids = queryPostings(items, { saved: "true", closed: "hide" }, { favoriteIds, now }).map(p => p.id);
    assert.deepEqual(ids, ["open"]);
  });

  it("reads only closed=hide from the URL", () => {
    assert.deepEqual(filtersFromSearchParams(new URLSearchParams("closed=hide")), { closed: "hide" });
    assert.deepEqual(filtersFromSearchParams(new URLSearchParams("closed=true")), {});
  });
});

describe("terms: past recruitment rounds stay out of the default list", () => {
  const base = samplePostings[0];
  const posting = (id: string, term: string, date: string, recruitment: Posting["recruitment"] = "open"): Posting => ({
    ...base,
    id,
    term,
    recruitment,
    deadline: { raw: date, at: `${date}T18:00:00+09:00`, date, precision: "minute" },
    firstSeenAt: `${date}T09:00:00+09:00`,
  });
  const winter = [posting("w-1", "2026-겨울", "2026-11-01"), posting("w-2", "2026-겨울", "2026-11-05", "closed")];
  const spring = [posting("s-1", "2027-1학기", "2026-11-20"), posting("s-2", "2027-1학기", "2026-11-08")];
  const items = [...winter, ...spring];
  const ids = (filters: Parameters<typeof queryPostings>[1], favoriteIds: string[] = []) =>
    queryPostings(items, filters, { now, favoriteIds })
      .map(p => p.id)
      .sort();

  it("shows only terms that still have an open posting", () => {
    assert.deepEqual([...currentTerms(items, now)], ["2027-1학기"]);
    assert.deepEqual(ids({}), ["s-1", "s-2"]);
    assert.deepEqual(ids({ sort: "latest", role: base.classification!.primaryRole }), ["s-1", "s-2"]);
  });

  it("shows every term or a past one on request", () => {
    assert.deepEqual(ids({ term: ALL_TERMS }), ["s-1", "s-2", "w-1", "w-2"]);
    assert.deepEqual(ids({ term: "2026-겨울" }), ["w-1", "w-2"]);
    assert.equal(sanitizeFiltersForPostings({ term: ALL_TERMS }, items).term, ALL_TERMS);
    assert.deepEqual(filtersFromSearchParams(new URLSearchParams("term=all")), { term: ALL_TERMS });
  });

  it("keeps saved postings from any term", () => {
    assert.deepEqual(ids({ saved: "true" }, ["w-1", "s-1"]), ["s-1", "w-1"]);
  });

  it("between rounds, when every term is closed, shows the latest one", () => {
    const later = new Date("2026-12-01T12:00:00+09:00");
    assert.deepEqual([...currentTerms(items, later)], ["2027-1학기"]);
    assert.deepEqual(
      queryPostings(items, {}, { now: later })
        .map(p => p.id)
        .sort(),
      ["s-1", "s-2"],
    );
  });

  it("says when no round is recruiting, and which one ended last", () => {
    assert.equal(betweenRounds(items, now), null);
    assert.equal(betweenRounds([], now), null);
    assert.deepEqual(betweenRounds(items, new Date("2026-12-01T12:00:00+09:00")), { lastTerm: "2027-1학기" });
    assert.deepEqual(betweenRounds(winter, now), { lastTerm: "2026-겨울" });
  });

  it("changes nothing while there is one term, or several still recruiting", () => {
    assert.equal(queryPostings(winter, {}, { now }).length, 2);
    assert.equal(queryPostings(samplePostings, {}, { now }).length, samplePostings.length);
  });
});
