import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // 로컬 Supabase 용 실행(dev:local)은 기본 dev 서버와 빌드 산출물·잠금이 겹치지 않도록 별도 폴더를 쓴다.
  distDir: process.env.NEXT_PUBLIC_APP_ENV === "local" ? ".next-local" : ".next",
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
