/** Business error with an HTTP-friendly status and a stable machine code. Framework-free. */
export class DomainError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** Safe, structured extra information for the client (never sensitive values). */
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "DomainError";
  }
}

export const invalidCredentials = () => new DomainError(401, "invalid_credentials", "Invalid credentials.");
export const forbidden = (message = "You do not have permission to do that.") => new DomainError(403, "forbidden", message);
export const notFound = (what = "Resource") => new DomainError(404, "not_found", `${what} not found.`);
