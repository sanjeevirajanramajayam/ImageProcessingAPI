import { prisma } from "../lib/prisma";
import { Request, Response } from "express";
import jwt from "jsonwebtoken";
import bcrypt from "bcrypt";
import { validateEmail, validatePassword, sanitizeString } from "../utils/validation";
import { sendError, logError } from "../utils/errorHandler";
import {
  toLoginResponseDto,
  toRegisterResponseDto,
  toUserSummaryDto,
} from "../dtos";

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
  const { username, email, password } = req.body;

  if (!username || !email || !password) {
    return sendError(res, 400, "VALIDATION_ERROR", "Username, email, and password are required");
  }

  const sanitizedUsername = sanitizeString(username);
  if (sanitizedUsername.length < 2) {
    return sendError(res, 400, "VALIDATION_ERROR", "Username must be at least 2 characters");
  }

  // [WHY]: RFC 5321 treats domain names case-insensitively and databases enforce uniqueness on
  //        stored lowercase emails. Checking raw casing before lowercasing on insert allowed
  //        mixed-case duplicates to bypass the 409 check and fail with a 500 constraint error.
  // [HOW]: Trim and lowercase `email` once before validation, duplicate lookup, and insert.
  // [INVARIANTS/WHEN]: All stored and queried user emails are canonically lowercase.
  const normalizedEmail = String(email).trim().toLowerCase();

  if (!validateEmail(normalizedEmail)) {
    return sendError(res, 400, "INVALID_EMAIL", "Please provide a valid email address");
  }

  const passwordError = validatePassword(password);
  if (passwordError) {
    return sendError(res, 400, "WEAK_PASSWORD", passwordError);
  }

  try {
    const existingUser = await prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (existingUser) {
      return sendError(res, 409, "DUPLICATE_EMAIL", "Email already registered");
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const user = await prisma.user.create({
      data: {
        name: sanitizedUsername,
        email: normalizedEmail,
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
    const { email, password } = req.body;

    if (!email || !password) {
      return sendError(res, 400, "VALIDATION_ERROR", "Email and password are required");
    }

    if (!validateEmail(email)) {
      return sendError(res, 400, "INVALID_EMAIL", "Please provide a valid email address");
    }

    const user = await prisma.user.findFirst({
      where: { email: email.toLowerCase() },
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

    await prisma.user.update({
      where: { id: user.id },
      data: { refreshToken: refreshToken },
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
  const cookies = req.cookies;

  if (!cookies.jwt) {
    return res.sendStatus(204);
  }

  const refreshToken = req.cookies.jwt;

  const foundUser = await prisma.user.findFirst({ where: { refreshToken } });

  if (!foundUser) {
    res.clearCookie("jwt", getRefreshCookieOptions());
    return res.sendStatus(204);
  }

  await prisma.user.update({
    where: { email: foundUser.email },
    data: { refreshToken: null },
  });
  res.clearCookie("jwt", getRefreshCookieOptions());

  return res.sendStatus(204);
};
