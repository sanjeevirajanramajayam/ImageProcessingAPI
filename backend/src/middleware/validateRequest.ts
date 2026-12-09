import { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { sendError } from "../utils/errorHandler";

export interface ValidationSchemas<
  TBody = unknown,
  TParams = unknown,
  TQuery = unknown,
> {
  body?: z.ZodType<TBody>;
  params?: z.ZodType<TParams>;
  query?: z.ZodType<TQuery>;
}

export interface ValidatedRequestData<
  TBody = unknown,
  TParams = unknown,
  TQuery = unknown,
> {
  body?: TBody;
  params?: TParams;
  query?: TQuery;
}

function extractFirstValidationError(error: z.ZodError): {
  code: string;
  message: string;
} {
  const firstIssue = error.issues[0];
  const customParams = (
    firstIssue as { params?: { errorCode?: string } } | undefined
  )?.params;

  return {
    code: customParams?.errorCode || "VALIDATION_ERROR",
    message: firstIssue?.message || "Invalid request input",
  };
}

/**
 * Validates `req.body`, `req.params`, and `req.query` against Zod schemas and stores parsed DTOs
 * on `res.locals.validated` (avoiding mutation of Express 5's read-only `req.query` getter).
 */
export function validateRequest<
  TBody = unknown,
  TParams = unknown,
  TQuery = unknown,
>(schemas: ValidationSchemas<TBody, TParams, TQuery>) {
  return (req: Request, res: Response, next: NextFunction) => {
    const validated: ValidatedRequestData<TBody, TParams, TQuery> = {
      ...(res.locals.validated ?? {}),
    };

    if (schemas.params) {
      const result = schemas.params.safeParse(req.params);
      if (!result.success) {
        const { code, message } = extractFirstValidationError(result.error);
        return sendError(res, 400, code, message);
      }
      validated.params = result.data;
    }

    if (schemas.query) {
      const result = schemas.query.safeParse(req.query);
      if (!result.success) {
        const { code, message } = extractFirstValidationError(result.error);
        return sendError(res, 400, code, message);
      }
      validated.query = result.data;
    }

    if (schemas.body) {
      const result = schemas.body.safeParse(req.body ?? {});
      if (!result.success) {
        const { code, message } = extractFirstValidationError(result.error);
        return sendError(res, 400, code, message);
      }
      validated.body = result.data;
    }

    res.locals.validated = validated;
    return next();
  };
}
