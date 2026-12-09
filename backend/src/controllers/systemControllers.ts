import { Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { HealthStatusResponseDto, toUserStatsResponseDto } from "../dtos";

export const getHealthStatus = async (req: Request, res: Response) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    const healthDto: HealthStatusResponseDto = {
      status: "healthy",
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
    };
    return res.status(200).json(healthDto);
  } catch (error) {
    const unhealthyDto: HealthStatusResponseDto = {
      status: "unhealthy",
      error: "Database connection failed",
      timestamp: new Date().toISOString(),
    };
    return res.status(503).json(unhealthyDto);
  }
};

export const getUserStats = async (req: Request, res: Response) => {
  try {
    if (!req.user) {
      return res.status(401).json({
        error: "UNAUTHORIZED",
        code: "NO_AUTH",
        message: "Authentication required",
      });
    }

    const foundUser = await prisma.user.findUnique({
      where: { id: req.user.id },
      select: { id: true, name: true, email: true },
    });

    if (!foundUser) {
      return res.status(404).json({
        error: "NOT_FOUND",
        code: "USER_NOT_FOUND",
        message: "User not found",
      });
    }

    const totalImages = await prisma.images.count({
      where: { user_id: req.user.id },
    });

    return res.status(200).json(toUserStatsResponseDto(foundUser, totalImages));
  } catch (error) {
    console.error("Stats error:", error);
    return res.status(500).json({
      error: "INTERNAL_ERROR",
      code: "STATS_ERROR",
      message: "Failed to retrieve stats",
    });
  }
};
