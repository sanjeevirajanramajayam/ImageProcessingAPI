import { Request, Response } from "express";
import { prisma } from "../lib/prisma";
import jwt, { VerifyErrors } from "jsonwebtoken";
import { hashToken } from "../middleware/verifyJWT";

const handleRefreshToken = async (req: Request, res: Response) => {
  const cookies = req.cookies;
  const refreshSecret = process.env.JWT_REFRESH_TOKEN!;
  const accessSecret = process.env.JWT_ACCESS_TOKEN!;

  if (!cookies?.jwt) {
    return res.sendStatus(403);
  }

  const refreshToken = cookies.jwt;
  const session = await prisma.refreshSession.findUnique({
    where: { tokenHash: hashToken(refreshToken) },
    include: { user: true },
  });

  if (!session || session.expiresAt < new Date()) {
    return res.sendStatus(403);
  }

  jwt.verify(refreshToken, refreshSecret, (err: VerifyErrors | null, decoded: any) => {
    if (err || decoded.id !== session.userId) {
      return res.sendStatus(403);
    }
    const accessToken = jwt.sign(
      { id: session.user.id, email: session.user.email },
      accessSecret,
      { expiresIn: "15m" },
    );
    return res.json({ accessToken });
  });
};

export default handleRefreshToken;
