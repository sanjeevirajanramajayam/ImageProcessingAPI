import { prisma } from "../lib/prisma";
import { Request, Response } from "express";
import jwt from "jsonwebtoken";
import bcrypt from "bcrypt";
import { sendError, logError } from "../utils/errorHandler";
import { hashToken } from "../middleware/verifyJWT";
import { redisClient } from "../config/redisClient";
import {
  LoginRequestDto,
  RegisterRequestDto,
  toLoginResponseDto,
  toRegisterResponseDto,
  toUserSummaryDto,
} from "../dtos";
import { loginSchema, registerSchema } from "../schemas";

const accessSecret = process.env.JWT_ACCESS_TOKEN!;
const refreshSecret = process.env.JWT_REFRESH_TOKEN!;

const REFRESH_COOKIE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function getRefreshCookieOptions() {
  // [WHY]: Setting `httpOnly` blocks XSS script access (RFC 6265), `sameSite: "lax"` mitigates
  //        cross-site request forgery while allowing localhost dev across ports, and `secure`
  //        enforces HTTPS-only transmission in production without breaking local HTTP dev/test.
  // [HOW]: Derive `secure` from NODE_ENV and share identical attributes across login/logout
  //        so clearCookie() matches the cookie attributes set during login.
  // [INVARIANTS/WHEN]: Production cookies always carry `secure: true`; dev/test cookies work over HTTP.
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
  };
}

export const registerUser = async (req: Request, res: Response) => {
  const { username, email, password } =
    (res.locals.validated?.body as RegisterRequestDto | undefined) ??
    registerSchema.parse(req.body ?? {});

  try {
    const existingUser = await prisma.user.findUnique({ where: { email } });
    if (existingUser) {
      return sendError(res, 409, "DUPLICATE_EMAIL", "Email already registered");
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const user = await prisma.user.create({
      data: {
        name: username,
        email,
        password: hashedPassword,
      },
    });

    return res
      .status(201)
      .json(toRegisterResponseDto(user, "Registration successful"));
  } catch (error: any) {
    logError("Registration", error);
    return sendError(res, 500, "REGISTRATION_FAILED", "Failed to create account");
  }
};

export const viewUsers = async (req: Request, res: Response) => {
  const users = await prisma.user.findMany({
    select: {
      id: true,
      name: true,
      email: true,
    },
  });

  return res.status(200).json(users.map(toUserSummaryDto));
};

export const loginUser = async (req: Request, res: Response) => {
  try {
    const { email, password } =
      (res.locals.validated?.body as LoginRequestDto | undefined) ??
      loginSchema.parse(req.body ?? {});

    const user = await prisma.user.findFirst({
      where: { email },
    });

    if (!user) {
      return sendError(res, 401, "AUTH_FAILED", "Invalid email or password");
    }

    const isPasswordValid = await bcrypt.compare(password, user.password);
    if (!isPasswordValid) {
      return sendError(res, 401, "AUTH_FAILED", "Invalid email or password");
    }

    const accessToken = jwt.sign({ id: user.id, email: user.email }, accessSecret, {
      expiresIn: "15m",
    });
    const refreshToken = jwt.sign({ id: user.id, email: user.email }, refreshSecret, {
      expiresIn: "1d",
    });

    await prisma.refreshSession.create({
      data: {
        tokenHash: hashToken(refreshToken),
        userId: user.id,
        expiresAt: new Date(Date.now() + REFRESH_COOKIE_MAX_AGE_MS),
      },
    });

    res.cookie("jwt", refreshToken, {
      ...getRefreshCookieOptions(),
      maxAge: REFRESH_COOKIE_MAX_AGE_MS,
    });

    return res
      .status(200)
      .json(toLoginResponseDto(user, accessToken, "Login successful"));
  } catch (error) {
    logError("Login", error);
    return sendError(res, 500, "LOGIN_ERROR", "Login failed");
  }
};

export const logoutUser = async (req: Request, res: Response) => {
  const authHeader = req.headers["authorization"];
  const accessToken = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;
  if (accessToken) {
    await redisClient.set(`revokedJwt:${hashToken(accessToken)}`, "1", { EX: 900 });
  }

  const cookies = req.cookies;
  if (!cookies?.jwt) {
    return res.sendStatus(204);
  }

  const refreshToken = cookies.jwt;
  await prisma.refreshSession.deleteMany({
    where: { tokenHash: hashToken(refreshToken) },
  });
  res.clearCookie("jwt", getRefreshCookieOptions());

  return res.sendStatus(204);
};
