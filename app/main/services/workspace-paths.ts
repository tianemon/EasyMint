// Only the desktop host can provide additional roots. Workers receive a policy snapshot.
export interface WorkspaceGrant { id: string; cwd: string }
let lookup: (cwd: string) => WorkspaceGrant[] = () => [];
export function setWorkspaceLookup(provider: typeof lookup) { lookup = provider; }
export function workspaceGrants(cwd: string) { return cwd ? lookup(cwd) : []; }
export function workspacePaths(cwd: string) { return workspaceGrants(cwd).map(grant => grant.cwd); }
