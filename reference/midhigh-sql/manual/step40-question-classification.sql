-- MIDHIGH STEP 40 — question board classification + free-board information sub-topics (FINAL, single proposal).
-- NOT APPLIED. Needs user approval. Supersedes every earlier question_topic-only SQL: do NOT run those.
--
-- Run order: (0) pre-checks, (1) APPLY (one transaction, both changes or neither), (2) post-apply
-- verification, (3) rollback only if needed.
-- Part A adds the question columns/CHECK/trigger/index/GRANTs. Part B widens ONLY the allowed
-- information sub-topics of posts_free_category_shape_check (adds student_records and other); it is gated on the
-- md5 of the reviewed live definition (0-b); Part B aborts if the live definition no longer matches it.
-- trigger posts_free_category_required (function enforce_posts_free_category_required), every RLS policy and every other table are never touched.
-- Existing rows are not updated: they get NULL in the new columns and keep their category/subcategory.
--
-- REMAINING PRE-APPLY CHECKS (not fully confirmed yet; review the (0) output before running (1)):
--   * the COMPLETE list of posts triggers (0-b) and the exact definitions of every posts RLS policy (0-d).
--     Only the free-board trigger function body and the existence of SELECT/INSERT/UPDATE/DELETE policies are
--     confirmed. Another BEFORE trigger or a policy that depends on board_type/author could still interact with
--     the new trigger, the dry-run rows (2-b, 2-c) or board_type updates.
--   * legacy NULL-topic question edit compatibility is not verified by SQL (see 2-b); it is checked in the UI later.
-- Confirmed read-only: posts_free_category_shape_check validated, md5 97bdc3f2c83111a0d7f6849ae1742c00; the free
-- trigger function does not hard-code the sub-topic list; authenticated has table SELECT/INSERT/DELETE and
-- column SELECT/INSERT/UPDATE on category/subcategory; anon has no grant on posts.

---------------------------------------------------------------------------------------------------
-- (0) PRE-CHECKS (read-only). Save the output; compare constraint/trigger definitions after (1).
---------------------------------------------------------------------------------------------------
-- 0-a. new columns must not exist yet (expect 0 rows)
select column_name from information_schema.columns
 where table_schema = 'public' and table_name = 'posts'
   and column_name in ('question_topic', 'question_subject_group', 'question_subject');

-- 0-b. existing CHECK constraints and triggers on posts (record them; they must stay unchanged)
-- !! Part B only runs against the reviewed definition: its confirmed_md5 is 97bdc3f2c83111a0d7f6849ae1742c00.
-- Re-run this query right before (1); if definition_md5 of posts_free_category_shape_check differs, Part B aborts
-- (the whole transaction rolls back) and the definition must be reviewed again.
select conname, convalidated, md5(pg_get_constraintdef(oid)) as definition_md5, pg_get_constraintdef(oid) as definition
  from pg_constraint where conrelid = 'public.posts'::regclass and contype = 'c' order by conname;
select tgname, tgenabled, pg_get_triggerdef(oid) as definition
  from pg_trigger where tgrelid = 'public.posts'::regclass and not tgisinternal order by tgname;
-- 0-b2. body of the free-board trigger function: it must NOT hard-code the sub-topic list
-- (part B only widens the CHECK; the apply block aborts if the function mentions class_management)
select t.tgname, pg_get_functiondef(t.tgfoid) as function_definition
  from pg_trigger t where t.tgrelid = 'public.posts'::regclass and not t.tgisinternal order by t.tgname;
-- 0-b3. free-board rows per classification (must be identical after (1))
select category, subcategory, count(*) from public.posts where board_type = 'free' group by 1, 2 order by 1, 2;

-- 0-c. how authenticated/anon are granted on posts (table-level vs column-level)
select grantee, privilege_type, is_grantable from information_schema.table_privileges
 where table_schema = 'public' and table_name = 'posts' and grantee in ('anon', 'authenticated') order by 1, 2;
select grantee, privilege_type, column_name from information_schema.column_privileges
 where table_schema = 'public' and table_name = 'posts' and grantee in ('anon', 'authenticated')
   and column_name in ('category', 'subcategory') order by 1, 2, 3;

-- 0-d. RLS policies on posts (record; this proposal does not change them)
select policyname, cmd, roles, qual, with_check from pg_policies where schemaname = 'public' and tablename = 'posts' order by policyname;

-- 0-e. current rows per board (existing question rows remain valid as legacy all-NULL rows)
select board_type, count(*) from public.posts group by board_type order by 1;

---------------------------------------------------------------------------------------------------
-- (1) APPLY — one transaction
---------------------------------------------------------------------------------------------------
begin;

-- Stable English keys; Korean labels live in the application only.
alter table public.posts
  add column question_topic text,
  add column question_subject_group text,
  add column question_subject text;

-- Shape rules. Every branch states IS NOT NULL explicitly because a CHECK passes on NULL.
--  * non-question posts (free, welcome, anything else): all three NULL
--  * question, topic NULL: legacy row, group and subject NULL
--  * topic teaching/assessment: group required; korean/math/english => subject NULL;
--    every other group => subject is 'group_common' (교과군 공통) or one of that group's own subjects
--  * other topics: group and subject NULL
alter table public.posts add constraint posts_question_classification_shape_check check (
  case
    when board_type is distinct from 'question' then
      question_topic is null and question_subject_group is null and question_subject is null
    when question_topic is null then
      question_subject_group is null and question_subject is null
    when question_topic in ('teaching', 'assessment') then
      question_subject_group is not null and (
        (question_subject_group in ('korean', 'math', 'english') and question_subject is null)
        or (question_subject_group = 'social_moral' and question_subject is not null
            and question_subject in ('group_common', 'social', 'history', 'geography', 'civics', 'ethics'))
        or (question_subject_group = 'science' and question_subject is not null
            and question_subject in ('group_common', 'integrated_science', 'physics', 'chemistry', 'life_science', 'earth_science'))
        or (question_subject_group = 'tech_home_info' and question_subject is not null
            and question_subject in ('group_common', 'technology', 'home_economics', 'informatics'))
        or (question_subject_group = 'arts_pe' and question_subject is not null
            and question_subject in ('group_common', 'music', 'art', 'physical_education'))
        or (question_subject_group = 'second_language' and question_subject is not null
            and question_subject in ('group_common', 'japanese', 'chinese', 'german', 'french', 'spanish',
                                     'russian', 'arabic', 'vietnamese', 'hanja', 'other_language'))
        or (question_subject_group = 'elective' and question_subject is not null
            and question_subject in ('group_common', 'career', 'health', 'environment', 'liberal_arts'))
        or (question_subject_group = 'vocational_special' and question_subject is not null
            and question_subject in ('group_common', 'vocational', 'special_education'))
        or (question_subject_group = 'common_other' and question_subject is not null
            and question_subject in ('group_common', 'common_convergence', 'other_subject'))
      )
    when question_topic in ('school_record', 'administration', 'employment', 'class_management', 'other') then
      question_subject_group is null and question_subject is null
    else false
  end
);

-- A topic is required whenever a post BECOMES a question: new question posts, and posts of any other board
-- moved into the question board by an UPDATE of board_type. An already classified question can never go back
-- to NULL. The ONLY NULL-topic question that may still be saved is a legacy row that already was a question
-- with a NULL topic before this UPDATE (the UI asks for the classification on its next edit).
-- The three rejections have distinct messages so tests can tell them apart (SQLSTATE 23514, no constraint name).
-- Separate function/trigger: the free-board trigger and its CHECK are not touched.
create function public.enforce_posts_question_classification_required()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.board_type = 'question' and new.question_topic is null then
    if tg_op = 'INSERT' then
      raise exception 'question_topic is required for new question posts' using errcode = '23514';
    elsif old.board_type is distinct from 'question' then
      raise exception 'question_topic is required when a post is moved into the question board' using errcode = '23514';
    elsif old.question_topic is not null then
      raise exception 'question_topic cannot be cleared once set' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

create trigger enforce_posts_question_classification_required
  before insert or update on public.posts
  for each row execute function public.enforce_posts_question_classification_required();

-- Filter support for the question board (topic tab + group filter, newest first).
create index posts_question_classification_idx
  on public.posts (question_topic, question_subject_group, created_at desc, id desc)
  where board_type = 'question';

-- Column-level privileges, mirroring category/subcategory. 0-c confirmed: authenticated has table-level
-- SELECT/INSERT/DELETE but UPDATE only per column, so all three grants below are required (UPDATE especially).
-- anon gets nothing: feeds/profiles never select these columns.
grant select (question_topic, question_subject_group, question_subject) on public.posts to authenticated;
grant insert (question_topic, question_subject_group, question_subject) on public.posts to authenticated;
grant update (question_topic, question_subject_group, question_subject) on public.posts to authenticated;

-- PART B — free board: allow student_records and other as information sub-topics.
-- The existing definition is read from the catalog and only its list is extended, so every other rule
-- (7 categories, NULL/NULL legacy case, non-information => NULL subcategory) stays exactly as it is.
-- Drop and add are ONE ALTER TABLE statement under the table lock held by this transaction: there is no
-- moment without the constraint, and the new constraint is validated against all existing rows.
-- Any unexpected shape aborts the whole transaction (Part A included) with nothing changed.
-- GATE: confirmed_md5 is the md5 of the definition reviewed in 0-b. If the live definition differs at apply time
-- this block aborts and the whole transaction (Part A included) rolls back.
do $$
declare
  old_def text;
  new_def text;
  needle constant text := '''class_management''';
  confirmed_md5 constant text := '97bdc3f2c83111a0d7f6849ae1742c00';  -- reviewed definition (0-b, validated = true)
  trigger_body text;
begin
  select pg_get_constraintdef(oid) into old_def from pg_constraint
   where conrelid = 'public.posts'::regclass and conname = 'posts_free_category_shape_check' and contype = 'c';
  if old_def is null then raise exception 'posts_free_category_shape_check not found'; end if;
  if confirmed_md5 !~ '^[0-9a-f]{32}$' then
    raise exception 'Part B gate: set confirmed_md5 to the md5 of the reviewed posts_free_category_shape_check (0-b)';
  end if;
  if md5(old_def) <> confirmed_md5 then
    raise exception 'Part B gate: posts_free_category_shape_check differs from the reviewed definition: %', old_def;
  end if;
  if old_def like '%NOT VALID%' then raise exception 'posts_free_category_shape_check is not validated'; end if;
  if position('''student_records''' in old_def) > 0 or position('''other''' in old_def) > 0 then
    raise exception 'posts_free_category_shape_check already contains student_records/other: %', old_def;
  end if;
  if (length(old_def) - length(replace(old_def, needle, ''))) / length(needle) <> 1 then
    raise exception 'unexpected posts_free_category_shape_check shape (class_management must appear exactly once): %', old_def;
  end if;
  -- trigger posts_free_category_required must be bound to function public.enforce_posts_free_category_required()
  select pg_get_functiondef(t.tgfoid) into trigger_body
    from pg_trigger t
    join pg_proc p on p.oid = t.tgfoid
    join pg_namespace n on n.oid = p.pronamespace
   where t.tgrelid = 'public.posts'::regclass and not t.tgisinternal
     and t.tgname = 'posts_free_category_required'
     and n.nspname = 'public' and p.proname = 'enforce_posts_free_category_required';
  if trigger_body is null then
    raise exception 'trigger posts_free_category_required is not bound to public.enforce_posts_free_category_required()';
  end if;
  if position('class_management' in trigger_body) > 0 or position('student_records' in trigger_body) > 0 then
    raise exception 'function enforce_posts_free_category_required hard-codes the sub-topic list; review before applying';
  end if;

  new_def := replace(old_def, needle, needle || ', ''student_records'', ''other''');
  execute format(
    'alter table public.posts drop constraint posts_free_category_shape_check, add constraint posts_free_category_shape_check %s',
    new_def);
end $$;

notify pgrst, 'reload schema';

commit;

---------------------------------------------------------------------------------------------------
-- (2) POST-APPLY VERIFICATION
---------------------------------------------------------------------------------------------------
-- 2-f. part B: the free constraint is validated and lists all 7 sub-topics; free rows are unchanged
select conname, convalidated, pg_get_constraintdef(oid) as definition from pg_constraint
 where conrelid = 'public.posts'::regclass and conname = 'posts_free_category_shape_check';   -- convalidated = true; teaching, assessment, student_records, administration, employment, class_management, other
select category, subcategory, count(*) from public.posts where board_type = 'free' group by 1, 2 order by 1, 2;  -- identical to 0-b3
-- 2-a. read-only structure checks
select column_name, data_type, is_nullable from information_schema.columns
 where table_schema = 'public' and table_name = 'posts'
   and column_name in ('question_topic', 'question_subject_group', 'question_subject') order by 1;       -- 3 rows, text, YES
select conname, convalidated from pg_constraint
 where conrelid = 'public.posts'::regclass and conname = 'posts_question_classification_shape_check';     -- convalidated = true
select tgname, tgenabled, tgfoid::regproc as function_name from pg_trigger
 where tgrelid = 'public.posts'::regclass and tgname in
   ('enforce_posts_question_classification_required', 'posts_free_category_required');                     -- both 'O'; free trigger -> enforce_posts_free_category_required
select conname, convalidated from pg_constraint
 where conrelid = 'public.posts'::regclass and conname = 'posts_free_category_shape_check';               -- convalidated = true (widened by part B)
select count(*) as legacy_unclassified_questions from public.posts
 where board_type = 'question' and question_topic is null;                                                -- equals the 0-e question count
select count(*) as non_question_with_classification from public.posts
 where board_type is distinct from 'question'
   and (question_topic is not null or question_subject_group is not null or question_subject is not null); -- 0
select grantee, privilege_type, column_name from information_schema.column_privileges
 where table_schema = 'public' and table_name = 'posts' and column_name like 'question\_%' escape '\'
   and grantee in ('anon', 'authenticated') order by 1, 2, 3;                                             -- authenticated (or table-level)

-- 2-b. rule tests that leave NO data: every statement runs inside one transaction that is rolled back.
-- It borrows an existing user id only to satisfy the FK and runs as the SQL-editor role, so it tests the
-- CHECK/trigger rules, not RLS (RLS/author rules are tested with accounts A/B after approval).
-- A rejection only counts as expected when the SQLSTATE AND the source match:
--   'check'          = SQLSTATE 23514 raised by constraint posts_question_classification_shape_check
--                      (constraint_name is read with GET STACKED DIAGNOSTICS)
--   'trigger:insert' / 'trigger:move' / 'trigger:clear' = SQLSTATE 23514 raised by
--                      enforce_posts_question_classification_required (constraint_name NULL, message tells which rule)
-- Any other error (for example a rejection by an existing posts trigger, or by the free CHECK) is reported as
-- 'other:<sqlstate> <constraint>' and fails the run, so a rejection for the wrong reason is never a pass.
-- NOT VERIFIED HERE: legacy NULL-topic question compatibility (edit of an existing all-NULL question). A legacy row
-- cannot be created after (1) without disabling the trigger or touching a real row, and neither is done on the
-- operational DB. The trigger logic allows it by construction (it only rejects NULL for INSERT, for a post whose
-- old board_type was not 'question', or when old.question_topic was not NULL); the real check is the first UI edit
-- of an existing question after approval (see legacy_unclassified_questions in 2-a for how many exist).
-- Run as ONE block.
begin;
do $$
declare
  uid uuid := (select id from auth.users order by created_at limit 1);
  -- INSERT cases: name, board, topic, group, subject, expected
  cases text[][] := array[
    array['free all null',      'free',     null,            null,         null,              'ok'],
    array['welcome all null',   'welcome',  null,            null,         null,              'ok'],
    array['free w/ topic',      'free',     'other',         null,         null,              'check'],
    array['welcome w/ group',   'welcome',  null,            'math',       null,              'check'],
    array['question no topic',  'question', null,            null,         null,              'trigger:insert'],
    array['topic only',         'question', 'school_record', null,         null,              'ok'],
    array['topic + group',      'question', 'other',         'math',       null,              'check'],
    array['teaching no group',  'question', 'teaching',      null,         null,              'check'],
    array['math single',        'question', 'teaching',      'math',       null,              'ok'],
    array['math + subject',     'question', 'assessment',    'math',       'physics',         'check'],
    array['science no subject', 'question', 'teaching',      'science',    null,              'check'],
    array['science common',     'question', 'teaching',      'science',    'group_common',    'ok'],
    array['science physics',    'question', 'assessment',    'science',    'physics',         'ok'],
    array['science history',    'question', 'assessment',    'science',    'history',         'check'],
    array['bogus group',        'question', 'teaching',      'bogus',      null,              'check'],
    array['bogus topic',        'question', 'bogus',         null,         null,              'check'],
    array['korean common',      'question', 'teaching',      'korean',     'group_common',    'check']
  ];
  -- UPDATE cases on rows created in the setup below: name, statement, expected
  steps text[][] := array[
    array['move welcome into question without topic',
          $q$update public.posts set board_type = 'question' where content = 'step40-move'$q$, 'trigger:move'],
    array['move welcome into question with topic',
          $q$update public.posts set board_type = 'question', question_topic = 'other' where content = 'step40-move'$q$, 'ok'],
    array['clear a classified topic',
          $q$update public.posts set question_topic = null where content = 'step40-clear'$q$, 'trigger:clear'],
    array['topic change leaves a stale group',
          $q$update public.posts set question_topic = 'other' where content = 'step40-stale'$q$, 'check'],
    array['topic change clears group and subject',
          $q$update public.posts set question_topic = 'other', question_subject_group = null, question_subject = null where content = 'step40-stale'$q$, 'ok']
  ];
  names text[] := '{}';
  stmts text[] := '{}';
  expects text[] := '{}';
  i int;
  got text;
  state text;
  cname text;
  msg text;
begin
  if uid is null then raise exception 'no auth.users row to borrow for the FK'; end if;

  -- setup rows for the UPDATE cases
  insert into public.posts (author_id, board_type, title, content) values (uid, 'welcome', '[STEP40-DRYRUN]', 'step40-move');
  insert into public.posts (author_id, board_type, title, content, question_topic)
    values (uid, 'question', '[STEP40-DRYRUN]', 'step40-clear', 'school_record');
  insert into public.posts (author_id, board_type, title, content, question_topic, question_subject_group, question_subject)
    values (uid, 'question', '[STEP40-DRYRUN]', 'step40-stale', 'teaching', 'science', 'physics');


  for i in 1 .. array_length(cases, 1) loop
    names := names || cases[i][1];
    stmts := stmts || format(
      $q$insert into public.posts (author_id, board_type, title, content, category, question_topic, question_subject_group, question_subject)
         values (%L, %L, '[STEP40-DRYRUN]', 'x', %L, %L, %L, %L)$q$,
      uid, cases[i][2], case when cases[i][2] = 'free' then 'daily' end, cases[i][3], cases[i][4], cases[i][5]);
    expects := expects || cases[i][6];
  end loop;
  for i in 1 .. array_length(steps, 1) loop
    names := names || steps[i][1];
    stmts := stmts || steps[i][2];
    expects := expects || steps[i][3];
  end loop;

  for i in 1 .. array_length(names, 1) loop
    begin
      execute stmts[i];
      got := 'ok';
    exception when others then
      get stacked diagnostics cname = constraint_name, msg = message_text;
      state := sqlstate;
      got := case
        when state = '23514' and cname = 'posts_question_classification_shape_check' then 'check'
        when state = '23514' and cname is null and msg like 'question_topic is required for new question posts%' then 'trigger:insert'
        when state = '23514' and cname is null and msg like 'question_topic is required when a post is moved%' then 'trigger:move'
        when state = '23514' and cname is null and msg like 'question_topic cannot be cleared%' then 'trigger:clear'
        else 'other:' || state || ' ' || coalesce(cname, '-') || ' ' || msg
      end;
    end;
    raise notice '% -> % (expected %)', names[i], got, expects[i];
    if got <> expects[i] then
      raise exception 'UNEXPECTED RESULT: % -> % (expected %)', names[i], got, expects[i];
    end if;
  end loop;
end $$;
rollback;
-- 2-c. part B rule tests, also rolled back (no data left). The 5 existing sub-topics must still pass, the two
-- new ones must pass, an unknown value and a sub-topic outside 정보 공유 must be rejected BY
-- posts_free_category_shape_check (SQLSTATE 23514 + constraint_name checked; a rejection by anything else fails).
begin;
do $$
declare
  uid uuid := (select id from auth.users order by created_at limit 1);
  cases text[][] := array[
    array['teaching',        'information', 'teaching',        'ok'],
    array['assessment',      'information', 'assessment',      'ok'],
    array['administration',  'information', 'administration',  'ok'],
    array['employment',      'information', 'employment',      'ok'],
    array['class_management', 'information', 'class_management', 'ok'],
    array['student_records', 'information', 'student_records', 'ok'],
    array['other',           'information', 'other',           'ok'],
    array['bogus sub-topic', 'information', 'bogus',           'check'],
    array['daily + student_records', 'daily', 'student_records', 'check'],
    array['daily + other',   'daily',       'other',           'check'],
    array['daily plain',     'daily',       null,              'ok']
  ];
  i int;
  got text;
  state text;
  cname text;
  msg text;
begin
  if uid is null then raise exception 'no auth.users row to borrow for the FK'; end if;
  for i in 1 .. array_length(cases, 1) loop
    begin
      insert into public.posts (author_id, board_type, title, content, category, subcategory)
      values (uid, 'free', '[STEP40-DRYRUN]', 'x', cases[i][2], cases[i][3]);
      got := 'ok';
    exception when others then
      get stacked diagnostics cname = constraint_name, msg = message_text;
      state := sqlstate;
      got := case
        when state = '23514' and cname = 'posts_free_category_shape_check' then 'check'
        else 'other:' || state || ' ' || coalesce(cname, '-') || ' ' || msg
      end;
    end;
    raise notice '% -> % (expected %)', cases[i][1], got, cases[i][4];
    if got <> cases[i][4] then
      raise exception 'UNEXPECTED RESULT: % -> % (expected %)', cases[i][1], got, cases[i][4];
    end if;
  end loop;
end $$;
rollback;
-- Legacy NULL compatibility is NOT verified by these tests (see the note at 2-b). Real legacy rows are only counted
-- (legacy_unclassified_questions). The trigger blocks a NULL topic only for new questions, posts moved into the
-- question board, and clearing a topic that was already set.

---------------------------------------------------------------------------------------------------
-- (3) ROLLBACK (only if needed; never run automatically). Two independent parts, one transaction here.
--  * 3-A removes the question objects. Dropping the columns DISCARDS every saved question classification
--    (topic/group/subject); titles, contents, comments and likes are unaffected.
--  * 3-B narrows the free CHECK back to the original 5 sub-topics. It REFUSES to run while any post still
--    uses student_records or other: those rows would violate the old CHECK. They are never deleted or
--    rewritten automatically; the authors/operator must reclassify them first (a decision for the user).
--  Run only 3-A if only the question change must be undone; run only 3-B for the reverse.
---------------------------------------------------------------------------------------------------
-- begin;
-- -- 3-A
-- drop trigger if exists enforce_posts_question_classification_required on public.posts;
-- drop function if exists public.enforce_posts_question_classification_required();
-- drop index if exists public.posts_question_classification_idx;
-- alter table public.posts drop constraint if exists posts_question_classification_shape_check;
-- alter table public.posts drop column if exists question_subject, drop column if exists question_subject_group,
--                          drop column if exists question_topic;   -- column grants disappear with the columns
-- -- 3-B
-- do $$
-- declare
--   used bigint;
--   cur text;
--   old_def text;
-- begin
--   select count(*) into used from public.posts where subcategory in ('student_records', 'other');
--   if used > 0 then
--     raise exception '% posts use student_records/other; reclassify them before narrowing the CHECK', used;
--   end if;
--   select pg_get_constraintdef(oid) into cur from pg_constraint
--    where conrelid = 'public.posts'::regclass and conname = 'posts_free_category_shape_check' and contype = 'c';
--   if cur is null then raise exception 'posts_free_category_shape_check not found'; end if;
--   -- the catalog renders list items either with or without ::text casts
--   old_def := replace(replace(cur, ', ''student_records''::text, ''other''::text', ''),
--                      ', ''student_records'', ''other''', '');
--   if old_def = cur or position('student_records' in old_def) > 0 or position('''other''' in old_def) > 0 then
--     raise exception 'cannot derive the original constraint from: %', cur;
--   end if;
--   execute format(
--     'alter table public.posts drop constraint posts_free_category_shape_check, add constraint posts_free_category_shape_check %s',
--     old_def);
-- end $$;
-- notify pgrst, 'reload schema';
-- commit;
-- Afterwards re-run 0-b/0-b3: posts_free_category_shape_check must equal its pre-apply definition and
-- trigger posts_free_category_required (function enforce_posts_free_category_required) must be identical.
