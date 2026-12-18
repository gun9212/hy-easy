"use client";

// The sections inside the posting drawer (posting-detail.tsx).
import { Badge } from "@astryxdesign/core/Badge";
import { Card } from "@astryxdesign/core/Card";
import { Collapsible } from "@astryxdesign/core/Collapsible";
import { Grid } from "@astryxdesign/core/Grid";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { formatDate, majorFit, MAJOR_FIT_LABELS, postedAt, stipendLabel, type Posting } from "@/lib/domain";
import { competitionRatio, deadlineShort } from "@/lib/posting-format";
import type { Major } from "@/lib/majors";
import { PostingText } from "./posting-text";

const REQUIREMENT_SHORT = { listed: "", any: "전공 무관", unknown: "원문 확인 필요" } as const;

/** One line for the facts card: the listed majors, "전공 무관", or HY-WEP's own text when nothing was classified. */
function majorsLine(p: Posting): string {
  if (p.classificationStale) return "원문 확인 필요";
  const m = p.classification?.majors;
  if (!m) return p.majors || "미기재";
  return m.requirement === "listed" ? m.required.join(", ") || p.majors || "미기재" : REQUIREMENT_SHORT[m.requirement];
}

/** The demo's six facts and the majors line, in one muted card. */
export function Facts({ posting: p }: { posting: Posting }): React.ReactElement {
  const posted = postedAt(p);
  const facts: [label: string, value: string, note?: string][] = [
    // Registration time sits under the deadline; left out, not "미확인", for postings that predate tracking.
    ["마감", deadlineShort(p), posted ? `등록 ${formatDate(posted, true)}` : undefined],
    ["실습지원비", stipendLabel(p)],
    ["지역", p.location || "미기재"],
    ["학기", p.term || "미기재"],
    ["기간", p.period || "미기재"],
    ["경쟁률", `${competitionRatio(p)} (모집 ${p.headcount ?? "-"}명)`],
  ];
  return (
    <Card variant="muted" padding={4}>
      <VStack gap={3}>
        <Grid columns={2} gap={3}>
          {facts.map(([label, value, note]) => (
            <VStack key={label} gap={0.5}>
              <Text type="supporting">{label}</Text>
              <Text weight="semibold">{value}</Text>
              {note && (
                <Text type="supporting" size="sm">
                  {note}
                </Text>
              )}
            </VStack>
          ))}
        </Grid>
        <VStack gap={0.5}>
          <Text type="supporting">지원 가능 전공</Text>
          <Text weight="semibold">{majorsLine(p)}</Text>
        </VStack>
      </VStack>
    </Card>
  );
}

const EVIDENCE_FIELDS = {
  practiceInfo: "실습정보",
  qualifications: "자격사항",
  tasks: "실습내용",
  attachment: "첨부 파일",
} as const;

/** The AI summary and role, marked as AI-written, with the quotes it was based on (folded). */
export function Classification({ posting: p }: { posting: Posting }): React.ReactElement | null {
  const c = p.classification;
  if (!c) return null;
  return (
    <Card variant="blue" padding={4}>
      <VStack gap={2}>
        <HStack gap={1.5} align="center" wrap="wrap">
          <Badge variant="info" label={p.classificationSource === "sample" ? "직군 분류 예시" : "AI 요약"} />
          <Text type="supporting">원문을 바탕으로 자동 작성 · 아래 원문을 꼭 확인하세요</Text>
        </HStack>
        <Text as="p">{c.summary}</Text>
        {c.evidence.length > 0 && (
          <Collapsible
            chevronPosition="start"
            defaultIsOpen={false}
            trigger={<Text type="supporting">분류 근거 {c.evidence.length}개</Text>}
          >
            <ul className="pt-list">
              {c.evidence.map((e, i) => (
                <li key={i} className="pt-labeled">
                  <Text type="supporting">{EVIDENCE_FIELDS[e.field]}</Text>
                  <Text size="sm">“{e.quote}”</Text>
                </li>
              ))}
            </ul>
          </Collapsible>
        )}
      </VStack>
    </Card>
  );
}

const REQUIREMENT_LABELS = { listed: "지정 전공만 지원", any: "전공 무관", unknown: "원문 확인 필요" } as const;

export function Majors({ posting: p, major }: { posting: Posting; major: Major | null }): React.ReactElement | null {
  const m = p.classification?.majors;
  if (!m) return null;
  const fit = majorFit(p, major);
  const rows: [string, readonly string[]][] = [
    ["지원 조건", [REQUIREMENT_LABELS[m.requirement]]],
    ["지원 가능 전공", m.required],
    ["우대 전공", m.preferred],
    ["업무와 이어지는 전공", m.related],
  ];
  return (
    <VStack gap={1.5}>
      <HStack gap={2} align="center">
        <Text weight="semibold">전공 상세</Text>
        {p.classificationStale ? (
          <Badge variant="warning" label={MAJOR_FIT_LABELS.stale} />
        ) : (
          fit !== "none" && <Badge variant={fit === "other" ? "neutral" : "green"} label={MAJOR_FIT_LABELS[fit]} />
        )}
      </HStack>
      {p.classificationStale && (
        <Text type="supporting">원문이 바뀌어 재분류 중입니다. 지원 가능 전공을 아래 원문에서 확인해 주세요.</Text>
      )}
      {fit === "other" && (
        <Text type="supporting">
          공고가 다른 전공을 지원 대상으로 적었어요. 실제로는 다른 전공 학생도 지원하는 경우가 있으니, 지원할 수 있는지
          자격사항이나 담당자에게 확인하세요.
        </Text>
      )}
      {fit === "adjacent" && (
        <Text type="supporting">
          내 전공과 같은 분야의 전공을 대상으로 하는 공고입니다. 관련 전공으로 지원할 수 있는지 자격사항이나 담당자에게
          확인하세요.
        </Text>
      )}
      <ul className="pt-list">
        {rows
          .filter(([, list]) => list.length > 0)
          .map(([label, list]) => (
            <li key={label} className="pt-labeled">
              <Text type="supporting">{label}</Text>
              <Text>{list.join(", ")}</Text>
            </li>
          ))}
      </ul>
      {p.majors && <Text type="supporting">원문: {p.majors}</Text>}
    </VStack>
  );
}

export function Events({ posting: p }: { posting: Posting }): React.ReactElement | null {
  if (!p.events.length) return null;
  return (
    <VStack gap={1.5}>
      <Heading level={3}>선발 일정</Heading>
      <ul className="pt-list">
        {p.events.map((e, i) => (
          <li key={i} className="pt-labeled">
            <Text weight="semibold">{e.label}</Text>
            <Text>{e.raw}</Text>
          </li>
        ))}
      </ul>
      <Text type="supporting">결과 발표일과 HY-WEP 탈락 처리 완료 시각은 다를 수 있습니다.</Text>
    </VStack>
  );
}

/** HY-WEP's own texts, laid out by the template parser (lib/posting-text.ts). */
export function OriginalTexts({ posting: p }: { posting: Posting }): React.ReactElement {
  const sections: [string, string][] = [
    ["실습정보", p.practiceInfo],
    ["실습내용", p.tasks],
    ["자격사항", p.qualifications],
    ["근무 조건", p.benefits],
  ];
  return (
    <VStack gap={4}>
      <Text type="supporting" weight="semibold">
        HY-WEP 원문
      </Text>
      {sections.map(([label, value]) => (
        <VStack key={label} gap={1}>
          <Heading level={3}>{label}</Heading>
          {value ? <PostingText text={value} /> : <Text type="supporting">원문 미기재</Text>}
          {label === "실습내용" && p.attachment && <AttachmentText attachment={p.attachment} />}
        </VStack>
      ))}
    </VStack>
  );
}

/** Text pulled out of the attached PDF (worker/attachments.ts) for postings whose tasks only point to the file. */
function AttachmentText({ attachment: a }: { attachment: NonNullable<Posting["attachment"]> }): React.ReactElement {
  return (
    <Card>
      <VStack gap={2}>
        <Heading level={4}>첨부 파일에서 읽은 내용</Heading>
        <Text type="supporting">
          {a.fileName} · {a.pages}쪽. 첨부 PDF에서 자동으로 꺼낸 글자라 표 순서가 섞이거나 그림은 빠질 수 있어요. 정확한
          내용은 HY-WEP의 원문 파일에서 확인하세요.
        </Text>
        <PostingText text={a.text} />
        {a.truncated && <Text type="supporting">내용이 길어 앞부분만 보여 줍니다.</Text>}
      </VStack>
    </Card>
  );
}
