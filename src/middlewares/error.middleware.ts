import { Request, Response, NextFunction } from 'express';
import { AppError } from '../utils/helpers';

export const notFoundHandler = (req: Request, res: Response, next: NextFunction) => {
  const error = new AppError(`Route ${req.originalUrl} not found`, 404);
  next(error);
};

export const errorHandler = async (err: Error, req: Request, res: Response, _next: NextFunction) => {
  // Always log the real underlying error in the backend console/logs
  console.error('Error:', {
    method: req.method,
    url: req.originalUrl,
    message: err.message,
    statusCode: err instanceof AppError ? err.statusCode : 500,
    code: err instanceof AppError ? err.code : 'INTERNAL_ERROR',
    stack: err.stack,
  });

  let error = err;

  if (!(err instanceof AppError)) {
    error = new AppError(
      process.env.NODE_ENV === 'development' ? err.message : 'Something went wrong',
      500
    );
  }

  const appError = error as AppError;

  // Send error response
  res.status(appError.statusCode).json({
    success: false,
    error: {
      code: appError.code || 'INTERNAL_ERROR',
      message: appError.message,
      details: appError.details || undefined,
    },
  });
};
