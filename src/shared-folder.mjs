/**
 * Several projects can be bound to one working folder on a device (a group chat branched into a new project that keeps the
 * same folder). There they are one group of writers: the one-writer-at-a-time rule, a terminal takeover and the "who else is
 * working here" note cover every project of the group, not just one. The project created first owns the folder: only it
 * turns on file sync for it, and a Sessions-page session working inside it gets that project's notes.
 */

/** The projects bound to the same folder as `projectId` on `nodeId`, `projectId` first; just `[projectId]` when unshared. */
export function folderProjectIds(db, projectId, nodeId) {
  const root = db.get('workspaces', `${projectId}:${nodeId}`)?.localRoot;
  if (!projectId || !nodeId || typeof root !== 'string' || !root) return projectId ? [projectId] : [];
  const others = db.list('workspaces').filter(w => w.nodeId === nodeId && w.localRoot === root && w.projectId !== projectId).map(w => w.projectId);
  return [projectId, ...new Set(others)];
}

/** The owner among projects that share a folder: the one created first (then the smaller id), or null for none. */
export function folderOwner(db, projectIds) {
  const projects = projectIds.map(id => db.get('projects', id)).filter(Boolean);
  projects.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || String(a.id).localeCompare(String(b.id)));
  return projects[0]?.id || null;
}
