/**
 * The §8 envelope, unwrapped once.
 *
 * Every route answers with `{ data }` or `{ error: { code, message } }`
 * (CLAUDE.md), and every screen needs the same three things out of that: the
 * data, or the server's message — which is written for the person at the table,
 * so it is shown as it arrives — or a sentence of our own for a request that
 * never reached the server at all.
 *
 * A screen never sees a status code. It catches an `ApiError` and shows
 * `message`, which is always something a banker can act on.
 */

export class ApiError extends Error {
  /** The §8 code, or `unreachable` when the request never got there. */
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.code = code;
  }
}

/** Shown when the request itself failed, so there is no server message to show. */
const UNREACHABLE = "The app could not reach the server. Check the connection and try again.";

/** Shown when the server answered with something that was not the §8 envelope. */
const UNREADABLE = "The server sent something the app did not understand. Nothing was saved.";

/**
 * Calls one of §8's routes and returns its `data`.
 *
 * `init.body` is stringified here, so a caller passes an object and does not
 * have to remember the header. The caller still owns the method and the path.
 */
export async function callApi<T>(path: string, init?: Omit<RequestInit, "body"> & { body?: unknown }): Promise<T> {
  const { body, ...rest } = init ?? {};

  let response: Response;
  try {
    response = await fetch(path, {
      ...rest,
      headers: { "Content-Type": "application/json", ...rest.headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError("unreachable", UNREACHABLE);
  }

  // 204 has no body, and an error can arrive as HTML from the platform rather
  // than as the §8 envelope. Neither is a reason to throw something unreadable.
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const error = (payload as { error?: { code?: string; message?: string } } | null)?.error;
    // `unexpected_status` is not a §8 code and is never shown: it is the label
    // for a response that did not carry the envelope at all, which is the one
    // case where there is no server message to pass on.
    throw new ApiError(error?.code ?? "unexpected_status", error?.message ?? UNREADABLE);
  }

  if (payload === null) return undefined as T;

  const data = (payload as { data?: T }).data;
  if (data === undefined) throw new ApiError("unreadable", UNREADABLE);

  return data;
}
