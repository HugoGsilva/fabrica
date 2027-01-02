import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const pasta = mkdtempSync(join(tmpdir(), "fabrica-"));
process.env["FABRICA_PASTA"] = pasta;
process.env["FABRICA_PORTA"] = "0"; // Painel desligado: os testes não deixam processo aberto.
process.env["FABRICA_REPO"] = ""; // Nenhum teste publica nada.
const { anonimizar, ciVerde, criarServidor, ocultar, pendencias, principal } = await import("./skills/fabrica/painel.ts");
const { destino, git, permissao } = await import("./skills/fabrica/projeto.ts");
after(() => rmSync(pasta, { recursive: true, force: true }));

const painel = (...args: string[]) => spawnSync(process.execPath, [join(import.meta.dirname, "skills", "fabrica", "painel.ts"), ...args], { encoding: "utf8" });
const RISCO = ["--risco", "normal", "--motivo", "bug comum"];
const criar = () => /ID: (\S+)/.exec(painel("iniciar", "--titulo", "Teste").stdout)![1]!;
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
function trabalhar(id: string, arquivo = "Botao.tsx"): void {
  for (const etapa of ["planejar", "construir"]) painel("etapa", id, etapa, "feita", "--ia", "gemini");
  painel("rodar", id, "--pega-bug", "soma quebrada", "--", "node", "-e", "console.log('soma quebrada'); process.exit(1)");
  painel("conferir", id, "--pasta", repositorio(arquivo, 5), "--base", "main");
  painel("rodar", id, "--", "node", "--version");
  if (!ler(id).acesso) painel("teste", id, "--prova", "fluxo exercitado");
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

test("só constrói com o objetivo confirmado, e só termina com prova em cada critério", () => {
  const id = criar();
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
  painel("rodar", id, "--", "node", "--version");
  assert.match(painel("encerrar", id, "pronta", "--sem-atrito").stderr, new RegExp(`não foi lido por outra IA.*${revisado}\\.\\.HEAD`));

  assert.match(painel("encerrar", id, "pronta", "--sem-atrito", "--sem-releitura", "").stderr, /precisa de um motivo/);
  painel("teste", id, "--prova", "fluxo exercitado novamente");
  const dispensada = painel("encerrar", id, "pronta", "--sem-atrito", "--sem-releitura", "só trouxe a main");
  assert.equal(dispensada.status, 0);
  assert.match(dispensada.stdout, /Sem releitura do último commit: só trouxe a main/);

  const relida = iniciar();
  trabalhar(relida);
  commitar(relida);
  painel("rodar", relida, "--", "node", "--version");
  painel("teste", relida, "--prova", "fluxo exercitado novamente");
  painel("chamar", relida, "revisar");
  assert.match(painel("encerrar", relida, "pronta", "--sem-atrito").stderr, /etapa pendente: revisar/, "pedir a releitura não basta");
  painel("etapa", relida, "revisar", "feita");
  assert.equal(painel("encerrar", relida, "pronta", "--sem-atrito").status, 0);
});

test("a CI verde do mesmo commit cobre só a checagem local que falhou", () => {
  const verde = { name: "testes", workflowName: "CI", startedAt: "2026-01-02", conclusion: "SUCCESS" };
  const pr = (...statusCheckRollup: object[]) => ({ headRefOid: "abc", statusCheckRollup });
  assert.ok(ciVerde(pr(verde, { name: "deploy", conclusion: "SKIPPED" }, { context: "robo", state: "SUCCESS" }), "abc"));
  assert.ok(ciVerde(pr(verde, { ...verde, startedAt: "2026-01-01", conclusion: "CANCELLED" }), "abc"), "vale a execução mais nova");
  assert.ok(!ciVerde(pr(verde), "def"), "CI de outro commit");
  assert.ok(!ciVerde(pr(), "abc"), "sem checagem");
  assert.ok(!ciVerde(pr(verde, { name: "lint", conclusion: "FAILURE" }), "abc"));
  assert.ok(!ciVerde(pr(verde, { name: "lint", conclusion: "" }), "abc"), "ainda rodando");
  assert.ok(!ciVerde(pr(verde, { name: "testes", workflowName: "CI", conclusion: "" }), "abc"), "nova tentativa na fila");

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

test("login adiado não trava o plano, mas sessão sem teste não libera a entrega", () => {
  const id = criar();
  assert.equal(painel("acesso", id, "adiado").status, 0);
  painel("objetivo", id, "--texto", "Exportar", "--criterio", "CSV abre", ...RISCO, "--contestado", "segue", "--claro");
  assert.equal(ler(id).esperas, 0);
  assert.equal(ler(id).objetivo.confirmado, false);
  assert.equal(painel("etapa", id, "construir", "andando").status, 0);
  trabalhar(id);
  assert.match(painel("teste", id, "--prova", "CSV abre").stderr, /acesso/);
  assert.match(painel("encerrar", id, "pronta", "--sem-atrito").stderr, /acesso/);
  painel("etapa", id, "verificar", "aguardando", "--nota", "login");
  painel("etapa", id, "verificar", "aguardando", "--nota", "login");
  painel("acesso", id, "pronto");
  painel("etapa", id, "verificar", "feita");
  assert.equal(ler(id).esperas, 1);
  assert.ok(ler(id).interrupcoes[0].fim >= ler(id).interrupcoes[0].inicio);
  assert.match(painel("medir", "--piloto").stdout, /login/);
  assert.match(painel("encerrar", id, "pronta", "--sem-atrito").stderr, /teste final/);
  assert.equal(painel("teste", id, "--prova", "CSV abre").status, 0);
  painel("acesso", id, "solicitado");
  assert.equal(ler(id).teste, undefined, "a sessão expirou, é preciso testar de novo");
  painel("acesso", id, "pronto");
  assert.equal(painel("teste", id, "--prova", "CSV abre").status, 0);
  commitar(id);
  assert.match(painel("encerrar", id, "pronta", "--sem-atrito").stderr, /teste final/);
});

test("o endereço de login fica no perfil, sem credenciais de sessão", () => {
  const repo = repositorio("Tela.ts", 2);
  for (const url of ["https://ana:senha@site.test", "https://site.test/?key=abc", "https://site.test/#x", "file:///etc"]) {
    assert.notEqual(painel("projeto", repo, "--login", url).status, 0);
  }
  assert.equal(painel("projeto", repo, "--login", "https://site.test/login").status, 0);
  assert.match(painel("projeto", repo).stdout, /site.test\/login/);
  assert.notEqual(painel("projeto", repo, "--observacao", "Cookie: sid=xyzabc").status, 0);
});

test("permissão por projeto respeita só PR, sem deploy, troca de origem e a própria Fábrica", () => {
  const repo = repositorio("Tela.ts", 2);
  git(repo, "remote", "add", "origin", "git@github.com:Exemplo/produto.git");
  const perfil = { entrega: permissao(repo, "producao", "automatico", ["suite"]) };
  assert.equal(perfil.entrega.repositorio, "exemplo/produto");
  assert.equal(destino(repo, perfil, "producao"), "producao");
  assert.equal(destino(repo, perfil, "merge"), "pr");
  assert.equal(destino(repo, perfil, "pr"), "pr");
  assert.equal(destino(repo, undefined, "producao"), "pr");
  assert.throws(() => permissao(repo, "merge", "automatico", ["suite"]), /publica/);
  assert.throws(() => permissao(repo, "merge", "separado", []), /--check/);
  assert.match(painel("projeto", repo, "--autonomia", "merge").stderr, /autorização explícita/);
  perfil.entrega.deploy = "separado";
  assert.equal(destino(repo, perfil, "merge"), "merge");
  git(repo, "remote", "set-url", "origin", "https://github.com/HugoGsilva/fabrica.git");
  assert.equal(destino(repo, perfil, "producao"), "pr");
  assert.throws(() => permissao(repo, "merge", "nenhum", ["suite"]), /Só uma pessoa/);
  perfil.entrega.repositorio = "hugogsilva/fabrica";
  assert.equal(destino(repo, perfil, "producao"), "pr");
  git(repo, "remote", "set-url", "origin", "https://github.com/exemplo/fork.git");
  mkdirSync(join(repo, "skills", "fabrica"), { recursive: true });
  writeFileSync(join(repo, "skills", "fabrica", "SKILL.md"), "name: fabrica");
  assert.throws(() => permissao(repo, "merge", "nenhum", ["suite"]), /Só uma pessoa/);
});

test("do teste à publicação, só libera o PR e o commit medidos e respeita revogação", async () => {
  const repo = repositorio("Botao.tsx", 3);
  git(repo, "remote", "add", "origin", "https://github.com/exemplo/app.git");
  git(repo, "update-ref", "refs/remotes/origin/main", "main");
  const configurar = ["projeto", repo, "--autonomia", "producao", "--autorizado", "--deploy", "automatico", "--check", "suite"];
  await principal(configurar);
  const restrita = /ID: (\S+)/.exec(painel("iniciar", "--projeto", repo, "--titulo", "Sem publicação", "--limite", "merge").stdout)![1]!;
  await principal(["objetivo", restrita, "--texto", "Tela", "--criterio", "Abre", ...RISCO, "--claro", "--contestado", "segue"]);
  assert.equal(ler(restrita).entrega.destino, "pr");
  await principal(["limitar", restrita, "pr"]);
  await assert.rejects(() => principal(["limitar", restrita, "merge"]), /reduzir/);
  const id = /ID: (\S+)/.exec(painel("iniciar", "--projeto", repo, "--titulo", "Corrigir botão").stdout)![1]!;
  const head = git(repo, "rev-parse", "HEAD")!, base = git(repo, "rev-parse", "main")!;
  const pr = {
    headRefOid: head, baseRefOid: base, baseRefName: "main", isDraft: false, isCrossRepository: false,
    mergeStateStatus: "CLEAN", state: "OPEN", reviewDecision: "", mergeCommit: { oid: "1234" },
    statusCheckRollup: [{ name: "suite", conclusion: "SUCCESS" }, { name: "lint", conclusion: "SUCCESS" }],
  };
  const conversas = { pageInfo: { hasNextPage: false }, nodes: [{ isResolved: true }] };
  const consultar = (args: string[]) => {
    if (args[0] === "pr") {
      assert.deepEqual(args.slice(0, 5), ["pr", "view", "17", "--repo", "github.com/exemplo/app"]);
      return JSON.stringify(pr);
    }
    assert.equal(args[1], "graphql");
    return JSON.stringify({ data: { repository: {
      nameWithOwner: "Exemplo/App", defaultBranchRef: { name: "main" },
      pullRequest: { headRefOid: head, baseRefOid: base, reviewThreads: conversas },
    } } });
  };
  const executar = (acao: string, ...args: string[]) => principal([acao, id, ...args], consultar);
  const liberar = () => executar("liberar", "--pr", "17");
  const fechar = () => executar("encerrar", "pronta", "--sem-atrito");
  await executar("objetivo", "--texto", "Botão", "--criterio", "Abre", "--risco", "baixo", "--motivo", "tela");
  assert.equal(ler(id).entrega.destino, "producao");
  await executar("etapa", "construir", "feita", "--ia", "gemini");
  await executar("conferir", "--pasta", repo);
  await executar("criterio", "1", "--prova", "abriu");
  await executar("rodar", "--", "node", "--version");
  await executar("etapa", "verificar", "feita");
  await executar("chamar", "revisar", "--disponiveis", "codex,antigravity");
  await assert.rejects(liberar, /pendente: revisar/);
  await executar("etapa", "revisar", "feita");
  await assert.rejects(liberar, /teste final/);
  await executar("teste", "--prova", "abriu na tela");
  await assert.rejects(fechar, /merge ainda/);
  await executar("etapa", "entregar", "aguardando", "--nota", "decisão de escopo");
  await assert.rejects(liberar, /etapas/);
  await executar("etapa", "entregar", "andando");
  assert.ok(ler(id).interrupcoes.at(-1).fim);
  await executar("achado", "--tipo", "bloqueante", "--texto", "erro");
  await assert.rejects(liberar, /bloqueante/);
  await executar("achado", "--id", "1", "--estado", "resolvido");
  pr.statusCheckRollup[0]!.conclusion = "SKIPPED";
  await assert.rejects(liberar, /CI obrigatória/);
  pr.statusCheckRollup[0]!.conclusion = "SUCCESS";
  pr.reviewDecision = "CHANGES_REQUESTED";
  await assert.rejects(liberar, /revisões/);
  pr.reviewDecision = "";
  pr.headRefOid = base;
  await assert.rejects(liberar, /outro commit/);
  pr.headRefOid = head;
  pr.baseRefOid = head;
  await assert.rejects(liberar, /Base ou PR/);
  pr.baseRefOid = base;
  conversas.nodes[0]!.isResolved = false;
  await assert.rejects(liberar, /conversas/);
  conversas.nodes[0]!.isResolved = true;
  await principal(["projeto", repo, "--autonomia", "pr"]);
  await assert.rejects(liberar, /autorização mudou/);
  await principal(configurar);
  await liberar();
  assert.equal(ler(id).entrega.liberado.commit, head);
  await assert.rejects(() => executar("integrado"), /não confirmou/);
  pr.state = "MERGED";
  await executar("integrado");
  git(repo, "update-ref", "refs/remotes/origin/main", head);
  await assert.rejects(fechar, /monitoramento/);
  await assert.rejects(() => executar("publicado", "--versao", "v1"), /--prova/);
  const publicar = (versao: string) => executar("publicado", "--versao", versao, "--esperada", "v2", "--prova", "botão abriu", "--monitoramento", "sem erros em 10 min");
  await assert.rejects(() => publicar("v1"), /versão no ar/);
  await publicar("v2");
  await fechar();
  assert.equal(ler(id).estado, "pronta");
});

test("medir soma esperas, bloqueios e o que escapou, e ignora os arquivos pessoais", () => {
  const id = /ID: (\S+)/.exec(painel("iniciar", "--titulo", "Medida", "--projeto", "C:/x/so-medir").stdout)![1]!;
  painel("objetivo", id, "--texto", "x", "--criterio", "y", ...RISCO);
  painel("achado", id, "--tipo", "bloqueante", "--texto", "a", "--estado", "descartado");
  painel("escapou", id, "--texto", "quebrou depois");
  writeFileSync(join(pasta, "papeis.json"), readFileSync(join(import.meta.dirname, "skills", "fabrica", "papeis.json")));
  const saida = painel("medir").stdout;
  assert.match(saida, /so-medir: 0 de 0[\s\S]*esperando você: 1 em 1[\s\S]*reais da revisão: 0; falsos: 1[\s\S]*entrega: 1/);
});

test("execução de uma versão anterior continua sem as travas novas", () => {
  const id = iniciar();
  const { risco, motivoRisco, chamadas, esperas, ...antiga } = ler(id);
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
  assert.equal(ocultar("Authorization: Bearer exemplo123456"), "Authorization: Bearer ***");
  assert.ok(!ocultar(`x ${"ghp_"}${"a".repeat(36)}`).includes("aaaa"));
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
