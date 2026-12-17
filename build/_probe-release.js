const fs = require('fs');
const path = require('path');
(async () => {
  const { token, owner, repo } = JSON.parse(
    fs.readFileSync(path.join(__dirname, 'updater-token.local.json'), 'utf8')
  );
  const h = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  const base = `https://api.github.com/repos/${owner}/${repo}`;
  const [repoRes, relRes] = await Promise.all([
    fetch(base, { headers: h }),
    fetch(`${base}/releases`, { headers: h }),
  ]);
  const repoBody = await repoRes.json();
  const releases = await relRes.json();
  console.log(JSON.stringify({
    repo: { status: repoRes.status, default_branch: repoBody.default_branch, size: repoBody.size, pushed_at: repoBody.pushed_at },
    releases: {
      status: relRes.status,
      count: Array.isArray(releases) ? releases.length : null,
      list: Array.isArray(releases) ? releases.map(r => ({
        tag: r.tag_name, name: r.name, draft: r.draft, prerelease: r.prerelease,
        created_at: r.created_at, published_at: r.published_at,
        assets: (r.assets || []).map(a => ({ name: a.name, size: a.size })),
      })) : releases,
    },
  }, null, 2));
})().catch(e => { console.error(e.message); process.exit(1); });
