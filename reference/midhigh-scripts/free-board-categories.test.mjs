import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(fileURLToPath(new URL(path, root)), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));
const categoriesPath = "src/lib/freeBoardCategories.ts";
const fieldsPath = "src/components/FreeBoardCategoryFields.tsx";
const tabsPath = "src/components/FreeBoardCategoryTabs.tsx";

function loadModule(path, dependencies = {}) {
  const compiled = ts.transpileModule(read(path), {
    fileName: path,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const exports = {};
  vm.runInNewContext(compiled, {
    exports,
    URLSearchParams,
    require(name) {
      assert.ok(Object.hasOwn(dependencies, name), `Unexpected dependency: ${name}`);
      return dependencies[name];
    },
  }, { filename: path });
  return exports;
}

const c = loadModule(categoriesPath);
const dependencies = {
  "@/lib/freeBoardCategories": c,
  "react/jsx-runtime": jsxRuntime,
  react: { useId: () => "category-test" },
};
const Fields = loadModule(fieldsPath, dependencies).default;
const Tabs = loadModule(tabsPath, dependencies).default;

function elements(node) {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!React.isValidElement(node)) return [];
  return [node, ...elements(node.props.children)];
}

const ofType = (node, type) => elements(node).filter((element) => element.type === type);
const query = (value) => c.readFreeBoardFilters(new URLSearchParams(value));
const emptyDraft = { category: "", topic: "" };
const all = { category: null, topic: null };

test("taxonomy: exact writable category/topic labels and order; no writable all option", () => {
  assert.deepEqual(plain(c.FREE_BOARD_CATEGORIES.map((item) => item.label)), [
    "정보 공유", "일상 이야기", "공감·위로", "고민 나누기", "취미·여가", "생각 나누기", "소소한 자랑",
  ]);
  assert.deepEqual(plain(c.INFORMATION_TOPICS.map((item) => item.label)), [
    "수업", "평가", "생활기록부", "공문·행정", "복무·겸직", "학급 운영", "기타",
  ]);
  assert.deepEqual(plain(c.INFORMATION_TOPICS.map((item) => item.value)), [
    "teaching", "assessment", "student_records", "administration", "employment", "class_management", "other",
  ]);
  assert.equal(new Set(c.FREE_BOARD_CATEGORIES.map((item) => item.value)).size, 7);
  assert.equal(new Set(c.INFORMATION_TOPICS.map((item) => item.value)).size, 7);
  assert.ok([...c.FREE_BOARD_CATEGORIES, ...c.INFORMATION_TOPICS].every((item) => item.value !== "all"));
});

test("guards: only exact known identifiers are accepted", () => {
  for (const { value } of c.FREE_BOARD_CATEGORIES) assert.equal(c.isFreeBoardCategory(value), true);
  for (const { value } of c.INFORMATION_TOPICS) assert.equal(c.isInformationTopic(value), true);
  for (const value of ["all", "future-category", "INFORMATION", " information ", "", null, undefined, {}, ["daily"]]) {
    assert.equal(c.isFreeBoardCategory(value), false);
    assert.equal(c.isInformationTopic(value), false);
  }
});

test("writes: all seven primary categories require a real selection", () => {
  for (const category of ["", "all", "future-category", null, undefined]) {
    const result = c.validateFreeBoardDraft({ category, topic: "" });
    assert.equal(result.value, null);
    assert.equal(result.error.field, "category");
    assert.ok(result.error.message.length > 0);
  }
});

test("writes: information sharing accepts each of the five real topics", () => {
  for (const { value: topic } of c.INFORMATION_TOPICS) {
    const result = c.validateFreeBoardDraft({ category: "information", topic });
    assert.equal(result.error, null);
    assert.deepEqual(plain(result.value), { category: "information", topic });
  }
});

test("writes: information sharing rejects empty, query-only all and unknown topics", () => {
  for (const topic of ["", "all", "future-topic", null, undefined]) {
    const result = c.validateFreeBoardDraft({ category: "information", topic });
    assert.equal(result.value, null);
    assert.equal(result.error.field, "topic");
  }
});

test("writes: other categories accept no topic and reject any secondary classification", () => {
  for (const { value: category } of c.FREE_BOARD_CATEGORIES.filter((item) => item.value !== "information")) {
    for (const topic of ["", null, undefined]) {
      const result = c.validateFreeBoardDraft({ category, topic });
      assert.equal(result.error, null);
      assert.deepEqual(plain(result.value), { category, topic: null });
    }
    for (const topic of ["all", ...c.INFORMATION_TOPICS.map((item) => item.value), "future-topic"]) {
      assert.equal(c.validateFreeBoardDraft({ category, topic }).error.field, "topic");
    }
  }
});

test("legacy protection: missing classification is not automatically converted to a real category", () => {
  const input = { category: null, topic: null };
  assert.equal(c.validateFreeBoardDraft(input).value, null);
  assert.deepEqual(input, all);
  assert.deepEqual(plain(query("").value), all);
});

test("query: all is the default, with secondary all only under information sharing", () => {
  for (const search of ["", "category=all"]) {
    assert.equal(query(search).error, null);
    assert.deepEqual(plain(query(search).value), all);
  }
  for (const search of ["category=information", "category=information&topic=all"]) {
    assert.deepEqual(plain(query(search).value), { category: "information", topic: null });
  }
});

test("query: valid category and topic combinations round-trip without DB assumptions", () => {
  const filters = [all, ...c.FREE_BOARD_CATEGORIES.map((item) => ({ category: item.value, topic: null })),
    ...c.INFORMATION_TOPICS.map((item) => ({ category: "information", topic: item.value }))];
  for (const value of filters) {
    const search = c.buildFreeBoardFilterSearch(new URLSearchParams("q=lesson&page=4"), value);
    const result = c.readFreeBoardFilters(search);
    assert.equal(result.error, null);
    assert.deepEqual(plain(result.value), value);
  }
});

test("query: malformed and repeated parameters are errors, never silently broadened to all", () => {
  for (const search of [
    "category=", "category=future", "category=INFORMATION", "category=daily&topic=teaching",
    "category=daily&topic=all", "topic=teaching", "category=all&topic=all",
    "category=information&topic=", "category=information&topic=future",
    "category=daily&category=information", "category=information&topic=teaching&topic=assessment",
  ]) {
    const result = query(search);
    assert.equal(result.value, null, search);
    assert.ok(result.error.message.length > 0, search);
  }
});

test("URL transformation: preserves search and unrelated parameters, resets page, and leaves input unchanged", () => {
  const current = new URLSearchParams({ q: "수업 & 평가", post: "fixture-post", page: "9", view: "list" });
  const before = current.toString();
  const next = c.buildFreeBoardFilterSearch(current, { category: "information", topic: "assessment" });
  assert.equal(next.get("q"), current.get("q"));
  assert.equal(next.get("post"), "fixture-post");
  assert.equal(next.get("view"), "list");
  assert.equal(next.has("page"), false);
  assert.equal(next.get("category"), "information");
  assert.equal(next.get("topic"), "assessment");
  assert.equal(current.toString(), before);
});

test("URL transformation: changing primary clears stale topic; all removes both classification parameters", () => {
  const previous = new URLSearchParams("category=information&topic=teaching&page=3&q=lesson");
  const daily = c.buildFreeBoardFilterSearch(previous, { category: "daily", topic: null });
  assert.equal(daily.get("category"), "daily");
  assert.equal(daily.has("topic"), false);
  const reset = c.buildFreeBoardFilterSearch(previous, all);
  assert.equal(reset.toString(), "q=lesson");
  assert.equal(c.buildFreeBoardFilterSearch(previous, { category: "information", topic: null }).has("topic"), false);
});

test("fields: required real primary options, blank initial selection and no all option", () => {
  const tree = Fields({ value: emptyDraft, onChange: () => assert.fail("render must not change draft") });
  const [select] = ofType(tree, "select");
  assert.equal(ofType(tree, "select").length, 1);
  assert.equal(select.props.required, true);
  assert.equal(select.props.value, "");
  assert.equal(ofType(select, "option").length, 8);
  assert.ok(ofType(select, "option").every((option) => option.props.value !== "all"));
  assert.equal(ofType(tree, "p").length, 0);
});

test("fields: information topic is conditional, required and has exactly seven writable options", () => {
  const tree = Fields({ value: { category: "information", topic: "teaching" }, onChange() {} });
  const selects = ofType(tree, "select");
  assert.equal(selects.length, 2);
  assert.equal(selects[1].props.required, true);
  assert.equal(selects[1].props.value, "teaching");
  assert.equal(ofType(selects[1], "option").length, 8);
  assert.ok(ofType(selects[1], "option").every((option) => option.props.value !== "all"));
});

test("fields: primary changes clear the topic and topic changes preserve the primary", () => {
  const changes = [];
  const draft = { category: "information", topic: "teaching" };
  const selects = ofType(Fields({ value: draft, onChange: (value) => changes.push(value) }), "select");
  selects[0].props.onChange({ currentTarget: { value: "daily" } });
  selects[1].props.onChange({ currentTarget: { value: "assessment" } });
  assert.deepEqual(plain(changes), [
    { category: "daily", topic: "" }, { category: "information", topic: "assessment" },
  ]);
  assert.deepEqual(draft, { category: "information", topic: "teaching" });
});

test("fields: validation errors are linked to labels and controls and announced as alerts", () => {
  for (const value of [emptyDraft, { category: "information", topic: "" }]) {
    const tree = Fields({ value, onChange() {}, showErrors: true });
    const invalid = ofType(tree, "select").filter((element) => element.props["aria-invalid"]);
    const [alert] = ofType(tree, "p");
    assert.equal(invalid.length, 1);
    assert.equal(alert.props.role, "alert");
    assert.equal(invalid[0].props["aria-describedby"], alert.props.id);
    assert.ok(ofType(tree, "label").some((label) => label.props.htmlFor === invalid[0].props.id));
  }
});

test("fields: disabled state and existing edit values are preserved without changing the draft", () => {
  const value = { category: "daily", topic: "" };
  const tree = Fields({ value, disabled: true, onChange: () => assert.fail("no writes during render") });
  assert.equal(tree.type, "fieldset");
  assert.equal(tree.props.disabled, true);
  assert.equal(ofType(tree, "select")[0].props.value, "daily");
});

test("filters: eight primary choices, all selected by default, no secondary choices outside information", () => {
  const buttons = ofType(Tabs({ value: all, onChange() {} }), "button");
  assert.equal(buttons.length, 8);
  assert.equal(buttons[0].props.children, "전체");
  assert.equal(buttons.filter((button) => button.props["aria-pressed"]).length, 1);
  assert.equal(buttons[0].props["aria-pressed"], true);
  assert.ok(buttons.every((button) => button.props.type === "button" && button.props.className.includes("min-h-11")));
});

test("filters: information displays eight secondary choices (전체 + 7) with independent selected states", () => {
  const tree = Tabs({ value: { category: "information", topic: "assessment" }, onChange() {} });
  const groups = elements(tree).filter((element) => element.props.role === "group");
  assert.equal(groups.length, 2);
  assert.equal(ofType(groups[0], "button").length, 8);
  assert.equal(ofType(groups[1], "button").length, 8);
  const selected = ofType(tree, "button").filter((button) => button.props["aria-pressed"]);
  assert.deepEqual(selected.map((button) => button.props.children), ["정보 공유", "평가"]);
  assert.ok(groups.every((group) => group.props["aria-label"] && group.props.className.includes("flex-wrap")));
});

test("filters: changing primary resets secondary; clicking a selected filter does not reset pagination", () => {
  const changes = [];
  const tree = Tabs({ value: { category: "information", topic: "teaching" }, onChange: (value) => changes.push(value) });
  const buttons = ofType(tree, "button");
  buttons.find((button) => button.props.children === "정보 공유").props.onClick();
  buttons.find((button) => button.props.children === "수업").props.onClick();
  assert.equal(changes.length, 0);
  buttons.find((button) => button.props.children === "일상 이야기").props.onClick();
  buttons[0].props.onClick();
  assert.deepEqual(plain(changes), [{ category: "daily", topic: null }, all]);
});

test("filters: secondary selections can update URL state without dropping a search term", () => {
  const current = new URLSearchParams("q=lesson&page=4&category=information");
  let next;
  const tree = Tabs({
    value: { category: "information", topic: null },
    onChange: (value) => { next = c.buildFreeBoardFilterSearch(current, value); },
  });
  ofType(tree, "button").find((button) => button.props.children === "학급 운영").props.onClick();
  assert.equal(next.get("category"), "information");
  assert.equal(next.get("topic"), "class_management");
  assert.equal(next.get("q"), "lesson");
  assert.equal(next.has("page"), false);
});

test("filters: loading can disable every choice without losing selected state", () => {
  const buttons = ofType(Tabs({ value: { category: "information", topic: null }, disabled: true, onChange() {} }), "button");
  assert.ok(buttons.every((button) => button.props.disabled));
  assert.equal(buttons.filter((button) => button.props["aria-pressed"]).length, 2);
});

test("server rendering: multiple field instances have unique accessible ids and render native required controls", () => {
  const ActualFields = loadModule(fieldsPath, { ...dependencies, react: React }).default;
  const html = renderToStaticMarkup(React.createElement(React.Fragment, null,
    React.createElement(ActualFields, { value: emptyDraft, onChange() {}, showErrors: true }),
    React.createElement(ActualFields, { value: { category: "information", topic: "" }, onChange() {}, showErrors: true }),
  ));
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal((html.match(/<select\b/g) ?? []).length, 3);
  assert.equal((html.match(/role="alert"/g) ?? []).length, 2);
  assert.equal((html.match(/required=""/g) ?? []).length, 3);
  assert.doesNotMatch(html, /<option value="all"/);
});

test("storage boundary: foundations do not load Supabase, write browser storage or assume posts columns", () => {
  for (const path of [categoriesPath, fieldsPath, tabsPath]) {
    assert.doesNotMatch(read(path), /@\/lib\/supabase|@supabase\/|localStorage|sessionStorage|\.from\(["']posts["']\)/);
  }
});

test("storage adapter: domain topic maps to proposed subcategory without leaking a topic column", () => {
  const result = c.toFreeBoardCategoryColumns({ category: "information", topic: "assessment" });
  assert.equal(result.error, null);
  assert.deepEqual(plain(result.value), { category: "information", subcategory: "assessment" });
  assert.deepEqual(Object.keys(result.value).sort(), ["category", "subcategory"]);
});

test("storage adapter: writing all or an unclassified draft is rejected rather than defaulted", () => {
  for (const draft of [emptyDraft, { category: "all", topic: "" }, { category: "information", topic: "all" }]) {
    const result = c.toFreeBoardCategoryColumns(draft);
    assert.equal(result.value, null);
    assert.ok(result.error);
  }
});

test("storage adapter: legacy NULL/NULL remains unclassified and is not changed on read", () => {
  const row = { category: null, subcategory: null };
  const result = c.fromFreeBoardCategoryColumns(row);
  assert.equal(result.error, null);
  assert.equal(result.value, null);
  assert.deepEqual(row, { category: null, subcategory: null });
});

test("storage adapter: missing columns and malformed stored values are explicit errors, not legacy rows", () => {
  for (const row of [
    { category: undefined, subcategory: undefined },
    { category: "daily", subcategory: undefined },
    { category: "daily", subcategory: "" },
    { category: "information", subcategory: null },
    { category: "future-category", subcategory: null },
    { category: "daily", subcategory: "teaching" },
    { category: null, subcategory: "teaching" },
  ]) {
    const result = c.fromFreeBoardCategoryColumns(row);
    assert.equal(result.value, null);
    assert.ok(result.error);
  }
});

test("storage adapter: every valid classification round-trips with exact NULL semantics", () => {
  const drafts = [
    ...c.FREE_BOARD_CATEGORIES.filter((item) => item.value !== "information")
      .map((item) => ({ category: item.value, topic: "" })),
    ...c.INFORMATION_TOPICS.map((item) => ({ category: "information", topic: item.value })),
  ];
  for (const draft of drafts) {
    const written = c.toFreeBoardCategoryColumns(draft);
    assert.equal(written.error, null);
    const readBack = c.fromFreeBoardCategoryColumns(written.value);
    assert.equal(readBack.error, null);
    assert.deepEqual(plain(readBack.value), plain(c.validateFreeBoardDraft(draft).value));
  }
});
