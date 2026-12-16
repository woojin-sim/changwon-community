"use client";

import {
  FREE_BOARD_CATEGORIES,
  INFORMATION_TOPICS,
  type FreeBoardFilters,
} from "@/lib/freeBoardCategories";

type Props = {
  value: FreeBoardFilters;
  onChange: (value: FreeBoardFilters) => void;
  disabled?: boolean;
};

function buttonClass(selected: boolean) {
  return "min-h-11 rounded-full border px-4 py-2 text-sm font-medium " +
    "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-50 " +
    (selected
      ? "border-blue-600 bg-blue-600 text-white"
      : "border-gray-200 bg-white text-gray-600 hover:bg-gray-50");
}

export default function FreeBoardCategoryTabs({ value, onChange, disabled = false }: Props) {
  return (
    <div className="min-w-0 space-y-3">
      <div role="group" aria-label="자유게시판 주제" className="flex flex-wrap gap-2">
        {[{ value: null, label: "전체" }, ...FREE_BOARD_CATEGORIES].map((item) => (
          <button
            key={item.value ?? "all"}
            type="button"
            disabled={disabled}
            aria-pressed={value.category === item.value}
            className={buttonClass(value.category === item.value)}
            onClick={() => {
              if (value.category !== item.value) onChange({ category: item.value, topic: null });
            }}
          >
            {item.label}
          </button>
        ))}
      </div>

      {value.category === "information" && (
        <div role="group" aria-label="정보 공유 세부 주제" className="flex flex-wrap gap-2">
          {[{ value: null, label: "전체" }, ...INFORMATION_TOPICS].map((item) => (
            <button
              key={item.value ?? "all"}
              type="button"
              disabled={disabled}
              aria-pressed={value.topic === item.value}
              className={buttonClass(value.topic === item.value)}
              onClick={() => {
                if (value.topic !== item.value) onChange({ category: "information", topic: item.value });
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
