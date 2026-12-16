import { type AccessCodes, useAccessCodes } from "./_codes.ts";
import { Grants } from "./_grants.ts";
import { AccessNotices } from "./_notify.ts";
import { accessDir, hashSecret } from "./_store.ts";

/**
 * Access state of the dev server of a project, shared by the servers of the process (a Vite
 * restart creates the new server before it closes the old one).
 */
export interface AccessState {
  dir: string;
  /** Name of the session cookie (per project: cookies are shared by the ports of a host). */
  cookieName: string;
  grants: Grants;
  codes: AccessCodes;
  notices: AccessNotices;
  release: () => void;
}

const states = new Map<string, AccessState & { refs: number }>();

export function useAccessState(rootDir: string, log: (message: string) => void): AccessState {
  const existing = states.get(rootDir);
  if (existing) {
    existing.refs++;
    return existing;
  }
  const dir = accessDir(rootDir);
  const state = {
    dir,
    cookieName: `dev_session_${hashSecret(rootDir).slice(0, 8)}`,
    grants: new Grants(dir, log),
    codes: useAccessCodes(rootDir),
    notices: new AccessNotices(log),
    refs: 1,
    release: () => {
      if (--state.refs <= 0 && states.get(rootDir) === state) {
        states.delete(rootDir);
        state.grants.close();
      }
    },
  };
  states.set(rootDir, state);
  return state;
}
