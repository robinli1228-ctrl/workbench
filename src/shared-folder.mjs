/**
 * Several projects can be bound to one working folder on a device (a group chat branched into a new project that keeps the
 * same folder). There they are one group of writers: the one-writer-at-a-time rule, a terminal takeover and the "who else is
 * working here" note cover every project of the group, not just one. The project created first owns the folder: only it
 * turns on file sync for it, and a Sessions-page session working inside it gets that project's notes.
 */

/** The projects bound to the same folder as `projectId` on `nodeId`, `projectId` first; just `[projectId]` when unshared. */
export function folderProjectIds(db, projectId, nodeId) {
  const root = projectId && nodeId ? db.get('workspaces', `${projectId}:${nodeId}`)?.localRoot : null;
  if (typeof root !== 'string' || !root) return projectId ? [projectId] : [];
  // Scheduling asks this for every ready task and command: one indexed read of the bindings at that folder, not all of them.
  const ids = typeof db.db?.prepare === 'function'
    ? (db.sharedFolderStatement ??= db.db.prepare("SELECT json_extract(data,'$.projectId') AS projectId FROM records WHERE kind='workspaces' AND json_extract(data,'$.nodeId')=? AND json_extract(data,'$.localRoot')=?")).all(nodeId, root).map(row => row.projectId)
    : db.list('workspaces').filter(w => w.nodeId === nodeId && w.localRoot === root).map(w => w.projectId);
  return [projectId, ...new Set(ids.filter(id => id && id !== projectId))];
}

/** The owner among projects that share a folder: the one created first (then the smaller id), or null for none. */
export function folderOwner(db, projectIds) {
  const projects = projectIds.map(id => db.get('projects', id)).filter(Boolean);
  projects.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || String(a.id).localeCompare(String(b.id)));
  return projects[0]?.id || null;
}

/**
 * Every project and repository binding on a device, as the Worker uses them to tell which project a session's folder
 * belongs to; a folder shared by several projects is listed once, for its owner, so it does not look ambiguous, naming the
 * group (`sharedWith`) so a session of another project of the group still matches it.
 */
export function ownerBindings(db, nodeId) {
  const all = [...db.list('workspaces'), ...db.list('repositoryWorkspaces')].filter(w => w.nodeId === nodeId).map(w => ({ projectId: w.projectId, localRoot: w.localRoot }));
  const byRoot = new Map();
  for (const binding of all) byRoot.set(binding.localRoot, [...(byRoot.get(binding.localRoot) || []), binding]);
  return [...byRoot.values()].flatMap(list => {
    const ids = [...new Set(list.map(b => b.projectId))];
    if (ids.length < 2) return list;
    const owner = folderOwner(db, ids);
    return list.filter(b => b.projectId === owner).slice(0, 1).map(b => ({ ...b, sharedWith: ids }));
  });
}
