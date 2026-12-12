// Testa cada serviço, atualiza o histórico e abre/fecha incidentes automáticos.
// Roda no GitHub Actions a cada 5 minutos. Os dados ficam na pasta ./data (branch "data").
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';

const DATA = 'data';
const TIMEOUT_MS = 15000;
const SLOW_MS = 5000;
const KEEP_DAYS = 90;
const REPO = process.env.GITHUB_REPOSITORY;
const TOKEN = process.env.GITHUB_TOKEN;

const readJson = (file, fallback) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback);
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const hora = () => new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }).format(new Date());

async function probe(service) {
  let last = { code: 0, ms: 0, error: null };
  for (let attempt = 0; attempt < 2; attempt++) {
    const started = Date.now();
    try {
      const res = await fetch(service.url, {
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { 'User-Agent': 'status-iecas (+https://status.iecas.org)' },
      });
      last = { code: res.status, ms: Date.now() - started, error: null };
    } catch (e) {
      last = { code: 0, ms: Date.now() - started, error: e.name === 'TimeoutError' ? 'tempo esgotado' : 'sem conexão' };
    }
    if (service.expect.includes(last.code)) return { ...last, ok: true };
  }
  return { ...last, ok: false };
}

async function gh(path, options = {}) {
  if (!TOKEN || !REPO) return null;
  const res = await fetch(`https://api.github.com/repos/${REPO}${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${TOKEN}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
  });
  if (!res.ok) {
    console.error(`GitHub ${options.method ?? 'GET'} ${path}: ${res.status}`);
    return null;
  }
  return res.status === 204 ? {} : res.json();
}

const marker = (id) => `<!-- servico:${id} -->`;

async function main() {
  mkdirSync(DATA, { recursive: true });
  const config = readJson('services.json', { groups: [] });
  const prev = readJson(`${DATA}/status.json`, { services: {} });
  const history = readJson(`${DATA}/history.json`, {});
  const now = new Date().toISOString();
  const day = today();
  const status = { updated: now, services: {} };

  const services = config.groups.flatMap((g) => g.services);
  const results = await Promise.all(services.map(probe));

  const openIssues = (await gh('/issues?state=open&labels=incidente&per_page=100')) ?? [];

  for (const [i, service] of services.entries()) {
    const r = results[i];
    const before = prev.services[service.id] ?? { fails: 0, status: 'up', since: now };
    const fails = r.ok ? 0 : before.fails + 1;
    let state = 'up';
    if (fails >= 2) state = 'down';
    else if (fails === 1 || r.ms > SLOW_MS) state = 'degraded';

    status.services[service.id] = {
      status: state,
      code: r.code,
      ms: r.ms,
      error: r.error,
      fails,
      since: state === before.status ? before.since : now,
    };

    const h = (history[service.id] ??= {});
    const d = (h[day] ??= { n: 0, down: 0, degraded: 0, ms: 0 });
    d.n += 1;
    if (state === 'down') d.down += 1;
    if (state === 'degraded') d.degraded += 1;
    d.ms += r.ok ? r.ms : 0;
    for (const key of Object.keys(h).sort().slice(0, -KEEP_DAYS)) delete h[key];

    // Incidente automático: abre na 2ª falha seguida, fecha quando volta.
    const issue = openIssues.find((it) => (it.body ?? '').includes(marker(service.id)));
    if (state === 'down' && !issue) {
      await gh('/issues', {
        method: 'POST',
        body: JSON.stringify({
          title: `${service.name} fora do ar`,
          labels: ['incidente', 'automatico'],
          body: `${marker(service.id)}\nDetectamos que **${service.name}** não está respondendo desde ${hora()} (horário de Brasília). Já estamos verificando.`,
        }),
      });
    } else if (state === 'up' && issue && issue.labels.some((l) => l.name === 'automatico')) {
      await gh(`/issues/${issue.number}/comments`, {
        method: 'POST',
        body: JSON.stringify({ body: `**${service.name}** voltou a funcionar normalmente às ${hora()} (horário de Brasília).` }),
      });
      await gh(`/issues/${issue.number}`, { method: 'PATCH', body: JSON.stringify({ state: 'closed', state_reason: 'completed' }) });
    }
  }

  // Incidentes dos últimos 30 dias (automáticos e os abertos à mão com o rótulo "incidente").
  const since = new Date(Date.now() - 30 * 86400000).toISOString();
  const issues = (await gh(`/issues?state=all&labels=incidente&since=${since}&per_page=50`)) ?? null;
  if (issues) {
    const incidents = [];
    for (const it of issues.filter((x) => !x.pull_request)) {
      const comments = it.comments > 0 ? ((await gh(`/issues/${it.number}/comments?per_page=20`)) ?? []) : [];
      incidents.push({
        number: it.number,
        title: it.title,
        state: it.state,
        created_at: it.created_at,
        closed_at: it.closed_at,
        maintenance: it.labels.some((l) => l.name === 'manutencao'),
        updates: [
          { at: it.created_at, text: (it.body ?? '').replace(/<!--[\s\S]*?-->/g, '').trim() },
          ...comments.map((c) => ({ at: c.created_at, text: c.body.trim() })),
        ],
      });
    }
    writeFileSync(`${DATA}/incidents.json`, JSON.stringify(incidents, null, 1));
  }

  writeFileSync(`${DATA}/status.json`, JSON.stringify(status, null, 1));
  writeFileSync(`${DATA}/history.json`, JSON.stringify(history));
  writeFileSync(`${DATA}/services.json`, JSON.stringify(config, null, 1));

  for (const s of services) console.log(`${status.services[s.id].status.padEnd(8)} ${String(results[services.indexOf(s)].code).padEnd(4)} ${s.name}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
