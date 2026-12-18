// Supabase Edge Function: 네이버 UserInfo 중계. 설정·배포 절차는 docs/step09-naver-login.md 를 따른다.
// GoTrue 가 네이버 액세스 토큰을 Bearer 로 보내므로 Supabase JWT 검증은 끈다(config.toml 의 [functions.naver-userinfo] verify_jwt = false).
// 대신 토큰 형식·네이버 응답(resultcode, id)을 직접 검증한다. 비밀키는 이 함수에 필요하지 않다.
import { handleUserInfoRequest } from "./userinfo.ts";

declare const Deno: { serve(handler: (request: Request) => Response | Promise<Response>): unknown };

Deno.serve((request) => handleUserInfoRequest(request));
