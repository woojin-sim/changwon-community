import type { ReactNode } from "react";
import Link from "next/link";
import { BRAND } from "@/config/brand";

// 법률 검토 전 초안이다. 신규 서비스의 수집 항목·보유 기간은 STEP 05 이후 DB 설계와 함께 확정하므로,
// 확정되지 않은 사항은 <Todo> 로 표시한다. 게시 전에 모든 <Todo> 를 해소하고 robots 설정(noindex)과 초안 배너를 제거해야 한다.
export const metadata = {
  title: `개인정보 처리방침(초안) | ${BRAND.displayName}`,
  robots: { index: false, follow: false },
};

function Todo({ children }: { children?: ReactNode }) {
  return (
    <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs font-semibold text-amber-800">
      [운영자 확인 필요{children ? `: ${children}` : ""}]
    </span>
  );
}

function Section({ no, title, children }: { no: number; title: string; children: ReactNode }) {
  return (
    <section className="mt-10">
      <h2 className="text-lg font-bold text-gray-900">
        {no}. {title}
      </h2>
      <div className="mt-3 space-y-3 text-sm leading-7 text-gray-700">{children}</div>
    </section>
  );
}

function Item({ title, rows }: { title: string; rows: [string, ReactNode][] }) {
  return (
    <div className="rounded-xl border border-gray-200 p-4">
      <h3 className="font-semibold text-gray-900">{title}</h3>
      <dl className="mt-2 space-y-2">
        {rows.map(([label, value]) => (
          <div key={label} className="sm:flex sm:gap-3">
            <dt className="shrink-0 font-medium text-gray-500 sm:w-24">{label}</dt>
            <dd className="min-w-0 break-words text-gray-700">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export default function PrivacyPolicyPage() {
  return (
    <main className="min-h-screen bg-gray-50 px-4 py-12">
      <div className="mx-auto max-w-3xl rounded-2xl bg-white p-6 shadow-sm sm:p-10">
        <Link
          href="/"
          className="inline-flex min-h-11 items-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
        >
          <span className="text-xl font-bold text-gray-900">{BRAND.displayName}</span>
        </Link>

        <span className="mt-6 inline-block rounded-full bg-blue-50 px-3 py-1 text-xs font-bold text-blue-700">
          개인정보 처리방침
        </span>
        <h1 className="mt-4 text-2xl font-bold text-gray-900">{BRAND.displayName} 개인정보 처리방침</h1>

        <div role="note" className="mt-5 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm leading-6 text-amber-900">
          <p className="font-semibold">초안 — 법률 검토 전이며 아직 효력이 없습니다.</p>
          <p className="mt-1">
            이 문서는 현재 서비스 코드와 데이터 구조에서 확인되는 내용만 정리한 초안입니다. <Todo /> 표시는 확인되지 않았거나
            운영자가 아직 정하지 않은 사항이며, 게시 전에 모두 확정해야 합니다.
          </p>
        </div>

        <p className="mt-6 text-sm leading-7 text-gray-700">
          {BRAND.displayName}(이하 &quot;서비스&quot;)는 커뮤니티 서비스입니다. 서비스는 이용자의 개인정보를 아래
          목적에 필요한 범위에서만 처리합니다. 시행일: <Todo>시행일·버전</Todo>
        </p>
        <p className="mt-3 text-sm leading-7 text-gray-700">
          아래 항목은 이전 프로젝트의 초안에서 신규 서비스에 도입하지 않는 기능 관련 내용을 제거한 것이며, 신규 서비스의 간편 로그인(네이버·카카오·구글)과
          회원 데이터 구조는 후속 STEP 에서 확정되므로 수집 항목은 <Todo>신규 서비스 기준으로 재작성 필요</Todo>
        </p>

        <Section no={1} title="수집하는 개인정보 항목, 이용 목적, 보유 기간">
          <Item
            title="회원 가입·로그인"
            rows={[
              [
                "항목",
                "이메일 주소, 비밀번호. 비밀번호는 인증 서비스(Supabase Auth)가 처리하며 서비스의 자체 테이블에는 저장하지 않습니다.",
              ],
              ["목적", "회원 식별, 로그인, 이메일 인증"],
              ["보유 기간", <Todo key="a">회원 탈퇴 시 처리·보유 기간. 현재 코드에는 계정 탈퇴 기능이 없습니다</Todo>],
            ]}
          />
          <Item
            title="프로필"
            rows={[
              ["필수 항목", "닉네임, 가입일"],
              ["선택 항목", "소개글, 프로필 사진(JPG·PNG·WebP, 2MB 이하), 활동 지역(공개 여부를 직접 선택)"],
              ["목적", "닉네임 기반 커뮤니티 활동, 프로필 표시"],
              ["보유 기간", <Todo key="b">보유 기간</Todo>],
            ]}
          />
          <Item
            title="커뮤니티 활동"
            rows={[
              [
                "항목",
                "게시글·댓글 내용, 게시판 분류, 좋아요, 팔로우 관계, 게시글 첨부파일, 알림 기록(쪽지 알림에는 쪽지 내용이 포함되지 않음)",
              ],
              ["목적", "게시·소통 기능 제공, 알림 제공"],
              ["보유 기간", <Todo key="c">보유 기간 및 이용자가 삭제한 게시물의 처리</Todo>],
            ]}
          />
          <Item
            title="쪽지(1:1 메시지)"
            rows={[
              ["항목", "발신·수신 회원, 쪽지 내용(최대 1,000자), 발송·열람 시각, 차단 관계"],
              [
                "신고 시 추가 항목",
                "신고자·신고 대상 회원, 신고 사유와 설명(최대 500자), 신고 당시 쪽지 내용 사본·발송 시각, 처리 상태·처리 시각·처리자",
              ],
              ["목적", "쪽지 기능 제공, 차단, 신고 접수와 처리"],
              [
                "보유 기간",
                <Todo key="d">쪽지·차단·신고 기록 보유 기간, 탈퇴 시 삭제와 신고 증거 보존 기준의 충돌 여부</Todo>,
              ],
            ]}
          />
          <Item
            title="서비스 이용 중 자동 처리되는 정보"
            rows={[
              [
                "항목",
                "로그인 상태 유지를 위한 인증 세션 쿠키. 브라우저 sessionStorage 에 저장되는 화면 설정(메뉴 접힘 상태)은 서버로 전송되지 않습니다.",
              ],
              [
                "그 외",
                <>
                  서비스 코드에서 분석·광고 추적 도구는 확인되지 않았습니다. 접속 IP 등 접속 기록은 인프라 제공자(데이터베이스·호스팅)가
                  수집할 수 있습니다: <Todo>수집 여부·항목·보관 기간</Todo>
                </>,
              ],
            ]}
          />
        </Section>

        <Section no={2} title="개인정보의 파기">
          <p>
            개인정보의 파기 시점과 방법: <Todo>파기 절차·방법</Todo>
          </p>
        </Section>

        <Section no={3} title="개인정보의 제3자 제공 및 공개 범위">
          <p>
            이용자가 입력한 닉네임과 게시한 글 등은 다른 회원에게 보일 수 있고, 활동 지역은 이용자가 공개로
            설정한 경우에만 공개됩니다. 쪽지는 발신자와 수신자만 열람하도록 설계되어 있습니다.
          </p>
          <p>
            코드상 개인정보를 외부 제3자에게 제공하는 기능은 확인되지 않았습니다. 법령에 따른 제공 등 예외 사유와 기준:{" "}
            <Todo>제공 기준</Todo>
          </p>
        </Section>

        <Section no={4} title="개인정보 처리 위탁 및 국외 이전">
          <ul className="list-inside list-disc space-y-1">
            <li>
              인증·데이터베이스·파일 저장: Supabase (서비스 코드에서 확인됨). 서버 위치(국가), 이전 시점·방법, 이전 항목, 수탁자 연락처:{" "}
              <Todo>프로젝트 리전 및 국외 이전 고지 여부</Todo>
            </li>
            <li>
              이메일 인증 메일 발송 사업자: <Todo>Supabase 기본 발송 또는 별도 SMTP 사업자</Todo>
            </li>
            <li>
              웹 서비스 호스팅 사업자: <Todo>배포 플랫폼 미확정</Todo>
            </li>
          </ul>
          <p>위탁·국외 이전에 해당하는지와 고지·동의 방식은 법률 검토 후 확정합니다.</p>
        </Section>

        <Section no={5} title="이용자의 권리와 행사 방법">
          <p>서비스 안에서 다음을 직접 할 수 있습니다.</p>
          <ul className="list-inside list-disc space-y-1">
            <li>닉네임·소개글·활동 지역·프로필 사진 수정</li>
            <li>게시글·댓글 삭제(작성자 권한 기준)</li>
            <li>쪽지 상대 차단·해제, 쪽지 신고</li>
          </ul>
          <p>
            개인정보 열람·정정·삭제·처리정지·동의 철회 요청 접수 방법과 처리 기한, 회원 탈퇴 방법:{" "}
            <Todo>접수 창구·절차. 비밀번호 재설정은 로그인 화면에서 메일로 할 수 있으나 회원 탈퇴 기능은 코드에 없음</Todo>
          </p>
        </Section>

        <Section no={6} title="개인정보의 안전성 확보 조치">
          <ul className="list-inside list-disc space-y-1">
            <li>프로필 사진·첨부파일은 비공개 저장소에 보관합니다.</li>
            <li>서비스 데이터 테이블에는 행 단위 접근 제어를 적용합니다.</li>
            <li>
              접근 권한자 관리, 접속 기록 보관, 암호화 등 추가 조치: <Todo>실제 적용 내용</Todo>
            </li>
          </ul>
        </Section>

        <Section no={7} title="개인정보 보호책임자 및 문의처">
          <p>
            책임자 성명·직책, 연락처, 권리 침해 신고 안내: <Todo>보호책임자 지정</Todo>
          </p>
        </Section>

        <Section no={8} title="처리방침의 변경">
          <p>
            변경 시 시행일과 변경 내용을 공지합니다. 공지 방법과 변경 이력: <Todo>공지 절차</Todo>
          </p>
        </Section>
      </div>
    </main>
  );
}
