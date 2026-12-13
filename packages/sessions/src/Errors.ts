/**
 * What a session operation refuses with, as a closed set a controller maps to a status.
 *
 * Operations return their result and throw one of these, rather than returning an error value as the model calls do: the
 * caller of an operation is a controller, which already turns an exception into a response, and a refusal here is the
 * caller's mistake or a state it cannot act on, not a model that failed.
 *
 * | Error | Means | Usual status |
 * |---|---|---|
 * | `SessionNotFound` | no such session, turn or message for this caller. A session that is someone else's is the same | 404 |
 * | `SessionForbidden` | the caller may not do this, though they can see it | 403 |
 * | `SessionConflict` | the session is in a state that refuses this, or the caller's view is out of date | 409 |
 * | `SessionRefused` | the input does not make sense for the session: an unknown type, a branch from a turn that is not there | 422 |
 *
 * `code` is a short, stable word a client can switch on; `message` is for a person; `detail`, when there is one, is what
 * a client needs to act on the refusal (`memory_superseded` names the fact that stands now).
 */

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
