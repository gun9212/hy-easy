"use client";

import { memo, useCallback, useMemo } from "react";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { isNewPosting, type Application, type Filters, type Posting } from "@/lib/domain";
import { betweenRounds, sanitizeFiltersForPostings } from "@/lib/filter-options";
import { nextDeadline } from "@/lib/posting-format";
import { DEFAULT_POSTING_SORT, listTitle, queryPostings } from "@/lib/posting-query";
import type { Major } from "@/lib/majors";
import { DeadlineGroups } from "./deadline-groups";
import { ListFilters } from "./list-filters";
import { PostingResults } from "./posting-results";
import type { RowProps } from "./posting-row-parts";
import { SummaryCards, type Stats } from "./summary-cards";

export { listTitle };

type Props = {
  postings: Posting[];
  /** Server matches on source texts for the search box (null: none, or not needed). */
  textMatchIds: ReadonlySet<string> | null;
  filters: Filters;
  major: Major | null;
  onMajor: (major: Major | null) => void;
  updateFilters: (patch: Filters) => void;
  resetFilters: () => void;
  favoriteIds: string[];
  applications: Application[];
  compared: string[];
  now: Date;
  stats: Stats;
  onCompare: (id: string) => void;
  onOpenCompare: () => void;
  onOpen: (p: Posting) => void;
  onFavorite: (id: string) => void;
  onPlanner: () => void;
};

export const PostingsView = memo(function PostingsView(props: Props): React.ReactElement {
  const { postings, favoriteIds, now, textMatchIds, updateFilters, major, filters: rawFilters } = props;
  // Ignore URL filter values absent from the loaded options, and default to deadline order as in the demo.
  const filters = useMemo<Filters>(() => {
    const sanitized = sanitizeFiltersForPostings(rawFilters, postings);
    return { ...sanitized, sort: sanitized.sort || DEFAULT_POSTING_SORT };
  }, [rawFilters, postings]);
  const resetKey = JSON.stringify(filters);
  const newCount = useMemo(() => postings.filter(p => isNewPosting(p, now)).length, [postings, now]);
  const next = useMemo(() => nextDeadline(postings, now), [postings, now]);
  const pause = useMemo(() => betweenRounds(postings, now), [postings, now]);
  const currentWhen = filters.when;
  const handleSelectSummary = useCallback(
    (when: "open" | "soon" | "new") =>
      updateFilters({ when: currentWhen === when ? "" : when, saved: "", role: "", q: "" }),
    [currentWhen, updateFilters],
  );
  const filtered = useMemo(
    () => queryPostings(postings, filters, { favoriteIds, major, now, textMatchIds }),
    [postings, filters, favoriteIds, major, now, textMatchIds],
  );
  // With a major chosen, postings only other majors can apply to are hidden; show how many, and the narrower count.
  const majorCounts = useMemo(() => {
    if (!major) return null;
    const options = { favoriteIds, major, now, textMatchIds };
    return {
      all: queryPostings(postings, { ...filters, mine: "", others: "true" }, options).length,
      related: queryPostings(postings, { ...filters, mine: "true", others: "" }, options).length,
    };
  }, [postings, filters, favoriteIds, major, now, textMatchIds]);
  const rowProps: RowProps = {
    postings: filtered,
    applications: props.applications,
    favoriteIds,
    compared: props.compared,
    now,
    major: props.major,
    onCompare: props.onCompare,
    onOpen: props.onOpen,
    onFavorite: props.onFavorite,
  };
  const savedView = filters.saved === "true";
  const savedEmpty = savedView && favoriteIds.length === 0;
  const savedFiltered = savedView && favoriteIds.length > 0;
  const hasSearchOrFilter = Boolean(
    filters.q ||
      filters.role ||
      filters.term ||
      filters.location ||
      filters.duration ||
      filters.stipend ||
      filters.closed === "hide" ||
      filters.mine === "true",
  );
  const hiddenByMajorOnly = savedFiltered && !hasSearchOrFilter && Boolean(props.major) && filters.others !== "true";
  return (
    <VStack gap={4}>
      {/* With nothing saved yet the counts and filters have nothing to act on, so the empty state comes first. */}
      {/* Between rounds every posting has closed; say so, so an all-closed list does not look broken. */}
      {pause && !savedView && (
        <Banner
          status="info"
          title="지금은 모집 중인 회차가 없어요"
          description={`${pause.lastTerm} 모집이 모두 끝났어요. 다음 회차 공고가 HY-WEP에 올라오면 이곳에 자동으로 보여 드려요. 지난 공고는 아래에서 계속 볼 수 있어요.`}
          collapsible={false}
        />
      )}
      {!savedEmpty && (
        <>
          <SummaryCards
            stats={props.stats}
            newCount={newCount}
            next={next}
            when={filters.when}
            // Same as the side navigation: a count opens its list, and the open card closes it again.
            onSelect={handleSelectSummary}
          />
          <Card padding={4}>
            <ListFilters
              postings={postings}
              filters={filters}
              updateFilters={props.updateFilters}
              major={props.major}
              onMajor={props.onMajor}
              total={filtered.length}
              majorCounts={majorCounts}
            />
          </Card>
        </>
      )}
      {filtered.length === 0 ? (
        <EmptyState
          headingLevel={2}
          title={
            savedEmpty
              ? "저장한 관심 공고가 없어요"
              : savedFiltered
                ? "조건에 맞는 관심 공고가 없어요"
                : "조건에 맞는 공고가 없어요"
          }
          description={
            savedEmpty
              ? "마음에 드는 공고의 북마크를 눌러 모아보세요."
              : hiddenByMajorOnly
                ? "선택한 전공 대상에 해당하지 않는 관심 공고가 숨겨져 있어요."
                : savedFiltered
                  ? "검색어나 필터를 초기화하면 저장한 관심 공고를 다시 볼 수 있어요."
                  : "검색어나 필터를 바꿔 다시 찾아보세요."
          }
          actions={
            hiddenByMajorOnly ? (
              <Button
                variant="secondary"
                label="다른 전공 대상도 보기"
                onClick={() => props.updateFilters({ others: "true" })}
              />
            ) : savedFiltered ? (
              <Button
                variant="secondary"
                label="필터 초기화"
                onClick={() =>
                  props.updateFilters({
                    q: "",
                    role: "",
                    term: "",
                    location: "",
                    duration: "",
                    stipend: "",
                    mine: "",
                    others: "",
                    closed: "",
                  })
                }
              />
            ) : (
              <Button variant="secondary" label="전체 공고 보기" onClick={props.resetFilters} />
            )
          }
        />
      ) : filters.sort === "deadline" ? (
        <DeadlineGroups {...rowProps} />
      ) : (
        // Reset "더 보기" back to 20 whenever filters change without unmounting existing card/row fibers.
        <PostingResults resetKey={resetKey} {...rowProps} />
      )}
      <Text type="supporting">
        지원 전 원문의 모집 상태와 자격사항을 꼭 확인해 주세요. 일정상 지원 가능 여부는 실제 지원을 보장하지 않습니다.
      </Text>
    </VStack>
  );
});
