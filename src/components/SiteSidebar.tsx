"use client";

import { useId, useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { MENU_SECTIONS } from "@/lib/siteMenu";

type SidebarState = {
  // null = the visitor has not chosen yet: open on desktop, closed on mobile.
  open: boolean | null;
  collapsedSections: readonly string[];
};

const STORAGE_KEY = "changwon-community:sidebar.v1";
const DESKTOP_QUERY = "(min-width: 768px)";
const DEFAULT_STATE: SidebarState = { open: null, collapsedSections: [] };

// The state lives outside React so it survives navigation between boards, feeds and
// post details (each remounts the layout) and, through sessionStorage, page reloads.
let state: SidebarState = DEFAULT_STATE;
let restored = false;
const listeners = new Set<() => void>();

function restore() {
  if (restored || typeof window === "undefined") return;
  restored = true;
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return;
    const { open, collapsedSections } = parsed as Partial<SidebarState>;
    const known = new Set(MENU_SECTIONS.map((section) => section.number));
    state = {
      open: typeof open === "boolean" ? open : null,
      collapsedSections: Array.isArray(collapsedSections)
        ? collapsedSections.filter((value): value is string => typeof value === "string" && known.has(value))
        : [],
    };
  } catch {
    state = DEFAULT_STATE;
  }
}

function getSnapshot() {
  restore();
  return state;
}

function getServerSnapshot() {
  return DEFAULT_STATE;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function update(next: SidebarState) {
  state = next;
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Storage can be unavailable (private mode); the in-memory state still works.
  }
  listeners.forEach((listener) => listener());
}

function subscribeDesktop(listener: () => void) {
  const query = window.matchMedia(DESKTOP_QUERY);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}

function getDesktop() {
  return window.matchMedia(DESKTOP_QUERY).matches;
}

// 탭 하위 경로(/guide/faq 등)에서도 상위 메뉴 항목을 활성으로 표시한다.
function isActive(pathname: string | null, href: string) {
  return pathname === href || (pathname?.startsWith(`${href}/`) ?? false);
}

// `inline` is used inside the home page's own container: no panel background, and on mobile the menu
// stays below the content as before (and open by default).
export default function SiteSidebar({ inline = false }: { inline?: boolean } = {}) {
  const current = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const desktop = useSyncExternalStore(subscribeDesktop, getDesktop, () => true);
  const pathname = usePathname();
  // Next can keep a previous route mounted but hidden, so element ids must be unique per instance.
  const idPrefix = useId();
  const navId = `${idPrefix}-nav`;
  const open = current.open ?? (inline || desktop);
  const panelClass = current.open === null ? (inline ? "block" : "hidden md:block") : current.open ? "block" : "hidden";
  const padding = "";

  return (
    <aside
      className={
        inline
          ? `order-2 md:order-1 md:mr-6 md:shrink-0 ${open ? "md:w-60" : "md:w-14"}`
          : `border-b border-gray-200 md:mr-6 md:shrink-0 md:border-b-0 ${open ? "md:w-60" : "md:w-14"}`
      }
    >
      <div className={inline ? "" : "md:sticky md:top-0 md:max-h-screen md:overflow-y-auto"}>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={navId}
          onClick={() => update({ ...current, open: !open })}
          className={`flex min-h-11 w-full items-center gap-3 text-sm font-bold text-gray-900 hover:text-blue-600 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-600 ${padding}`}
        >
          <span aria-hidden="true">{open ? "◀" : "☰"}</span>
          <span className={open ? "" : "md:sr-only"}>메뉴 {open ? "접기" : "펼치기"}</span>
        </button>
        <nav id={navId} aria-label="게시판 메뉴" className={`${padding} ${panelClass}`}>
          {MENU_SECTIONS.map((section) => {
            const expanded = !current.collapsedSections.includes(section.number);
            const listId = `${idPrefix}-section-${section.number}`;
            return (
              <section key={section.number} className="border-b border-gray-200 py-7">
                <h2 className="text-lg font-bold">
                  <button
                    type="button"
                    aria-expanded={expanded}
                    aria-controls={listId}
                    onClick={() =>
                      update({
                        ...current,
                        collapsedSections: expanded
                          ? [...current.collapsedSections, section.number]
                          : current.collapsedSections.filter((value) => value !== section.number),
                      })
                    }
                    className="flex min-h-11 w-full items-center gap-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
                  >
                    <span className="text-[#0878ef]">{section.number}</span>
                    <span>{section.title}</span>
                    <span aria-hidden="true" className="ml-auto text-xs text-gray-400">
                      {expanded ? "▲" : "▼"}
                    </span>
                  </button>
                </h2>
                <ul id={listId} hidden={!expanded} className="mt-4 space-y-3 text-sm text-gray-700">
                  {section.items.map((item) => (
                    <li key={item.label}>
                      {item.href ? (
                        <Link
                          href={item.href}
                          aria-current={isActive(pathname, item.href) ? "page" : undefined}
                          className={`flex min-h-11 items-center gap-3 rounded-lg hover:text-blue-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${
                            isActive(pathname, item.href) ? "font-semibold text-blue-600" : ""
                          }`}
                        >
                          <span aria-hidden="true" className="text-gray-400">›</span>
                          {item.label}
                        </Link>
                      ) : (
                        <span className="flex min-h-11 items-center gap-3 text-gray-500">
                          <span aria-hidden="true" className="text-gray-400">›</span>
                          <span>{item.label}</span>
                          <span className="ml-auto shrink-0 rounded-full bg-gray-100 px-2 py-1 text-xs">
                            준비 중
                          </span>
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </nav>
      </div>
    </aside>
  );
}
