/**
 * Request DTO accepted by `POST /register`.
 */
export interface RegisterRequestDto {
  username: string;
  email: string;
  password: string;
}

/**
 * Request DTO accepted by `POST /login`.
 */
export interface LoginRequestDto {
  email: string;
  password: string;
}

/**
 * Public user representation omitting sensitive fields (`password`, `refreshToken`).
 */
export interface UserSummaryDto {
  id: number;
  name: string;
  email: string;
}

/**
 * Response DTO returned by `POST /register`.
 */
export interface RegisterResponseDto extends UserSummaryDto {
  message: string;
}

/**
 * Response DTO returned by `POST /login`.
 */
export interface LoginResponseDto {
  accessToken: string;
  user: UserSummaryDto;
  message: string;
}

export interface UserEntityShape {
  id: number;
  name: string;
  email: string;
}

/**
 * Maps a persisted user record to a safe `UserSummaryDto`.
 */
export function toUserSummaryDto(user: UserEntityShape): UserSummaryDto {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
  };
}

/**
 * Maps a newly created user record to `RegisterResponseDto`.
 */
export function toRegisterResponseDto(
  user: UserEntityShape,
  message = "Registration successful",
): RegisterResponseDto {
  return {
    ...toUserSummaryDto(user),
    message,
  };
}

/**
 * Maps an authenticated user and issued access token to `LoginResponseDto`.
 */
export function toLoginResponseDto(
  user: UserEntityShape,
  accessToken: string,
  message = "Login successful",
): LoginResponseDto {
  return {
    accessToken,
    user: toUserSummaryDto(user),
    message,
  };
}
