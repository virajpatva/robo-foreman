/** Minimal parser for measurement-test/repo.yaml (list of maps under repos:). */

export function parseRepoYaml(text) {
  const repos = [];
  let current = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trimEnd();
    if (!line.trim()) continue;
    const item = line.match(/^\s*-\s+name:\s*(.+)$/);
    if (item) {
      if (current) repos.push(current);
      current = { name: unquote(item[1].trim()) };
      continue;
    }
    const kv = line.match(/^\s+(url|issue|note|ref):\s*(.+)$/);
    if (kv && current) {
      const key = kv[1];
      let val = unquote(kv[2].trim());
      if (key === "issue") val = Number(val);
      current[key] = val;
    }
  }
  if (current) repos.push(current);
  return repos;
}

function unquote(s) {
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

export function ownerRepoFromSsh(url) {
  const m =
    url.match(/git@github\.com:([^/]+)\/([^/]+?)(?:\.git)?$/) ||
    url.match(/github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?$/);
  if (!m) throw new Error(`cannot parse owner/repo from url: ${url}`);
  return `${m[1]}/${m[2]}`;
}
