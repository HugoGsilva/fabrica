import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";

const pasta = mkdtempSync(join(tmpdir(), "fabrica-"));
process.env["FABRICA_PASTA"] = pasta;
process.env["FABRICA_PORTA"] = "0"; // Painel desligado: os testes não deixam processo aberto.
process.env["FABRICA_REPO"] = ""; // Nenhum teste publica nada.
process.env["FABRICA_T3"] = ""; // Nem fala com o T3 desta máquina.
const { aceitarPeloQuadro, anonimizar, ciVerde, criarServidor, impedimentos, ocultar, pendencias, workflowsVerdes } = await import("./skills/fabrica/painel.ts");
const { versao } = await import("./skills/fabrica/responder.ts");
after(() => rmSync(pasta, { recursive: true, force: true }));
// A IA que caiu em uma tarefa é evitada nas outras, então cada teste começa sem tarefas.
beforeEach(() => readdirSync(pasta).filter((f) => f.endsWith(".json")).forEach((f) => rmSync(join(pasta, f))));

const painel = (...args: string[]) => spawnSync(process.execPath, [join(import.meta.dirname, "skills", "fabrica", "painel.ts"), ...args], { encoding: "utf8" });
const RISCO = ["--risco", "normal", "--motivo", "bug comum"];
const cru = (...args: string[]) => /ID: (\S+)/.exec(painel("iniciar", "--titulo", "Teste", ...args).stdout)![1]!;
function criar(...args: string[]): string {
  const id = cru(...args);
  painel("pedido", id, "--original", "arruma o csv", "--texto", "Exportar abre o CSV", "--sem-agente", "teste", "--titulo", "Exportar CSV");
  return id;
}
function iniciar(): string {
  const id = criar();
  painel("objetivo", id, "--texto", "Exportar", "--criterio", "CSV abre", ...RISCO);
  painel("objetivo", id, "--confirmado");
  painel("criterio", id, "1", "--prova", "npm test");
  return id;
}
/** Repositório com uma mudança commitada, para o painel medir. */
function repositorio(arquivo: string, linhas: number): string {
  const repo = mkdtempSync(join(pasta, "repo-"));
  const git = (...args: string[]) => assert.equal(spawnSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...args]).status, 0, args.join(" "));
  git("init", "-b", "main");
  git("commit", "--allow-empty", "-m", "base");
  git("switch", "-c", "mudanca");
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "src", arquivo), "x\n".repeat(linhas));
  git("add", ".");
  git("commit", "-m", "mudanca");
  return repo;
}
/** A checagem e o critério, no commit atual. */
function provar(id: string): void {
  painel("rodar", id, "--", "node", "--version");
  painel("criterio", id, "1", "--prova", "npm test");
}
function trabalhar(id: string, arquivo = "Botao.tsx"): void {
  for (const etapa of ["planejar", "construir"]) painel("etapa", id, etapa, "feita", "--ia", "gemini");
  painel("rodar", id, "--pega-bug", "soma quebrada", "--", "node", "-e", "console.log('soma quebrada'); process.exit(1)");
  painel("conferir", id, "--pasta", repositorio(arquivo, 5), "--base", "main");
  provar(id);
  painel("chamar", id, "revisar", "--disponiveis", "codex,claudeAgent,antigravity");
  for (const etapa of ["verificar", "revisar"]) painel("etapa", id, etapa, "feita");
}
function commitar(id: string): void {
  spawnSync("git", ["-C", ler(id).conferido.pasta, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "--allow-empty", "-m", "outro"]);
}
const ler = (id: string) => JSON.parse(readFileSync(join(pasta, `${id}.json`), "utf8"));

test("só encerra como pronta com provas passando, etapas feitas e sem bloqueante", () => {
  const id = iniciar();
  assert.match(painel("encerrar", id, "pronta").stderr, /nenhuma prova/);
  assert.equal(painel("rodar", id, "--", "node", "-e", "process.exit(3)").status, 3);
  assert.match(painel("encerrar", id, "pronta").stderr, /prova falhando/);

  const outro = iniciar();
  trabalhar(outro);
  assert.match(painel("rodar", outro, "--", "node", "--version").stdout, /^v\d+/);
  painel("achado", outro, "--tipo", "bloqueante", "--texto", "quebra com lista vazia");
  assert.match(painel("encerrar", outro, "pronta").stderr, /bloqueante/);
  painel("achado", outro, "--id", "1", "--estado", "resolvido");
  assert.match(painel("encerrar", outro, "pronta").stderr, /registre os atritos/);
  assert.equal(painel("encerrar", outro, "pronta", "--sem-atrito").status, 0);
  assert.equal(ler(outro).estado, "pronta");
});

test("o pedido cru não passa adiante: antes, um agente refina", () => {
  const id = cru("--titulo", "Erro com senha=abcdef123"), provedores = ["--disponiveis", "codex,claudeAgent,antigravity"];
  assert.match(painel("objetivo", id, "--texto", "x", "--criterio", "y", ...RISCO).stderr, /pedido ainda está cru/);
  for (const papel of ["contestar", "construir", "rotina", "testar", "revisar"]) assert.match(painel("chamar", id, papel, ...provedores).stderr, /pedido ainda está cru/, papel);
  assert.match(painel("pedido", id, "--original", "arruma", "--texto", "Corrigir o total").stderr, /Nenhum agente refinou/);
  assert.match(painel("chamar", id, "refinar", ...provedores).stdout, /refinar\.md/);
  assert.match(painel("pedido", id, "--texto", "Corrigir o total").stderr, /--original/);
  assert.equal(painel("pedido", id, "--original", "arruma, senha=abcdef123", "--texto", "Corrigir o total").status, 0);
  assert.equal(ler(id).titulo, "Erro com senha=***");
  assert.deepEqual(ler(id).pedido, { original: "arruma, senha=***", texto: "Corrigir o total" });
  assert.equal(painel("objetivo", id, "--texto", "x", "--criterio", "y", ...RISCO).status, 0);
  assert.match(painel("chamar", id, "contestar").stdout, /contestar\.md/);
});

test("só constrói com o objetivo confirmado, e só termina com prova em cada critério", () => {
  const id = criar();
  assert.equal(ler(id).titulo, "Exportar CSV", "o pedido refinado dá o nome certo à tarefa");
  assert.match(painel("etapa", id, "construir", "andando").stderr, /não confirmou/);
  assert.match(painel("objetivo", id, "--confirmado").stderr, /Registre o objetivo/);
  assert.match(painel("objetivo", id, "--texto", "Exportar").stderr, /--criterio/);
  painel("objetivo", id, "--texto", "Exportar", "--criterio", "CSV abre", "--criterio", "Lista vazia funciona", ...RISCO, "--contestado", "Codex: segue");
  assert.equal(ler(id).objetivo.contestado, "Codex: segue");
  assert.equal(ler(id).etapas[0].estado, "aguardando");
  assert.match(painel("etapa", id, "construir", "andando").stderr, /não confirmou/);
  painel("objetivo", id, "--confirmado");
  assert.equal(painel("etapa", id, "construir", "andando").status, 0);
  painel("criterio", id, "1", "--prova", "teste exportar.test.ts");
  const recusa = painel("encerrar", id, "pronta", "--sem-atrito").stderr;
  assert.match(recusa, /critério 2 sem prova/);
  assert.doesNotMatch(recusa, /critério 1/);
  painel("objetivo", id, "--texto", "Outro", "--criterio", "x", ...RISCO);
  assert.match(painel("etapa", id, "verificar", "andando").stderr, /não confirmou/, "mudar o objetivo pede novo sim");
});

test("o sim que veio com o pedido vale para o objetivo, menos com risco alto", () => {
  const id = criar(), combinar = (risco: string) => painel("objetivo", id, "--texto", "Exportar", "--criterio", "CSV abre", "--risco", risco, "--motivo", "x", "--confirmado");
  assert.equal(combinar("normal").status, 0);
  assert.equal(painel("etapa", id, "construir", "andando").status, 0);
  assert.equal(ler(id).esperas, 0, "ninguém esperou o usuário");
  assert.match(painel("conferir", id, "--pasta", repositorio("LoginForm.tsx", 3), "--base", "main").stdout, /Subiu de normal[\s\S]*espere o sim/);
  assert.match(painel("etapa", id, "verificar", "andando").stderr, /não confirmou/);
  painel("objetivo", id, "--confirmado");
  assert.equal(painel("etapa", id, "verificar", "andando").status, 0, "este sim ele deu vendo o objetivo");
  assert.match(combinar("alto").stdout, /não basta/);
  assert.match(painel("etapa", id, "verificar", "andando").stderr, /não confirmou/);
});

test("projeto novo: criar a CI e o Docker não sobe o risco, e depois que há código sobe", () => {
  const repo = repositorio("a.ts", 3), git = (...args: string[]) => assert.equal(spawnSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...args]).status, 0, args.join(" "));
  const commitar = (...arquivos: string[]) => {
    for (const a of arquivos) writeFileSync(join(repo, a), "x\n");
    git("add", ".");
    git("commit", "-m", "x");
  };
  git("switch", "main");
  commitar("README.md", "LICENSE", ".gitignore", "icone.svg");
  git("switch", "-c", "base");
  commitar("Dockerfile");
  const id = iniciar(), conferir = (base: string) => painel("conferir", id, "--pasta", repo, "--base", base).stdout;
  assert.match(conferir("main"), /^Risco normal: projeto novo, com Dockerfile/);
  git("switch", "main");
  commitar("index.html");
  git("switch", "base");
  git("rebase", "main");
  assert.match(conferir("main"), /^Risco alto: mexe em área sensível: Dockerfile/);
});

test("risco baixo segue sem o sim, mas volta a esperar se a mudança mexe em área sensível", () => {
  const id = criar();
  assert.match(painel("objetivo", id, "--texto", "Texto", "--criterio", "novo texto").stderr, /--risco/);
  painel("objetivo", id, "--texto", "Texto", "--criterio", "novo texto", "--risco", "baixo", "--motivo", "só texto");
  assert.equal(painel("etapa", id, "construir", "andando").status, 0);
  assert.equal(ler(id).esperas, 0);
  assert.match(painel("conferir", id, "--pasta", repositorio("LoginForm.tsx", 3), "--base", "main").stdout, /Risco alto[\s\S]*Subiu de baixo[\s\S]*espere o sim/);
  assert.match(painel("etapa", id, "verificar", "andando").stderr, /não confirmou/);
  assert.equal(ler(id).esperas, 1);
});

test("chamar varia a IA, nunca devolve quem construiu e pula a que falhou", () => {
  const id = iniciar();
  painel("etapa", id, "planejar", "feita", "--ia", "gemini");
  painel("etapa", id, "construir", "feita", "--ia", "gemini");
  assert.match(painel("chamar", id, "revisar").stderr, /--disponiveis/);
  const primeira = painel("chamar", id, "revisar", "--disponiveis", "codex,claudeAgent,antigravity").stdout;
  assert.match(primeira, /target: \{"providerInstanceId":"codex","model":"gpt-6.2-sol","options":\{"reasoningEffort":"high"\}\}/);
  assert.match(painel("chamar", id, "revisar", "--sem", "codex").stdout, /^revisar: claude/);
  assert.deepEqual(ler(id).chamadas.map((c: { ia: string }) => c.ia), ["claude"]);
  assert.match(painel("chamar", id, "construir").stdout, /^construir: claude/);
  assert.match(painel("chamar", id, "revisar").stderr, /Nenhuma IA disponível/);
  assert.match(painel("etapa", id, "revisar", "feita", "--ia", "gemini").stderr, /outra IA/);
});

test("quem mexeu no código não revisa, mesmo que tenha caído no meio", () => {
  const id = iniciar();
  painel("etapa", id, "planejar", "feita", "--ia", "gemini");
  assert.match(painel("chamar", id, "rotina", "--disponiveis", "codex,claudeAgent,cursor").stdout, /^rotina: codex/);
  assert.match(painel("chamar", id, "rotina", "--sem", "codex").stdout, /^rotina: claude/);
  painel("etapa", id, "construir", "feita", "--ia", "claude");
  painel("etapa", id, "construir", "feita", "--ia", "gemini");
  assert.match(painel("chamar", id, "revisar", "--disponiveis", "codex,claudeAgent,antigravity,cursor").stdout, /^revisar: grok/);

  // Registro de antes do campo `construiram`: quem foi substituída continua impedida.
  const antigo = iniciar();
  writeFileSync(join(pasta, `${antigo}.json`), JSON.stringify({ ...ler(antigo), etapas: ler(antigo).etapas.map((x: { nome: string }) => (x.nome === "construir" ? { ...x, estado: "feita", ia: "codex" } : x)) }));
  painel("etapa", antigo, "construir", "feita", "--ia", "gemini");
  assert.match(painel("chamar", antigo, "revisar", "--disponiveis", "codex,antigravity,cursor").stdout, /^revisar: grok/);
  assert.match(painel("chamar", id, "revisar", "--sem", "grok").stderr, /Nenhuma IA disponível/);
});

test("quem caiu fica de fora até o fim da tarefa, a não ser que seja pedida", () => {
  const id = iniciar(), todas = ["--disponiveis", "codex,cursor"];
  painel("chamar", id, "testar", ...todas);
  assert.match(painel("chamar", id, "testar", "--sem", "codex").stdout, /^testar: grok/);
  assert.match(painel("chamar", id, "testar", ...todas).stdout, /^testar: grok/);
  assert.match(painel("chamar", id, "testar", "--ia", "codex").stdout, /^testar: codex/);
  assert.match(painel("chamar", id, "testar").stdout, /^testar: codex/, "voltou");
  assert.match(painel("chamar", id, "testar", "--ia", "gemini").stderr, /Nenhuma IA disponível/, "nunca esteve ligada");
});

test("risco alto só termina com duas IAs revisando, e risco normal com teste que pega o problema", () => {
  const id = iniciar();
  trabalhar(id, "LoginForm.tsx");
  assert.match(painel("encerrar", id, "pronta", "--sem-atrito").stderr, /pede 2 IA\(s\) revisando, e 1/);
  painel("chamar", id, "revisar");
  painel("etapa", id, "revisar", "feita");
  assert.equal(painel("encerrar", id, "pronta", "--sem-atrito").status, 0);

  const pulou = iniciar();
  trabalhar(pulou);
  painel("etapa", pulou, "revisar", "pulada");
  assert.match(painel("encerrar", pulou, "pronta", "--sem-atrito").stderr, /revisão pulada/);

  const sem = iniciar();
  assert.equal(painel("rodar", sem, "--pega-bug", "soma", "--", "node", "-e", "console.log('soma')").status, 1, "passou, então não pegou o problema");
  assert.match(painel("encerrar", sem, "pronta").stderr, /nenhum teste provou/);
  assert.doesNotMatch(painel("encerrar", sem, "pronta", "--sem-teste", "só layout").stderr, /nenhum teste provou/);
});

test("a prova de um critério vale só para o commit em que foi registrada", async () => {
  const id = iniciar();
  trabalhar(id);
  commitar(id);
  painel("rodar", id, "--", "node", "--version");
  const encerrar = () => painel("encerrar", id, "pronta", "--sem-atrito", "--sem-releitura", "só trouxe a main");
  assert.match(encerrar().stderr, /critério 1 provado em outra versão/);
  assert.equal(ler(id).estado, "andando");

  // A tela também não conta a prova vencida.
  const servidor = criarServidor().listen(0, "127.0.0.1");
  await new Promise((r) => servidor.once("listening", r));
  const naTela = async () => (await (await fetch(`http://127.0.0.1:${(servidor.address() as AddressInfo).port}/api/execucoes/${id}`)).json()).vencidos;
  assert.deepEqual(await naTela(), [1]);

  // Mover a pasta não faz a prova antiga valer.
  const { pasta: mudanca } = ler(id).conferido;
  renameSync(mudanca, `${mudanca}-movida`);
  assert.match(encerrar().stderr, /não encontrei a pasta da mudança/);
  assert.deepEqual(await naTela(), [1]);
  renameSync(`${mudanca}-movida`, mudanca);

  painel("criterio", id, "1", "--prova", "testei de novo");
  assert.deepEqual(await naTela(), []);
  servidor.closeAllConnections();
  servidor.close();
  assert.equal(encerrar().status, 0);
});

test("prova antiga não vale para commit novo, e a falha esperada não basta", () => {
  const id = iniciar();
  trabalhar(id);
  commitar(id);
  assert.match(painel("encerrar", id, "pronta", "--sem-atrito").stderr, /antes do último commit/);
  painel("rodar", id, "--", "node", "--version");
  assert.doesNotMatch(painel("encerrar", id, "pronta", "--sem-atrito").stderr, /antes do último commit/);

  const so = iniciar();
  painel("rodar", so, "--pega-bug", "soma", "--", "node", "-e", "console.log('soma'); process.exit(1)");
  assert.match(painel("encerrar", so, "pronta").stderr, /nenhuma prova passando/);
});

test("correção feita depois da revisão precisa ser relida por outra IA", () => {
  const id = iniciar();
  trabalhar(id);
  const revisado = ler(id).chamadas.at(-1).commit;
  commitar(id);
  provar(id);
  assert.match(painel("encerrar", id, "pronta", "--sem-atrito").stderr, new RegExp(`não foi lido por outra IA.*${revisado}\\.\\.HEAD`));

  assert.match(painel("encerrar", id, "pronta", "--sem-atrito", "--sem-releitura", "").stderr, /precisa de um motivo/);
  const dispensada = painel("encerrar", id, "pronta", "--sem-atrito", "--sem-releitura", "só trouxe a main");
  assert.equal(dispensada.status, 0);
  assert.match(dispensada.stdout, /Sem releitura do último commit: só trouxe a main/);

  const relida = iniciar();
  trabalhar(relida);
  commitar(relida);
  provar(relida);
  painel("chamar", relida, "revisar");
  assert.match(painel("encerrar", relida, "pronta", "--sem-atrito").stderr, /etapa pendente: revisar/, "pedir a releitura não basta");
  painel("etapa", relida, "revisar", "feita");
  assert.equal(painel("encerrar", relida, "pronta", "--sem-atrito").status, 0);
});

test("a CI verde do mesmo commit cobre só a checagem local que falhou", () => {
  const execucao = (n: number) => ({ detailsUrl: `https://github.com/a/b/actions/runs/${n}/job/1` });
  const verde = { name: "testes", workflowName: "CI", startedAt: "2026-01-02", conclusion: "SUCCESS", ...execucao(2) };
  const pr = (...statusCheckRollup: object[]) => ({ headRefOid: "abc", statusCheckRollup });
  assert.ok(ciVerde(pr(verde, { name: "deploy", conclusion: "SKIPPED" }, { context: "robo", state: "SUCCESS" }), "abc"));
  assert.ok(ciVerde(pr(verde, { ...verde, startedAt: "2026-01-01", conclusion: "CANCELLED", ...execucao(1) }), "abc"), "vale a execução mais nova");
  assert.ok(!ciVerde(pr(verde, { ...verde, startedAt: "2026-01-01", conclusion: "FAILURE" }), "abc"), "dois jobs com o mesmo nome na mesma execução");
  assert.ok(!ciVerde(pr(verde, { context: "testes", state: "FAILURE" }), "abc"), "mesmo nome, em outro serviço");
  assert.ok(!ciVerde(pr(verde, { ...verde, startedAt: "", conclusion: "", ...execucao(3) }), "abc"), "a mais nova ainda está na fila");
  assert.ok(!ciVerde(pr(verde), "def"), "CI de outro commit");
  assert.ok(!ciVerde(pr(), "abc"), "sem checagem");
  assert.ok(!ciVerde(pr(verde, { name: "lint", conclusion: "FAILURE" }), "abc"));
  assert.ok(!ciVerde(pr(verde, { name: "lint", conclusion: "" }), "abc"), "ainda rodando");

  const id = iniciar();
  trabalhar(id);
  painel("rodar", id, "--", "node", "-e", "process.exit(2)");
  assert.match(painel("encerrar", id, "pronta", "--sem-atrito", "--ci-cobre", " ").stderr, /precisa de um motivo/);
  assert.notEqual(painel("encerrar", id, "pronta", "--sem-atrito", "--ci-cobre", "falta arquivo").status, 0, "sem PR no GitHub");
  assert.equal(ler(id).estado, "andando");

  const e = ler(id);
  for (const comando of ["GH run view 1 --exit-status", "cd x && gh pr checks 1"]) e.provas.push({ comando, codigo: 1 });
  e.provas.push({ comando: "npm run soma", codigo: 1, pegaBug: "soma" });
  assert.equal(pendencias(e).length, 4);
  assert.deepEqual(pendencias({ ...e, ciCobre: "falta arquivo" }), [
    "prova falhando: GH run view 1 --exit-status", "prova falhando: cd x && gh pr checks 1", "prova falhando: npm run soma",
  ]);
});

/** Execução pronta, com um repositório local no papel do GitHub e um `gh` simulado que anota o que recebeu. */
function prontaParaAceitar(mudar: { pr?: object; durante?: string; runs?: object[] } = {}) {
  const id = iniciar();
  trabalhar(id);
  const repo: string = ler(id).conferido.pasta, commit: string = ler(id).chamadas.at(-1).commit;
  const origem = mkdtempSync(join(pasta, "origem-")), endereco = "https://github.com/Acme/App.git";
  spawnSync("git", ["clone", "-q", "--bare", repo, origem]);
  spawnSync("git", ["-C", repo, "config", "remote.origin.url", endereco]);
  spawnSync("git", ["-C", repo, "config", `url.${origem.replaceAll("\\", "/")}.insteadOf`, endereco]);
  const pr = {
    number: 7, title: "feat: x", state: "OPEN", isDraft: false, baseRefName: "main", headRefOid: commit, mergeable: "MERGEABLE", reviewDecision: "",
    statusCheckRollup: [{ name: "testes", conclusion: "SUCCESS" }], ...mudar.pr,
  };
  const gh = join(origem, "gh.mjs"), anotado = join(origem, "chamadas.txt"), resposta = join(origem, "pr.json");
  writeFileSync(anotado, "");
  const runs = mudar.runs ?? [{ workflow_id: 1, event: "pull_request", run_number: 1, conclusion: "success" }];
  writeFileSync(resposta, JSON.stringify([{ ...pr, number: 3, headRefOid: "de-outro-fork" }, pr]));
  writeFileSync(gh, `import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const registro = ${JSON.stringify(join(pasta, `${id}.json`))}, args = process.argv.slice(2).join(" ");
appendFileSync(${JSON.stringify(anotado)}, args + "\\n");
if (/^pr list --repo github.com.acme.app --head (mudanca|123) --state open /.test(args)) { ${mudar.durante ?? ""}; console.log(readFileSync(${JSON.stringify(resposta)}, "utf8")); }
if (args.startsWith("api --hostname github.com repos/acme/app/actions/runs?head_sha=" + JSON.parse(readFileSync(${JSON.stringify(resposta)}, "utf8")).at(-1).headRefOid)) console.log(${JSON.stringify(JSON.stringify({ total_count: runs.length, workflow_runs: runs }))});
if (args.includes("/merge")) console.log('{"merged":true,"sha":"abc123"}');
`);
  painel("encerrar", id, "pronta", "--sem-atrito");
  const merges = () => readFileSync(anotado, "utf8").split("\n").filter((c) => c !== "" && !/^pr list|actions\/runs/.test(c));
  const aceitar = () => {
    process.env["FABRICA_GH"] = gh;
    const r = painel("aceitar", id);
    delete process.env["FABRICA_GH"];
    return { status: r.status, saida: r.stdout, erro: r.stderr, merges: merges() };
  };
  return { id, repo, origem, commit, pr, resposta, gh, merges, aceitar };
}

test("aceite: só com a permissão do usuário, naquele repositório, e preso ao commit conferido", () => {
  const { id, repo, commit, aceitar } = prontaParaAceitar();
  const origin = (url: string) => spawnSync("git", ["-C", repo, "config", "remote.origin.url", url]);
  assert.match(aceitar().erro, /não tem aceite automático/);
  assert.match(painel("projeto", repo, "--aceitar", "alto").stderr, /Aceite inválido/);
  assert.match(painel("projeto", repositorio("a.ts", 1), "--aceitar", "normal").stderr, /só funciona com o projeto no GitHub/);
  painel("projeto", repo, "--aceitar", "baixo");
  assert.match(aceitar().erro, /risco normal precisa do ok/);
  painel("projeto", repo, "--aceitar", "normal");
  painel("projeto", repo, "--observacao", "gravar outra coisa não desliga");

  // Os dois repositórios dividem o arquivo de perfil, mas não a permissão.
  const aceites = () => JSON.parse(readFileSync(join(pasta, "projetos", "acme-app-x.json"), "utf8")).aceitar;
  origin("ssh://git@ssh.github.com:443/acme/app-x.git");
  painel("projeto", repo, "--aceitar", "normal");
  origin("git@github.com:Acme-App/x.git");
  assert.match(aceitar().erro, /não tem aceite automático/);
  painel("projeto", repo, "--aceitar", "baixo");
  assert.deepEqual(aceites(), { "acme/app-x": "normal", "acme-app/x": "baixo" });
  painel("projeto", repo, "--aceitar", "nao");
  assert.deepEqual(aceites(), { "acme/app-x": "normal" });
  origin("https://github.com/Acme/App.git");
  spawnSync("git", ["-C", repo, "branch", "-m", "123"]); // O gh leria isto como número de PR.

  const proxima = iniciar();
  painel("fila", proxima, "--depois", id);
  const aceito = aceitar();
  assert.equal(aceito.status, 0, aceito.erro);
  assert.deepEqual(aceito.merges, [`api --hostname github.com --method PUT repos/acme/app/pulls/7/merge -f merge_method=squash -f sha=${commit} -f commit_title=feat: x (#7)`]);
  assert.deepEqual([ler(id).aceito.pr, ler(id).aceito.commit, ler(id).aceito.porFora], [7, "abc123", undefined]);
  assert.match(aceito.saida, new RegExp(`${proxima}: continua na fila`), "quem esperava esta já tenta sair da fila, mas o commit de mentira não está na principal");
  assert.match(painel("projeto", repo, "--aceitar", "nao").stdout, /"aceitar": \{\}/);
  assert.match(painel("etapa", id, "construir", "andando", "--reabrir").stderr, /PR #7 já entrou/);
});

test("aceite: o ok do usuário no quadro vale sem a permissão do projeto, mas não pula nenhuma prova", async (t) => {
  t.after(() => { delete process.env["FABRICA_GH"]; });
  const pelo = (x: { id: string; gh: string }, lida = versao(ler(x.id), 7)) => {
    process.env["FABRICA_GH"] = x.gh;
    return aceitarPeloQuadro(x.id, lida);
  };
  const boa = prontaParaAceitar(), lida = versao(ler(boa.id), 7);
  await assert.rejects(pelo(boa, "outra"), /Leia de novo/);
  await assert.rejects(pelo(boa, versao(ler(boa.id), 3)), /Leia de novo/, "ele viu outro PR, que foi trocado por este");
  const proxima = iniciar();
  painel("fila", proxima, "--depois", boa.id);
  assert.match(await pelo(boa), /^O PR #7 entrou\. O T3 não respondeu/);
  for (let i = 0; i < 100 && !ler(proxima).fila.falhas; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(ler(proxima).fila.falhas, 1, "quem esperava esta já tenta sair da fila");
  assert.deepEqual([boa.merges().length, ler(boa.id).aceito.porFora, ler(boa.id).aceito.commit], [1, true, "abc123"]);
  await assert.rejects(pelo(boa, lida), /O PR #7 já entrou/);
  assert.equal(boa.merges().length, 1, "dois cliques são um merge só");

  const vermelha = prontaParaAceitar({ pr: { statusCheckRollup: [{ name: "testes", conclusion: "FAILURE" }] } });
  await assert.rejects(pelo(vermelha), /CI do PR não está verde/);
  const mudou = prontaParaAceitar({ durante: "writeFileSync(registro, JSON.stringify({ ...JSON.parse(readFileSync(registro, 'utf8')), nota: 'outra' }))" });
  await assert.rejects(pelo(mudou), /mudou durante a consulta/);
  const subiu = prontaParaAceitar();
  painel("projeto", subiu.repo, "--sensivel", "botao");
  await assert.rejects(pelo(subiu), /o risco subiu para alto/, "ele leu outro risco no quadro");
  await assert.rejects(pelo(subiu), /risco alto pede 2 IA/, "agora ele leu, mas o risco novo pede outra revisão");
  for (const x of [vermelha, mudou, subiu]) assert.deepEqual([x.merges(), ler(x.id).aceito], [[], undefined]);
  rmSync(join(pasta, "projetos"), { recursive: true, force: true });
});

test("uma tarefa encerrada só volta a andar de propósito", () => {
  const { id } = prontaParaAceitar();
  painel("etapa", id, "entregar", "feita", "--nota", "só uma anotação");
  assert.match(painel("etapa", id, "construir", "andando").stderr, /já foi encerrada/);
  assert.equal(ler(id).estado, "pronta");
  painel("etapa", id, "construir", "andando", "--reabrir");
  assert.deepEqual([ler(id).estado, ler(id).fim], ["andando", undefined]);
});

test("perfil: um comando espera o outro, e não religa o aceite que ele desligou", async () => {
  const repo = repositorio("a.ts", 1), caminho = join(pasta, "projetos", "junto-app-x.json");
  spawnSync("git", ["-C", repo, "remote", "add", "origin", "https://github.com/junto-app/x.git"]);
  mkdirSync(`${caminho}.trava`, { recursive: true }); // Outro comando está no meio da gravação.
  writeFileSync(caminho, JSON.stringify({ aceitar: { "junto/app-x": "normal" } }));
  const filho = spawn(process.execPath, [join(import.meta.dirname, "skills", "fabrica", "painel.ts"), "projeto", repo, "--aceitar", "baixo"], { stdio: "ignore" });
  const fim = new Promise((pronto) => filho.on("close", pronto));
  await Promise.race([fim, new Promise((pronto) => setTimeout(pronto, 3000))]);
  writeFileSync(caminho, JSON.stringify({ aceitar: {}, sensiveis: ["creditos"] }));
  rmdirSync(`${caminho}.trava`);
  assert.equal(await fim, 0);
  assert.deepEqual(JSON.parse(readFileSync(caminho, "utf8")), { aceitar: { "junto-app/x": "baixo" }, sensiveis: ["creditos"] });
});

test("aceite: recusa o que mudou durante a conferência, sem pedir o merge", () => {
  const recusa = (mudar: Parameters<typeof prontaParaAceitar>[0], motivo: RegExp) => {
    const x = prontaParaAceitar(mudar);
    painel("projeto", x.repo, "--aceitar", "normal");
    const r = x.aceitar();
    assert.match(r.erro, motivo);
    assert.deepEqual(r.merges, []);
    return ler(x.id);
  };
  const depois = recusa({ durante: "writeFileSync(registro, JSON.stringify({ ...JSON.parse(readFileSync(registro, 'utf8')), estado: 'parada' }))" }, /mudou durante a consulta/);
  assert.equal(depois.estado, "parada", "não sobrescreve a mudança");
  recusa({ pr: { isDraft: undefined } }, /falta isDraft/);
  recusa({ pr: { headRefOid: "0".repeat(40) } }, /Nenhum PR aberto/);
  recusa({ runs: [{ workflow_id: 1, event: "pull_request", run_number: 1, conclusion: "success" }, { workflow_id: 2, event: "pull_request", run_number: 1, conclusion: "failure" }] }, /algum workflow/);
});

test("aceite: mede contra a base que está no GitHub, e não contra a cópia local", () => {
  const x = prontaParaAceitar();
  painel("projeto", x.repo, "--aceitar", "normal");
  const git = (...args: string[]) => spawnSync("git", ["-C", x.repo, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).stdout.trim();
  // A tela de login está na main local e na branch, mas ainda não na main do GitHub: entraria junto com o PR.
  git("switch", "-q", "main");
  writeFileSync(join(x.repo, "LoginForm.tsx"), "x\n");
  git("add", ".");
  git("commit", "-qm", "login");
  git("switch", "-q", "mudanca");
  git("merge", "-q", "--no-edit", "main");
  const e = ler(x.id), commit = git("rev-parse", "HEAD");
  for (const registro of [...e.provas, ...e.chamadas, ...e.objetivo.criterios]) registro.commit = commit;
  writeFileSync(join(pasta, `${x.id}.json`), JSON.stringify(e));
  writeFileSync(x.resposta, JSON.stringify([{ ...x.pr, headRefOid: commit }]));
  const r = x.aceitar();
  assert.match(r.erro, /risco alto precisa do ok/);
  assert.deepEqual(r.merges, []);
});

test("aceite: cada condição que falta barra sozinha", () => {
  const { id, commit, pr } = prontaParaAceitar();
  const e = ler(id);
  const motivos = (mudanca: object, doPr: object = {}, limite: "baixo" | "normal" | "usuario" | undefined = "normal") => impedimentos({ ...e, ...mudanca }, limite, commit, { ...pr, ...doPr }).join();
  assert.equal(motivos({}), "");
  assert.match(impedimentos(e, undefined, commit, pr).join(), /não ligou/);
  assert.match(motivos({ risco: "alto" }, {}, "alto" as "normal"), /não ligou/, "perfil editado à mão");
  assert.match(motivos({ risco: "alto" }), /risco alto precisa do ok/);
  assert.equal(motivos({ risco: "alto" }, {}, "usuario"), "risco alto pede 2 IA(s) revisando, e 1 foi chamada: use `chamar ID revisar`", "o usuário aceita qualquer risco, mas a segunda revisão continua faltando");
  assert.match(motivos({ chamadas: e.chamadas.map((c: object) => ({ ...c, respondida: undefined })) }), /não revisou/, "chamar não é revisar");
  const [revisora] = e.chamadas;
  assert.match(motivos({ etapas: e.etapas.map((x: { nome: string }) => (x.nome === "construir" ? { ...x, ia: revisora.ia } : x)) }), /não revisou/, "quem construiu não revisa");
  for (const [doPr, motivo] of [
    [{ state: "MERGED" }, /não está aberto/], [{ isDraft: true }, /não está aberto/], [{ baseRefName: "outra" }, /vai para outra/],
    [{ headRefOid: "def" }, /CI do PR/], [{ statusCheckRollup: [] }, /CI do PR/], [{ mergeable: "CONFLICTING" }, /conflito/], [{ mergeable: "UNKNOWN" }, /tente de novo/],
    [{ reviewDecision: "CHANGES_REQUESTED" }, /revisão de uma pessoa/], [{ reviewDecision: "REVIEW_REQUIRED" }, /revisão de uma pessoa/],
  ] as const) assert.match(motivos({}, doPr), motivo);

  commitar(id);
  provar(id);
  const novo = { ...ler(id), semReleitura: "só texto" };
  assert.deepEqual(pendencias(novo), [], "encerrar aceita a dispensa");
  assert.match(impedimentos(novo, "normal", novo.provas.at(-1).commit, pr).join(), /não revisou/, "aceitar sozinha, não");
});

test("cada resposta da revisão vale por uma chamada, e a etapa espera todas", () => {
  const id = iniciar();
  trabalhar(id);
  commitar(id);
  provar(id);
  painel("chamar", id, "revisar", "--ia", "codex");
  painel("chamar", id, "revisar", "--ia", "claude");
  assert.match(painel("etapa", id, "revisar", "feita").stderr, /Diga quem respondeu/);
  assert.match(painel("etapa", id, "revisar", "feita", "--ia", "codex").stdout, /Falta a resposta de: claude/);
  assert.match(painel("encerrar", id, "pronta", "--sem-atrito").stderr, /etapa pendente: revisar/);
  assert.deepEqual(ler(id).chamadas.map((c: { ia: string; respondida?: boolean }) => [c.ia, !!c.respondida]), [["codex", true], ["codex", true], ["claude", false]]);
  painel("etapa", id, "revisar", "feita", "--ia", "claude");
  assert.equal(painel("encerrar", id, "pronta", "--sem-atrito").status, 0);
});

test("cada workflow conta, mesmo com o nome repetido, e vale a execução mais nova dele", () => {
  const run = (workflow_id: number, run_number: number, conclusion: string | null, event = "pull_request") => ({ workflow_id, run_number, conclusion, event });
  const verdes = (...workflow_runs: ReturnType<typeof run>[]) => workflowsVerdes({ total_count: workflow_runs.length, workflow_runs });
  assert.ok(verdes(run(1, 1, "failure"), run(1, 2, "success"), run(2, 1, "skipped")));
  assert.ok(!verdes(run(1, 2, "success"), run(2, 1, "failure")));
  assert.ok(!verdes(run(1, 1, "success"), run(1, 2, null)), "a mais nova ainda roda");
  assert.ok(!verdes(run(1, 2, "success"), run(1, 1, "failure", "push")), "outro evento é outra checagem");
  assert.ok(!workflowsVerdes({ total_count: 101, workflow_runs: [run(1, 1, "success")] }), "lista incompleta");
});

test("nome com acento não esconde a área sensível", () => {
  assert.match(painel("conferir", iniciar(), "--pasta", repositorio("migração.sql", 3), "--base", "main").stdout, /Risco alto/);
});

test("encontra a branch principal quando ela não se chama main", () => {
  const repo = repositorio("Botao.tsx", 3);
  spawnSync("git", ["-C", repo, "update-ref", "refs/remotes/origin/master", "main"]);
  assert.match(painel("conferir", iniciar(), "--pasta", repo).stdout, /^Risco normal/);
});

test("o perfil do projeto é guardado uma vez, sem segredos, e vale para a medição", () => {
  const repo = repositorio("video.rs", 3);
  assert.match(painel("projeto", repo).stdout, /nenhum workflow[\s\S]*Sem perfil/);
  assert.match(painel("projeto", repo, "--ambiente", "vps: token=abcdef123456").stderr, /não guarda segredo/);
  painel("projeto", repo, "--ambiente", "vps: testes em Linux", "--sensivel", "src/video");
  assert.match(painel("projeto", repo).stdout, /testes em Linux/);
  assert.match(painel("conferir", iniciar(), "--pasta", repo, "--base", "main").stdout, /Risco alto/);
});

test("medir soma esperas, bloqueios e o que escapou, e ignora os arquivos pessoais", () => {
  const id = criar("--projeto", "C:/x/so-medir");
  painel("objetivo", id, "--texto", "x", "--criterio", "y", ...RISCO);
  painel("achado", id, "--tipo", "bloqueante", "--texto", "a", "--estado", "descartado");
  painel("escapou", id, "--texto", "quebrou depois");
  writeFileSync(join(pasta, "papeis.json"), readFileSync(join(import.meta.dirname, "skills", "fabrica", "papeis.json")));
  const saida = painel("medir").stdout;
  assert.match(saida, /so-medir: 0 de 0[\s\S]*esperando você: 1 em 1[\s\S]*reais da revisão: 0; falsos: 1[\s\S]*entrega: 1/);
});

test("execução de uma versão anterior continua sem as travas novas", () => {
  const id = iniciar();
  const { risco, motivoRisco, chamadas, esperas, pedido, ...antiga } = ler(id);
  writeFileSync(join(pasta, `${id}.json`), JSON.stringify(antiga));
  for (const etapa of ["planejar", "construir", "verificar", "revisar"]) painel("etapa", id, etapa, "feita");
  painel("rodar", id, "--", "node", "--version");
  assert.equal(painel("encerrar", id, "pronta", "--sem-atrito").status, 0);
});

test("o relato de atrito sai sem dados do projeto e só é enviado com repositório configurado", () => {
  const id = /ID: (\S+)/.exec(painel("iniciar", "--titulo", "Teste", "--projeto", "C:/x/LojaSecreta").stdout)![1]!;
  assert.match(painel("atrito", id, "--chave", "lojasecreta-caiu", "--texto", "x").stderr, /título público/);
  painel("atrito", id, "--chave", "painel-cai-apos-comando", "--texto", "Na LojaSecreta o painel caiu, ver https://x.com/a", "--sugestao", "Rodar em segundo plano");
  const previa = painel("feedback", id).stdout;
  assert.match(previa, /\[atrito\] painel-cai-apos-comando/);
  assert.match(previa, /Na <projeto> o painel caiu, ver <link>/);
  assert.equal(anonimizar("A Secreta caiu na loja, e a web não", "secreta-loja-web"), "A <projeto> caiu na <projeto>, e a web não", "parte do nome também identifica");
  assert.equal(anonimizar("Acme Pay perdeu o payload", "acme-pay-api"), "<projeto> <projeto> perdeu o payload", "nome curto, só como palavra inteira");
  assert.match(painel("feedback", id, "--enviar").stderr, /Nenhum repositório/);
  assert.ok(!ler(id).atritos[0].enviado);
  assert.equal(painel("encerrar", id, "parada").status, 0);
});

test("anonimiza caminhos, arquivos, e-mails, issues e commits", () => {
  const limpo = anonimizar("em C:\\Users\\Fulano\\app\nsrc/telas/Login.test.tsx:42 de a@b.com, #45, fbd1c0a, /home/fulano/app", "app");
  assert.equal(limpo, "em <caminho>\n<arquivo> de <email>, #N, <commit>, <caminho>");
});

test("rodar entrega os argumentos inteiros e aceita uma linha de shell", () => {
  const id = iniciar();
  const args = ["a  b (c)", 'com "aspas"', "it's", "fim\\"];
  assert.deepEqual(JSON.parse(painel("rodar", id, "--", "node", "-p", "JSON.stringify(process.argv.slice(1))", ...args).stdout), args);
  assert.match(painel("rodar", id, "--", "node --version && node --version").stdout, /^v\S+\s+v\S+\s*$/);
});

test("no Windows, recusa argumento que o cmd trocaria por uma variável", { skip: process.platform !== "win32" }, () => {
  assert.match(painel("rodar", iniciar(), "--", "node", "-p", "1", "%USERNAME%").stderr, /trocaria %USERNAME%/);
});

test("recusa etapa, estado e ID inválidos", () => {
  const id = iniciar();
  assert.match(painel("etapa", id, "voar", "feita").stderr, /Etapa inválido/);
  assert.match(painel("etapa", id, "construir", "ok").stderr, /Estado inválido/);
  assert.match(painel("etapa", "../segredo", "construir", "feita").stderr, /ID inválido/);
});

test("esconde credenciais conhecidas", () => {
  assert.equal(ocultar("API_KEY=abcdef123456"), "API_KEY=***");
  assert.equal(ocultar("senha=12345"), "senha=***");
  assert.equal(ocultar('senha="minha senha de teste" e segue'), "senha=*** e segue");
  assert.equal(ocultar('{"token":"abc def","x":1}'), '{"token":***,"x":1}');
  assert.equal(ocultar("postgres://app:segredo@127.0.0.1/db"), "postgres://app:***@127.0.0.1/db");
  assert.equal(ocultar("senha=abc e segue"), "senha=*** e segue");
  assert.equal(ocultar('{"password":"abc\\"resto123","x":1}'), '{"password":***,"x":1}');
  for (const normal of ["a tela pede senha: não abre", "http://127.0.0.1:8080/a", "token: sim", 'Unexpected token: "}" at line 5', "PASS token: 3 tests passed", "filter(token=>ok)"]) assert.equal(ocultar(normal), normal);
  assert.equal(ocultar("Authorization: Bearer exemplo123456"), "Authorization: Bearer ***");
  assert.ok(!ocultar(`x ${"ghp_"}${"a".repeat(36)}`).includes("aaaa"));
});

test("a captura do teste fica no critério e só sai pelo servidor com o nome que a fábrica deu", async (t) => {
  const id = iniciar(), png = join(pasta, "tela.png"), falsa = join(pasta, "falsa.png"), telas = () => ler(id).objetivo.criterios[0].telas;
  writeFileSync(png, Buffer.from("89504e470d0a1a0a0000", "hex"));
  writeFileSync(falsa, "<script>alert(1)</script>");
  assert.match(painel("criterio", id, "1", "--prova", "visto", "--tela", falsa).stderr, /não serve como captura/);
  const aberta = iniciar(), velha = iniciar(), ilegivel = "estragado-1234";
  writeFileSync(join(pasta, `${ilegivel}.json`), "{");
  for (const outra of [aberta, velha, ilegivel, "sem-registro"]) mkdirSync(join(pasta, "telas", outra), { recursive: true });
  utimesSync(join(pasta, "telas", aberta), 1, 1);
  utimesSync(join(pasta, `${velha}.json`), 1, 1);
  assert.equal(painel("criterio", id, "1", "--prova", "visto", "--tela", png).status, 0);
  assert.deepEqual(readdirSync(join(pasta, "telas")).sort(), [aberta, id, ilegivel].sort(), "só saem as da tarefa sem novidade há um mês");
  rmSync(join(pasta, `${ilegivel}.json`));
  painel("criterio", id, "1", "--prova", "continua valendo: só mudou o texto");
  assert.match(telas()[0], /^[0-9a-f]{16}\.png$/, "a prova nova, sem captura, mantém a anterior");

  const servidor = criarServidor().listen(0, "127.0.0.1");
  t.after(() => servidor.close());
  await new Promise((r) => servidor.once("listening", r));
  const pedir = (caminho: string) => fetch(`http://127.0.0.1:${(servidor.address() as AddressInfo).port}/telas/${caminho}`, { headers: { connection: "close" } });
  const imagem = await pedir(`${id}/${telas()[0]}`);
  assert.match(imagem.headers.get("content-type")!, /^image\/png/);
  assert.deepEqual(Buffer.from(await imagem.arrayBuffer()), readFileSync(png));
  writeFileSync(join(pasta, "telas", id, "foto.png"), "x");
  for (const ruim of [`${id}/foto.png`, `${id}/0123456789abcdef.png`, `${id}/..%2f..%2f${id}.json`, `%2e%2e/${id}.json`, id]) assert.equal((await pedir(ruim)).status, 404, ruim);
});

test("o servidor só responde a endereços locais", async () => {
  const id = iniciar();
  const servidor = criarServidor().listen(0, "127.0.0.1");
  await new Promise((r) => servidor.once("listening", r));
  const { port } = servidor.address() as AddressInfo;
  const codigo = (path: string, host: string) => new Promise((ok, erro) => {
    request({ port, host: "127.0.0.1", path, headers: { host } }, (r) => { r.resume(); ok(r.statusCode); }).on("error", erro).end();
  });
  assert.equal(await codigo(`/api/execucoes/${id}`, `127.0.0.1:${port}`), 200);
  assert.equal(await codigo("/api/execucoes/..%2F..%2Fx", `127.0.0.1:${port}`), 404);
  assert.equal(await codigo("/fonte.woff2", `127.0.0.1:${port}`), 200);
  assert.equal(await codigo("/api/execucoes", "site-malicioso.com"), 403);
  servidor.close();
});
