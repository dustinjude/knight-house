// Every failure a caller can cause (unknown id, wrong time, bad content) is a DirectorError with a code.
export class DirectorError extends Error {
  constructor(code, message, details) {
    super(message ?? code);
    this.name = 'DirectorError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}
