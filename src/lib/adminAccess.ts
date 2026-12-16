import type { SupabaseClient } from "@supabase/supabase-js";

// 화면 안내용 관리자 확인. DB 함수 is_admin() 결과(현재 로그인 세션 기준)만 쓰며, 오류·미설정은 모두 false(fail closed)다.
// 실제 관리자 권한은 DB(RLS·RPC)가 auth.uid() 로 다시 검사한다. 최고 관리자 전용 기능은 isSuperAdmin 을 쓴다.
export async function checkIsAdmin(supabase: SupabaseClient): Promise<boolean> {
  try {
    const { data, error } = await supabase.rpc("is_admin");
    return !error && data === true;
  } catch {
    return false;
  }
}

export async function checkIsSuperAdmin(supabase: SupabaseClient): Promise<boolean> {
  try {
    const { data, error } = await supabase.rpc("is_super_admin");
    return !error && data === true;
  } catch {
    return false;
  }
}
