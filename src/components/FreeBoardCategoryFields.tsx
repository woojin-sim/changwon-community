"use client";

import { useId } from "react";
import {
  FREE_BOARD_CATEGORIES,
  INFORMATION_TOPICS,
  validateFreeBoardDraft,
  type FreeBoardCategoryDraft,
} from "@/lib/freeBoardCategories";

type Props = {
  value: FreeBoardCategoryDraft;
  onChange: (value: FreeBoardCategoryDraft) => void;
  disabled?: boolean;
  showErrors?: boolean;
};

export default function FreeBoardCategoryFields({
  value,
  onChange,
  disabled = false,
  showErrors = false,
}: Props) {
  const id = useId();
  const error = showErrors ? validateFreeBoardDraft(value).error : null;
  const errorId = `${id}-error`;

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-3">
      <legend className="text-sm font-semibold text-gray-800">게시글 분류</legend>
      <div className="grid gap-4 sm:grid-cols-2">
        <label htmlFor={`${id}-category`} className="block text-sm text-gray-700">
          주제 (필수)
          <select
            id={`${id}-category`}
            name="category"
            required
            value={value.category}
            onChange={(event) => onChange({ category: event.currentTarget.value, topic: "" })}
            aria-invalid={error?.field === "category"}
            aria-describedby={error?.field === "category" ? errorId : undefined}
            className="mt-2 min-h-11 w-full rounded-lg border border-gray-300 bg-white p-3 disabled:opacity-50"
          >
            <option value="">주제를 선택해 주세요</option>
            {FREE_BOARD_CATEGORIES.map((item) => (
              <option key={item.value} value={item.value}>{item.label}</option>
            ))}
          </select>
        </label>

        {value.category === "information" && (
          <label htmlFor={`${id}-topic`} className="block text-sm text-gray-700">
            정보 공유 세부 주제 (필수)
            <select
              id={`${id}-topic`}
              name="topic"
              required
              value={value.topic}
              onChange={(event) => onChange({ ...value, topic: event.currentTarget.value })}
              aria-invalid={error?.field === "topic"}
              aria-describedby={error?.field === "topic" ? errorId : undefined}
              className="mt-2 min-h-11 w-full rounded-lg border border-gray-300 bg-white p-3 disabled:opacity-50"
            >
              <option value="">세부 주제를 선택해 주세요</option>
              {INFORMATION_TOPICS.map((item) => (
                <option key={item.value} value={item.value}>{item.label}</option>
              ))}
            </select>
          </label>
        )}
      </div>
      {error && <p id={errorId} role="alert" className="text-sm text-red-600">{error.message}</p>}
    </fieldset>
  );
}
