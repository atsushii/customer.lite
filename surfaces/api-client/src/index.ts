// SPDX-License-Identifier: AGPL-3.0-only
export {
  createApiClient,
  type ActionInput,
  type ActionName,
  type ActionOutput,
  type ApiClient,
} from "./client";
export { ApiError, type ClientOptions, type ErrorBody, type ErrorCode } from "./request";
export {
  AuthError,
  createAuthClient,
  type AuthClient,
  type AuthClientOptions,
  type AuthErrorCode,
  type AuthSession,
  type AuthUser,
} from "./auth";
export { API_SCOPES, GRANT_SCOPES_OF_ROLE, SCOPE_PERMISSION_NAMES, type ApiScope } from "./scopes";
