import "server-only";

import { createStorageAdminClient } from "@/lib/supabase/storage-admin";

// STEP 55: DB 트리거가 남긴 Storage 정리 큐(storage_cleanup_queue)를 서버 전용 키로 처리한다.
// 호출자가 경로를 넘기지 않는다. DB 에서 이미 연결이 지워진 항목만 처리하므로 타인의 사용 중인 파일은 지울 수 없다.
// 실패한 항목은 큐에 남아(attempts 증가) 다음 호출에서 다시 시도한다.
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const POST_PREFIX_RE = new RegExp(`^${UUID}/${UUID}/$`);
const COMMENT_PATH_RE = new RegExp(`^${UUID}/${UUID}/${UUID}\\.(jpg|png|webp)$`);

type QueueItem = { id: number | string; bucket: string; object_path: string; is_prefix: boolean };

function isSafeItem(item: QueueItem) {
  if (item.bucket === "post-attachments") return item.is_prefix && POST_PREFIX_RE.test(item.object_path);
  if (item.bucket === "comment-images") return !item.is_prefix && COMMENT_PATH_RE.test(item.object_path);
  return false;
}

export async function processStorageCleanup(limit = 50): Promise<{ done: number; failed: number }> {
  const admin = createStorageAdminClient();
  const { data, error } = await admin.rpc("storage_cleanup_claim", { p_limit: limit });
  if (error || !Array.isArray(data) || data.length === 0) return { done: 0, failed: 0 };

  const done: Array<number | string> = [];
  const failed: Array<number | string> = [];

  for (const item of data as QueueItem[]) {
    if (!isSafeItem(item)) {
      failed.push(item.id);
      continue;
    }
    try {
      const bucket = admin.storage.from(item.bucket);
      let paths = [item.object_path];
      if (item.is_prefix) {
        const folder = item.object_path.replace(/\/$/, "");
        const { data: objects, error: listError } = await bucket.list(folder, { limit: 1000 });
        if (listError) throw listError;
        paths = (objects ?? []).filter((object) => Boolean(object.id)).map((object) => `${folder}/${object.name}`);
      }
      if (paths.length > 0) {
        const { error: removeError } = await bucket.remove(paths);
        if (removeError) throw removeError;
      }
      done.push(item.id);
    } catch {
      failed.push(item.id);
    }
  }

  await admin.rpc("storage_cleanup_finish", { p_done: done, p_failed: failed });
  return { done: done.length, failed: failed.length };
}
