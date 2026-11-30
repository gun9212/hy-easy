const OFFLINE_MESSAGE = "서버에 연결하지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.";

/** An error whose message is written for the student. Any other message may be the browser's own English text. */
export class UserError extends Error {}

/** The message to show: the error's own only if it was written for the student. */
export function userMessage(error: unknown, fallback: string): string {
  return error instanceof UserError ? error.message : fallback;
}

/** fetch that says in Korean that the server could not be reached. */
export async function sendRequest(path: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(path, init);
  } catch {
    throw new UserError(OFFLINE_MESSAGE);
  }
}
