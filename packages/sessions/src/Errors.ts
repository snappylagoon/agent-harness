
export class SessionError extends Error {
  readonly code: string;

  readonly detail: Readonly<Record<string, unknown>> | null;

  constructor(code: string, message: string, detail: Readonly<Record<string, unknown>> | null = null) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.detail = detail === null ? null : { ...detail };
  }
}

export class SessionNotFound extends SessionError {}

export class SessionForbidden extends SessionError {}

export class SessionConflict extends SessionError {}

export class SessionRefused extends SessionError {}
