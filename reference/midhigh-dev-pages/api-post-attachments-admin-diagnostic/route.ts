import { NextRequest, NextResponse } from "next/server";

import { createStorageAdminClient } from "@/lib/supabase/storage-admin";

// Development-only: delete this diagnostic route after testing.

export async function GET(request: NextRequest) {

  if (process.env.NODE_ENV !== "development" || request.nextUrl.hostname !== "localhost") {

    return NextResponse.json({ ok: false }, { status: 404 });

  }

  try {

    const admin = createStorageAdminClient();

    const { error: authError } = await admin.auth.admin.listUsers({ page: 1, perPage: 1 });

    const { error: storageError } = await admin.storage.listBuckets();

    return NextResponse.json({

      ok: !authError && !storageError,

      adminAuth: authError ? "failed" : "passed",

      adminAuthStatus: authError?.status ?? null,

      storageAccess: storageError ? "failed" : "passed",

      storageStatus: storageError ? ("status" in storageError ? storageError.status : null) : null,

    }, { headers: { "Cache-Control": "no-store" } });

  } catch {

    return NextResponse.json({ ok: false, reason: "server_configuration_error" }, { status: 500 });

  }

}