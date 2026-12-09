import { UserEntityShape, UserSummaryDto, toUserSummaryDto } from "./user.dto";

/**
 * Response DTO returned by `GET /system/health`.
 */
export interface HealthStatusResponseDto {
  status: "healthy" | "unhealthy";
  timestamp: string;
  uptime?: number;
  error?: string;
}

/**
 * Response DTO returned by `GET /system/stats`.
 */
export interface UserStatsResponseDto {
  user: UserSummaryDto;
  stats: {
    totalImages: number;
  };
  timestamp: string;
}

/**
 * Maps a user and image count to `UserStatsResponseDto`.
 */
export function toUserStatsResponseDto(
  user: UserEntityShape,
  totalImages: number,
): UserStatsResponseDto {
  return {
    user: toUserSummaryDto(user),
    stats: { totalImages },
    timestamp: new Date().toISOString(),
  };
}
