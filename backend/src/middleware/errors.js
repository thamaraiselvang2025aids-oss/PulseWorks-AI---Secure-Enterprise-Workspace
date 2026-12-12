export function notFound(req, res, next) {
  res.status(404);
  next(Object.assign(new Error("Route not found."), { status: 404 }));
}

export function errorHandler(error, req, res, next) {
  if (res.headersSent) {
    return next(error);
  }

  let status = error.status || 500;
  let message = status >= 500 ? "Internal server error." : error.message;

  if (error.code === "CORS_ORIGIN_NOT_ALLOWED") {
    status = 403;
    message = "Origin is not allowed.";
  } else if (error.type === "entity.parse.failed") {
    status = 400;
    message = "Request body must be valid JSON.";
  } else if (error.type === "entity.too.large") {
    status = 413;
    message = "Request body is too large.";
  } else if (error.code === "LIMIT_FILE_SIZE") {
    status = 413;
    message = "Image attachments must be 5 MB or smaller.";
  } else if (["LIMIT_FILE_COUNT", "LIMIT_UNEXPECTED_FILE", "LIMIT_FIELD_COUNT", "LIMIT_PART_COUNT"].includes(error.code)) {
    status = 400;
    message = "Upload one image attachment at a time.";
  } else if (error.name === "ValidationError" || error.name === "CastError") {
    status = 400;
    message = error.message;
  } else if (error.code === 11000) {
    status = 409;
    message = "A user with that email already exists.";
  }

  if (status >= 500) {
    console.error(error);
  }

  res.status(status).json({ error: { message } });
}
