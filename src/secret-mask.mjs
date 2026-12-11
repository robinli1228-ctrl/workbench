/**
 * Long random-looking strings (tokens, keys, passwords) in a command or message are replaced before indexing, and in a quiet
 * turn's command line. Kept apart from the history index so a Worker can use it without loading the index and its
 * dictionaries.
 */
export function maskSecrets(text) {
  return String(text || '')
    .replace(/(authorization:?\s*(?:bearer|basic|token)?\s*)[^\s'"]+/gi, '$1***')
    .replace(/\beyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]{6,}/g, '***')
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/gi, '$1***@')
    .replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}|\b(?:ghp|gho|ghs|ghu|github_pat|glpat|xox[abpr])[-_][A-Za-z0-9_-]{10,}|\btk_[A-Za-z0-9]{20,}|\bAKIA[A-Z0-9]{12,}/g, '***')
    .replace(/((?:password|passwd|secret|token|api[_-]?key|access[_-]?key)["']?\s*[=:]\s*["']?)[^\s'",}]+/gi, '$1***')
    .replace(/(\b(?:mysql|mysqldump|mariadb)\b[^\n]*?\s-p)(?!\s)(\S+)/g, '$1***')
    .replace(/(\bsshpass\s+-p\s*)\S+/g, '$1***')
    // Generic: 24+ characters mixing upper case, lower case and digits (not hex ids, UUIDs, commit SHAs or branch names).
    // A path (it starts with / ~ . or has a plain lower-case part) is kept; a key with slashes (AWS) has only mixed-case parts.
    .replace(/(?<![\w/.~-])(?![/~.])(?=[A-Za-z0-9_+/=-]*\d)(?=[A-Za-z0-9_+/=-]*[a-z])(?=[A-Za-z0-9_+/=-]*[A-Z])[A-Za-z0-9_+/=-]{24,}(?![\w.-])/g,
      value => value.includes('/') && value.split('/').some(part => /^[a-z0-9_-]+$/.test(part)) ? value : '***');
}
