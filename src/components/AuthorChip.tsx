import AuthorAvatar from "@/components/AuthorAvatar";
import MemberHonorBadge from "@/components/MemberHonorBadge";
import MemberLevelBadge from "@/components/MemberLevelBadge";

// 공개 프로필 링크(<Link href="/profile/ID">) 안에 넣는 작성자 표시(사진 + 닉네임). 링크·버튼을 중첩하지 않는다.
export default function AuthorChip({ userId, name, avatarClassName }: { userId: string; name: string; avatarClassName?: string }) {
  return (
    <span className="inline-flex min-h-9 items-center gap-2">
      <AuthorAvatar userId={userId} className={avatarClassName} />
      <span>{name}</span>
      <MemberLevelBadge userId={userId} />
      <MemberHonorBadge userId={userId} />
    </span>
  );
}
