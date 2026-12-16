
"use client";

import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { BRAND_NAME } from "@/config/brand";
import ProfileAvatar from "@/components/ProfileAvatar";
import {
  PROFILE_REGIONS,
  describeNicknameError,
  fetchMyRegion,
  fetchNicknameStatus,
  formatKoreanDate,
  isProfileRegion,
  saveMyRegion,
  type MyRegion,
  type NicknameStatus,
} from "@/lib/profile";
import { AVATAR_ACCEPT } from "@/lib/profileAvatar";
import { invalidateAuthorAvatar } from "@/lib/authorAvatars";
import {
  BIO_MAX_LENGTH,
  INTEREST_SUBJECTS,
  MAX_INTEREST_SUBJECTS,
  deleteMyAvatar,
  describeExtrasError,
  fetchMyExtras,
  normalizeBio,
  saveMyExtras,
  uploadMyAvatar,
  validateBio,
  type InterestSubject,
} from "@/lib/profileExtras";

type SchoolLevel = "middle" | "high";

type FormValues = {
  nickname: string;
  schoolLevel: SchoolLevel;
  subject: string;
  bio: string;
  interests: InterestSubject[];
  region: string;
  regionPublic: boolean;
};

type ServerProfile = {
  nickname?: string | null;
  school_level?: string | null;
  subject?: string | null;
};

// 최초 설정 완료 여부는 DB에 저장된 필수 정보(닉네임·학교급·담당 교과)만으로 판단한다.
function isRequiredProfileDone(profile: ServerProfile | null): boolean {
  if (!profile) return false;
  const nickname = (profile.nickname ?? "").trim();
  const subject = (profile.subject ?? "").trim();
  return (
    nickname.length >= 2 &&
    nickname.length <= 15 &&
    subject.length >= 1 &&
    (profile.school_level === "middle" || profile.school_level === "high")
  );
}

function buildForm(
  profile: ServerProfile | null,
  myRegion: MyRegion | null,
  myExtras: { bio: string | null; interestSubjects: InterestSubject[] } | null
): FormValues {
  const region = myRegion?.region ?? "";
  return {
    nickname: profile?.nickname ?? "",
    schoolLevel: profile?.school_level === "high" ? "high" : "middle",
    subject: profile?.subject ?? "",
    bio: myExtras?.bio ?? "",
    interests: myExtras?.interestSubjects ?? [],
    region,
    regionPublic: region ? myRegion?.isPublic === true : false,
  };
}

function formsEqual(a: FormValues, b: FormValues): boolean {
  return (
    a.nickname.trim() === b.nickname.trim() &&
    a.schoolLevel === b.schoolLevel &&
    a.subject.trim() === b.subject.trim() &&
    (normalizeBio(a.bio) ?? "") === (normalizeBio(b.bio) ?? "") &&
    [...a.interests].sort().join("|") === [...b.interests].sort().join("|") &&
    a.region === b.region &&
    (a.region ? a.regionPublic : false) === (b.region ? b.regionPublic : false)
  );
}

const LEAVE_CONFIRM = "저장하지 않은 변경사항이 있습니다. 저장하지 않고 이동할까요?";

export default function ProfileSetupPage() {
  const router = useRouter();
  const avatarClient = useMemo(() => createClient(), []);
  const fileInput = useRef<HTMLInputElement>(null);
  const saveLock = useRef(false);

  const [userId, setUserId] = useState<string | null>(null);
  const [nickname, setNickname] = useState("");
  const [schoolLevel, setSchoolLevel] =
    useState<SchoolLevel>("middle");
  const [subject, setSubject] = useState("");
  const [nicknameStatus, setNicknameStatus] = useState<NicknameStatus | null>(null);
  const [regionAvailable, setRegionAvailable] = useState(false);
  const [region, setRegion] = useState("");
  const [regionPublic, setRegionPublic] = useState(false);
  // STEP 51-2: 프로필 사진·한 줄 자기소개·관심 교과(SQL 미적용이면 항목 자체를 숨김)
  const [extrasAvailable, setExtrasAvailable] = useState(false);
  const [bio, setBio] = useState("");
  const [interests, setInterests] = useState<InterestSubject[]>([]);
  const [hasAvatar, setHasAvatar] = useState(false);
  const [avatarVersion, setAvatarVersion] = useState<string | null>(null);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [avatarMessage, setAvatarMessage] = useState("");
  const [avatarError, setAvatarError] = useState("");

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [notice, setNotice] = useState("");
  // 서버에 저장된 값 기준의 스냅샷(미저장 변경 판단용)과, 로드 시점의 DB 기준 최초 설정 완료 여부
  const [baseline, setBaseline] = useState<FormValues | null>(null);
  const [profileComplete, setProfileComplete] = useState(false);

  const current: FormValues = {
    nickname,
    schoolLevel,
    subject,
    bio,
    interests,
    region,
    regionPublic,
  };
  const dirty = baseline !== null && !formsEqual(current, baseline);

  useEffect(() => {
    if (!dirty || saving) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, saving]);

  useEffect(() => {
    let active = true;

    async function loadProfile() {
      const supabase = createClient();

      const { data: authData, error: authError } =
        await supabase.auth.getUser();

      if (!active) return;

      if (authError || !authData.user) {
        router.replace("/auth");
        return;
      }

      setUserId(authData.user.id);

      const { data, error } = await supabase
        .from("profiles")
        .select("nickname, school_level, subject")
        .eq("id", authData.user.id)
        .single();

      if (!active) return;

      if (error) {
        setErrorMessage(error.message);
      } else if (data) {
        setNickname(data.nickname ?? "");
        setSchoolLevel(
          data.school_level === "high" ? "high" : "middle"
        );
        setSubject(data.subject ?? "");
      }

      // 닉네임·지역 정책 조회 실패(SQL 미적용 등)는 편집 자체를 막지 않고 해당 항목만 생략한다.
      const [status, myRegion, myExtras] = await Promise.all([
        fetchNicknameStatus(supabase),
        fetchMyRegion(supabase),
        fetchMyExtras(supabase),
      ]);
      if (!active) return;
      setNicknameStatus(status);
      if (myRegion) {
        setRegionAvailable(true);
        setRegion(myRegion.region ?? "");
        setRegionPublic(myRegion.region ? myRegion.isPublic : false);
      }
      if (myExtras) {
        setExtrasAvailable(true);
        setBio(myExtras.bio ?? "");
        setInterests(myExtras.interestSubjects);
        setHasAvatar(myExtras.hasAvatar);
        setAvatarVersion(myExtras.avatarVersion);
      }

      setProfileComplete(!error && isRequiredProfileDone(data));
      setBaseline(buildForm(error ? null : data, myRegion, myExtras));
      setLoading(false);
    }

    loadProfile();

    return () => {
      active = false;
    };
  }, [router]);

  function applyForm(form: FormValues) {
    setNickname(form.nickname);
    setSchoolLevel(form.schoolLevel);
    setSubject(form.subject);
    setBio(form.bio);
    setInterests(form.interests);
    setRegion(form.region);
    setRegionPublic(form.regionPublic);
    setBaseline(form);
  }

  // 저장 성공 후 서버 저장값을 다시 읽어 화면·미저장 기준과 맞춘다. 일부라도 읽기에 실패하면 방금 저장한 값을 그대로 쓴다.
  async function syncFromServer(supabase: ReturnType<typeof createClient>, uid: string) {
    const [profileResult, status, myRegion, myExtras] = await Promise.all([
      supabase.from("profiles").select("nickname, school_level, subject").eq("id", uid).single(),
      fetchNicknameStatus(supabase),
      fetchMyRegion(supabase),
      fetchMyExtras(supabase),
    ]);
    if (status) setNicknameStatus(status);
    if (profileResult.error || !profileResult.data) return;
    if ((regionAvailable && !myRegion) || (extrasAvailable && !myExtras)) return;
    applyForm(buildForm(profileResult.data, myRegion, myExtras));
  }

  function confirmLeave() {
    return !dirty || window.confirm(LEAVE_CONFIRM);
  }

  function handleCancel() {
    if (!userId) {
      setErrorMessage("로그인 정보를 확인하지 못해 내 프로필로 이동할 수 없습니다. 다시 로그인해 주세요.");
      return;
    }
    if (!confirmLeave()) return;
    router.push(`/profile/${userId}`);
  }

  async function handleSave(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (saveLock.current || saving || !userId) return;

    setErrorMessage("");
    setNotice("");

    const cleanNickname = nickname.trim();
    const cleanSubject = subject.trim();

    if (cleanNickname.length < 2 || cleanNickname.length > 15) {
      setErrorMessage("닉네임은 2~15자로 입력해 주세요.");
      return;
    }

    if (!cleanSubject || cleanSubject.length > 30) {
      setErrorMessage("담당 교과는 1~30자로 입력해 주세요.");
      return;
    }

    const cleanBio = normalizeBio(bio);
    const bioError = extrasAvailable ? validateBio(cleanBio) : null;
    if (bioError) {
      setErrorMessage(bioError);
      return;
    }

    saveLock.current = true;
    setSaving(true);
    let navigated = false;

    try {
      const supabase = createClient();

      const { data: authData, error: authError } =
        await supabase.auth.getUser();

      if (authError || !authData.user ||
          authData.user.id !== userId) {
        throw new Error("로그인이 필요합니다.");
      }

      const { data, error } = await supabase
        .from("profiles")
        .update({
          nickname: cleanNickname,
          school_level: schoolLevel,
          subject: cleanSubject,
        })
        .eq("id", authData.user.id)
        .select("id")
        .single();

      if (error) {
        const nicknameError = describeNicknameError(error);
        if (nicknameError) throw new Error(nicknameError);
        throw error;
      }

      if (!data) {
        throw new Error("프로필 저장 결과를 확인할 수 없습니다.");
      }

      // 이후 단계가 실패해 재시도하더라도 같은 닉네임은 변경으로 취급되지 않아 60일 제한에 걸리지 않는다.
      setBaseline((base) =>
        base && { ...base, nickname: cleanNickname, schoolLevel, subject: cleanSubject }
      );
      if (cleanNickname !== (baseline?.nickname ?? "").trim()) {
        const status = await fetchNicknameStatus(supabase);
        if (status) setNicknameStatus(status);
      }

      if (extrasAvailable) {
        try {
          await saveMyExtras(supabase, cleanBio, interests);
          setBaseline((base) => base && { ...base, bio: cleanBio ?? "", interests });
        } catch (extrasError) {
          throw new Error(
            describeExtrasError(extrasError as { message?: string }) ??
              "프로필은 저장되었지만 자기소개·관심 교과를 저장하지 못했습니다. 다시 시도해 주세요."
          );
        }
      }

      if (regionAvailable) {
        const cleanRegion = isProfileRegion(region) ? region : null;
        try {
          await saveMyRegion(supabase, cleanRegion, regionPublic);
          setBaseline((base) =>
            base && { ...base, region: cleanRegion ?? "", regionPublic: cleanRegion ? regionPublic : false }
          );
        } catch {
          throw new Error("프로필은 저장되었지만 지역 설정을 저장하지 못했습니다. 다시 시도해 주세요.");
        }
      }

      if (!profileComplete) {
        // 최초 설정: 필수 정보와 선택 항목 저장이 모두 성공한 뒤에만 홈으로 이동한다(실패하면 위에서 throw).
        navigated = true;
        router.replace("/");
        return;
      }

      // 기존 회원 수정: 화면에 머물며 저장값과 입력값을 서버 기준으로 맞춘다.
      applyForm({
        nickname: cleanNickname,
        schoolLevel,
        subject: cleanSubject,
        bio: cleanBio ?? "",
        interests,
        region: isProfileRegion(region) ? region : "",
        regionPublic: isProfileRegion(region) ? regionPublic : false,
      });
      setNotice("변경사항이 저장되었습니다.");
      try {
        await syncFromServer(supabase, authData.user.id);
      } catch {
        // 저장은 이미 성공했으므로 재조회 실패는 안내만 유지한다.
      }
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "프로필 저장에 실패했습니다."
      );
    } finally {
      // 최초 설정 성공 시에는 이동이 끝날 때까지 저장 버튼을 잠가 둔다.
      if (!navigated) {
        saveLock.current = false;
        setSaving(false);
      }
    }
  }

  async function handleAvatarSelected(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || avatarBusy) return;
    setAvatarMessage("");
    setAvatarError("");
    setAvatarBusy(true);
    try {
      await uploadMyAvatar(avatarClient, file);
      invalidateAuthorAvatar();
      const fresh = await fetchMyExtras(avatarClient);
      setHasAvatar(fresh?.hasAvatar ?? true);
      setAvatarVersion(fresh?.avatarVersion ?? String(Date.now()));
      setAvatarMessage("프로필 사진을 저장했습니다.");
    } catch (error) {
      setAvatarError(error instanceof Error ? error.message : "프로필 사진을 올리지 못했습니다.");
    } finally {
      setAvatarBusy(false);
    }
  }

  async function handleAvatarDelete() {
    if (avatarBusy || !hasAvatar) return;
    if (!window.confirm("프로필 사진을 삭제할까요? 삭제하면 기본 아바타가 표시됩니다.")) return;
    setAvatarMessage("");
    setAvatarError("");
    setAvatarBusy(true);
    try {
      await deleteMyAvatar(avatarClient);
      invalidateAuthorAvatar();
      setHasAvatar(false);
      setAvatarVersion(null);
      setAvatarMessage("프로필 사진을 삭제했습니다.");
    } catch (error) {
      setAvatarError(error instanceof Error ? error.message : "프로필 사진을 삭제하지 못했습니다.");
    } finally {
      setAvatarBusy(false);
    }
  }

  function toggleInterest(name: InterestSubject) {
    setInterests((current) => {
      if (current.includes(name)) return current.filter((item) => item !== name);
      return current.length >= MAX_INTEREST_SUBJECTS ? current : [...current, name];
    });
  }

  if (loading) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-gray-50">
        <p className="text-gray-500">
          회원 정보를 불러오는 중입니다...
        </p>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-gray-50 px-4 py-12">
      <div className="mx-auto max-w-lg rounded-2xl bg-white p-8 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Link
            href="/"
            onClick={(e) => {
              if (!confirmLeave()) e.preventDefault();
            }}
            className="text-sm font-semibold text-blue-600"
          >
            ← {BRAND_NAME} 홈
          </Link>
          {profileComplete && (
            userId ? (
              <Link
                href={`/profile/${userId}`}
                onClick={(e) => {
                  if (!confirmLeave()) e.preventDefault();
                }}
                className="inline-flex min-h-11 items-center rounded-full border border-blue-200 px-4 text-sm font-semibold text-blue-600 hover:bg-blue-50"
              >
                내 프로필 보기
              </Link>
            ) : (
              <span className="text-xs text-gray-400">로그인 정보를 확인할 수 없습니다.</span>
            )
          )}
        </div>

        <h1 className="mt-6 text-2xl font-bold text-gray-900">
          {profileComplete ? "프로필 편집" : "프로필 설정"}
        </h1>

        <p className="mt-3 text-sm leading-6 text-gray-500">
          다른 회원들에게 표시될 정보를 설정해 주세요.
          실명은 공개하지 않습니다.
          닉네임·학교급·담당 교과는 현재 저장 구조상 필수이며(신규 프로필 구조는 후속 단계에서 정비), 프로필 사진·한 줄 자기소개·관심 교과·지역은 선택 항목입니다.
        </p>

        <form onSubmit={handleSave} className="mt-8 space-y-6">
          {extrasAvailable && userId && (
            <div>
              <p className="mb-2 block text-sm font-semibold text-gray-800">프로필 사진 (선택)</p>
              <div className="flex items-center gap-4">
                <ProfileAvatar
                  supabase={avatarClient}
                  userId={userId}
                  hasAvatar={hasAvatar}
                  version={avatarVersion}
                  label="내 프로필 사진"
                  className="h-20 w-20"
                />
                <div className="flex flex-wrap gap-2">
                  <input
                    ref={fileInput}
                    id="avatarFile"
                    type="file"
                    accept={AVATAR_ACCEPT}
                    className="sr-only"
                    onChange={handleAvatarSelected}
                  />
                  <button
                    type="button"
                    disabled={avatarBusy}
                    onClick={() => fileInput.current?.click()}
                    className="min-h-11 rounded-xl border border-blue-600 px-4 text-sm font-semibold text-blue-600 hover:bg-blue-50 disabled:opacity-50"
                  >
                    {avatarBusy ? "처리 중..." : hasAvatar ? "사진 변경" : "사진 올리기"}
                  </button>
                  {hasAvatar && (
                    <button
                      type="button"
                      disabled={avatarBusy}
                      onClick={handleAvatarDelete}
                      className="min-h-11 rounded-xl border border-gray-200 px-4 text-sm font-semibold text-gray-600 hover:bg-gray-50 disabled:opacity-50"
                    >
                      사진 삭제
                    </button>
                  )}
                </div>
              </div>
              <p className="mt-2 text-xs text-gray-400">
                JPG·PNG·WEBP, 2MB 이하. 권한이 있는 회원의 프로필 상세 화면에만 표시되며, 사진에 포함된 촬영 위치 등 정보는 저장 시 제거됩니다. 사진은 선택 즉시 저장됩니다.
              </p>
              {avatarMessage && (
                <p role="status" className="mt-1 text-xs text-green-700">{avatarMessage}</p>
              )}
              {avatarError && (
                <p role="alert" className="mt-1 text-xs text-red-600">{avatarError}</p>
              )}
            </div>
          )}

          <div>
            <label
              htmlFor="nickname"
              className="mb-2 block text-sm font-semibold text-gray-800"
            >
              닉네임
            </label>
            <input
              id="nickname"
              type="text"
              required
              minLength={2}
              maxLength={15}
              value={nickname}
              disabled={nicknameStatus !== null && !nicknameStatus.canChange}
              onChange={(e) => setNickname(e.target.value)}
              placeholder="예: 수학하는쌤"
              className="w-full rounded-xl border border-gray-200 px-4 py-3 text-gray-900 outline-none focus:border-blue-500 disabled:bg-gray-100 disabled:text-gray-500"
            />
            <p className="mt-2 text-xs text-gray-400">
              2~15자 · 대소문자 구분 없이 다른 회원과 중복 불가 · 변경 후 60일 동안 다시 바꿀 수 없습니다.
            </p>
            {nicknameStatus && !nicknameStatus.canChange && nicknameStatus.nextChangeAt && (
              <p className="mt-1 text-xs font-semibold text-amber-700">
                {formatKoreanDate(nicknameStatus.nextChangeAt)}부터 닉네임을 변경할 수 있습니다.
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor="schoolLevel"
              className="mb-2 block text-sm font-semibold text-gray-800"
            >
              학교급
            </label>
            <select
              id="schoolLevel"
              value={schoolLevel}
              onChange={(e) =>
                setSchoolLevel(e.target.value as SchoolLevel)
              }
              className="w-full rounded-xl border border-gray-200 px-4 py-3 text-gray-900"
            >
              <option value="middle">중학교</option>
              <option value="high">고등학교</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="subject"
              className="mb-2 block text-sm font-semibold text-gray-800"
            >
              담당 교과
            </label>
            <input
              id="subject"
              type="text"
              required
              maxLength={30}
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="예: 수학"
              className="w-full rounded-xl border border-gray-200 px-4 py-3 text-gray-900 outline-none focus:border-blue-500"
            />
          </div>

          {extrasAvailable && (
            <div>
              <label
                htmlFor="bio"
                className="mb-2 block text-sm font-semibold text-gray-800"
              >
                한 줄 자기소개 (선택)
              </label>
              <input
                id="bio"
                type="text"
                maxLength={BIO_MAX_LENGTH}
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                placeholder="예: 창원 지역 소식을 함께 나누고 싶습니다"
                className="w-full rounded-xl border border-gray-200 px-4 py-3 text-gray-900 outline-none focus:border-blue-500"
              />
              <p className="mt-2 text-xs text-gray-400">
                {Array.from(bio).length}/{BIO_MAX_LENGTH}자 · 일반 텍스트로만 표시되며 권한이 있는 회원의 프로필 상세 화면에 공개됩니다.
              </p>
            </div>
          )}

          {extrasAvailable && (
            <fieldset>
              <legend className="mb-2 block text-sm font-semibold text-gray-800">
                관심 교과 (선택, 최대 {MAX_INTEREST_SUBJECTS}개)
              </legend>
              <div className="flex flex-wrap gap-2">
                {INTEREST_SUBJECTS.map((name) => {
                  const selected = interests.includes(name);
                  const locked = !selected && interests.length >= MAX_INTEREST_SUBJECTS;
                  return (
                    <label
                      key={name}
                      className={`inline-flex min-h-10 cursor-pointer items-center rounded-full border px-3.5 text-sm has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-blue-600 ${
                        selected
                          ? "border-blue-600 bg-blue-50 font-semibold text-blue-700"
                          : locked
                            ? "cursor-not-allowed border-gray-100 text-gray-300"
                            : "border-gray-200 text-gray-600 hover:bg-gray-50"
                      }`}
                    >
                      <input
                        type="checkbox"
                        className="sr-only"
                        checked={selected}
                        disabled={locked}
                        onChange={() => toggleInterest(name)}
                      />
                      {name}
                    </label>
                  );
                })}
              </div>
              <p className="mt-2 text-xs text-gray-400">
                담당 교과와는 별개이며, 선택한 관심 교과는 권한이 있는 회원의 프로필 상세 화면에 공개됩니다. 선택하지 않아도 됩니다.
              </p>
            </fieldset>
          )}

          {regionAvailable && (
            <div>
              <label
                htmlFor="region"
                className="mb-2 block text-sm font-semibold text-gray-800"
              >
                지역 (선택)
              </label>
              <select
                id="region"
                value={region}
                onChange={(e) => {
                  setRegion(e.target.value);
                  if (!e.target.value) setRegionPublic(false);
                }}
                className="w-full rounded-xl border border-gray-200 px-4 py-3 text-gray-900"
              >
                <option value="">선택 안 함</option>
                {PROFILE_REGIONS.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
              <label className="mt-3 flex items-center gap-2 text-sm text-gray-700">
                <input
                  type="checkbox"
                  checked={regionPublic}
                  disabled={!region}
                  onChange={(e) => setRegionPublic(e.target.checked)}
                />
                다른 회원의 내 프로필 화면에 지역 공개
              </label>
              <p className="mt-2 text-xs text-gray-400">
                공개하지 않으면 지역은 본인에게만 보이며, 프로필 상세 화면 외에는 어디에도 표시되지 않습니다.
              </p>
            </div>
          )}

          <div className="rounded-xl bg-blue-50 p-4">
            <p className="font-semibold text-blue-800">
              서비스 이용 권한은 별도로 관리됩니다.
            </p>
            <p className="mt-2 text-sm leading-6 text-blue-700">
              프로필을 저장하더라도 이용 권한이 자동으로
              부여되지는 않습니다.
            </p>
          </div>

          {errorMessage && (
            <p role="alert" className="text-sm text-red-600">
              {errorMessage}
            </p>
          )}

          {notice && !dirty && !errorMessage && (
            <p role="status" className="text-sm font-semibold text-green-700">
              {notice}
            </p>
          )}

          {profileComplete ? (
            <div className="flex gap-3">
              <button
                type="button"
                disabled={saving}
                onClick={handleCancel}
                className="min-h-11 flex-1 rounded-xl border border-gray-200 py-3.5 font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
              >
                취소
              </button>
              <button
                type="submit"
                disabled={saving || !userId}
                className="min-h-11 flex-[2] rounded-xl bg-blue-600 py-3.5 font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {saving ? "저장 중..." : "변경사항 저장"}
              </button>
            </div>
          ) : (
            <button
              type="submit"
              disabled={saving || !userId}
              className="w-full rounded-xl bg-blue-600 py-3.5 font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {saving ? "저장 중..." : "프로필 저장하기"}
            </button>
          )}
        </form>
      </div>
    </main>
  );
}
