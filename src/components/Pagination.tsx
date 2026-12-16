import { buildPageItems } from "@/lib/pagination";

type PaginationProps = {
  page: number;
  totalPages: number;
  disabled?: boolean;
  onPageChange: (page: number) => void;
};

const baseButton =
  "inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border px-3 text-sm font-medium disabled:opacity-40";

export default function Pagination({ page, totalPages, disabled = false, onPageChange }: PaginationProps) {
  if (totalPages <= 1) return null;

  return (
    <nav aria-label="페이지 이동" className="mt-6 flex items-center justify-center gap-2">
      <button
        type="button"
        disabled={disabled || page <= 1}
        onClick={() => onPageChange(page - 1)}
        className={`${baseButton} border-gray-300 text-gray-700`}
      >
        이전
      </button>

      <span className="px-2 text-sm text-gray-600 sm:hidden" aria-live="polite">
        {page} / {totalPages}
      </span>

      <div className="hidden items-center gap-2 sm:flex">
        {buildPageItems(page, totalPages).map((item) =>
          typeof item === "number" ? (
            <button
              key={item}
              type="button"
              disabled={disabled}
              aria-current={item === page ? "page" : undefined}
              onClick={() => item !== page && onPageChange(item)}
              className={
                `${baseButton} ` +
                (item === page
                  ? "border-blue-600 bg-blue-600 text-white"
                  : "border-gray-300 text-gray-700")
              }
            >
              {item}
            </button>
          ) : (
            <span key={item} aria-hidden="true" className="px-1 text-gray-400">
              …
            </span>
          )
        )}
      </div>

      <button
        type="button"
        disabled={disabled || page >= totalPages}
        onClick={() => onPageChange(page + 1)}
        className={`${baseButton} border-gray-300 text-gray-700`}
      >
        다음
      </button>
    </nav>
  );
}
