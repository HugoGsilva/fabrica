import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, test } from "node:test";
import type { Execucao } from "./skills/fabrica/registro.ts";

const pasta = mkdtempSync(join(tmpdir(), "fabrica-fila-")), falso = join(pasta, "t3.mjs"), anotado = join(pasta, "chamadas");
Object.assign(process.env, { FABRICA_PASTA: pasta, FABRICA_PORTA: "0", FABRICA_REPO: "", FABRICA_T3: falso });
delete process.env["T3CODE_THREAD_ID"];
const { lerConfig } = await import("./skills/fabrica/equipe.ts");
const { andarFila, porNaFila, resumoDaFila } = await import("./skills/fabrica/fila.ts");
const { acompanharPrs, destravarFila } = await import("./skills/fabrica/prs.ts");
const { montarCartao } = await import("./skills/fabrica/quadro.ts");
const { FALHAS, gravar, ler, mudar, todas, travar } = await import("./skills/fabrica/registro.ts");
const { vigiar } = await import("./skills/fabrica/vigia.ts");
after(() => rmSync(pasta, { recursive: true, force: true }));
afterEach(() => { delete process.env["FABRICA_GH"]; });
beforeEach(() => readdirSync(pasta).forEach((f) => rmSync(join(pasta, f), { recursive: true, force: true })));
const config = lerConfig(pasta);

const script = join(import.meta.dirname, "skills", "fabrica", "painel.ts");
const painel = (env: Record<string, string>, ...args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env: { ...process.env, ...env } });
/** O mesmo comando, sem esperar por ele. */
const emParalelo = (...args: string[]) => new Promise<{ status: number | null; erro: string }>((ok) => {
  const comando = spawn(process.execPath, [script, ...args]);
  let erro = "";
  comando.stderr.on("data", (d) => { erro += d; });
  comando.once("close", (status) => ok({ status, erro }));
});

/** Um `t3` de mentira: abre uma conversa por execução e anota o que recebeu. Não abre a que tiver `recusa` no título, e abre sem responder a que tiver `muda`. Com `semLista`, não diz quais conversas existem. `pendentes` é o que cada tarefa espera. */
function t3({ sobras = {}, recusa = "ninguém", muda = "ninguém", demora = 0, semLista = false, erro = "", status = "running", guardada = false, pendentes = {} }: { sobras?: Record<string, number>; recusa?: string; muda?: string; demora?: number; semLista?: boolean; erro?: string; status?: string; guardada?: boolean; pendentes?: Record<string, object[]> } = {}): void {
  const contas = Object.entries(sobras).map(([driver, remainingPercent]) => ({ driver, limits: { windows: [{ label: "Weekly", remainingPercent }] } }));
  writeFileSync(falso, `import { appendFileSync, existsSync, readFileSync } from "node:fs";
const args = process.argv.slice(2), tem = (texto) => args.join().includes(texto), anotado = ${JSON.stringify(anotado)};
if (args[0] === "usage") console.log(JSON.stringify({ accounts: ${JSON.stringify(contas)} }));
else if (args[1] === "show") console.log(JSON.stringify({ thread: { status: ${JSON.stringify(status)}, providerInstanceId: "codex" }, error: ${JSON.stringify(erro)} }));
else if (args[1] === "list" && ${semLista}) process.exit(1);
else if (args[1] === "list") console.log(JSON.stringify((existsSync(anotado) ? readFileSync(anotado, "utf8").trim().split("\\n") : []).map((l) => JSON.parse(l)).filter((c) => c.abriu).reverse().map((c) => ({ threadId: "conversa-" + c.id, title: c.args[5], status: ${JSON.stringify(status)}, settled: ${guardada}, ...${JSON.stringify(pendentes)}[c.id] && { status: "waiting", pendingBackgroundTasks: ${JSON.stringify(pendentes)}[c.id] } }))));
else {
  const texto = readFileSync(0, "utf8"), id = /execução (\\S+)/.exec(texto)[1];
  appendFileSync(anotado, JSON.stringify({ id, args, texto, abriu: !tem(${JSON.stringify(recusa)}) }) + "\\n");
  await new Promise((r) => setTimeout(r, ${demora}));
  if (tem(${JSON.stringify(recusa)}) || tem(${JSON.stringify(muda)})) process.exit(1);
  console.log(JSON.stringify({ threadId: "conversa-" + id }));
}`);
}
const abertas = (): { id: string; args: string[]; texto: string }[] => (existsSync(anotado) ? readFileSync(anotado, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
const valor = (args: string[], opcao: string) => args[args.indexOf(opcao) + 1];

/** Um `gh` de mentira: só conhece os PRs do dono/loja que recebeu. */
function github(prs: Record<number, { entrou?: boolean; fechado?: boolean; conflito?: boolean; commit?: string; juntou?: string }>, demora = 0): void {
  const gh = join(pasta, "gh.mjs"), completos = Object.fromEntries(Object.entries(prs).map(([numero, { entrou = false, fechado = false, conflito = false, commit = "x", juntou = "x" }]) => [
    `repos/dono/loja/pulls/${numero}`,
    { state: entrou || fechado ? "closed" : "open", merged: entrou, mergeable: entrou ? null : !conflito, merge_commit_sha: juntou, head: { sha: commit } },
  ]));
  writeFileSync(gh, `const pr = ${JSON.stringify(completos)}[process.argv.at(-1)];
await new Promise((r) => setTimeout(r, ${demora}));
if (process.argv[2] !== "api" || !pr) process.exit(1);
console.log(JSON.stringify(pr));`);
  process.env["FABRICA_GH"] = gh;
}
/** Um repositório de verdade, que é o próprio `origin`. `juntar` faz um commit na branch e devolve o número dele. */
function repositorio(): { repo: string; git: (...args: string[]) => string; juntar: (branch: string) => string } {
  const repo = mkdtempSync(join(pasta, "repo-")), git = (...args: string[]) => {
    const r = spawnSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" });
    assert.equal(r.status, 0, args.join(" "));
    return r.stdout.trim();
  };
  const juntar = (branch: string) => {
    git("switch", "--force-create", branch);
    git("commit", "--allow-empty", "-m", branch);
    return git("rev-parse", "HEAD");
  };
  git("init", "-b", "main");
  juntar("main");
  git("remote", "add", "origin", repo);
  return { repo, git, juntar };
}
const daCi = (pr: number) => ({ provas: [{ comando: `gh pr checks ${pr} --repo dono/loja`, codigo: 0, saida: "", ms: 1, quando: 1 }] });

let quantas = 0;
const objetivo = { texto: "Abrir", criterios: [{ texto: "Abre" }], confirmado: true };
/** Uma tarefa planejada, com o sim do usuário. */
function tarefa(mudar: Partial<Execucao> = {}): string {
  const id = `tarefa${String(++quantas).padStart(2, "0")}-t`;
  gravar({
    id, titulo: `Tarefa ${quantas}`, projeto: "loja", pasta, inicio: Date.now(), estado: "andando", risco: "normal", provas: [], achados: [], pedido: { original: "x", texto: "x" }, objetivo,
    etapas: ["planejar", "construir", "verificar", "revisar", "entregar"].map((nome, i) => ({ nome, estado: i ? "espera" : "feita" })), ...mudar,
  });
  return id;
}
function naFila(mudar?: Partial<Execucao>): string {
  const id = tarefa(mudar);
  porNaFila(id);
  return id;
}
const noQuadro = (id: string) => montarCartao({ ...ler(id), mexeu: Date.now() }, undefined, undefined, undefined, Date.now())!;
/** Como se a espera até a próxima tentativa já tivesse passado. */
const passarOTempo = (id: string) => mudar(id, (e) => { e.fila!.quando = 0; });

test("só entra na fila o que pode ir até o fim sem perguntar nada", () => {
  assert.throws(() => naFila({ pedido: null }), /ainda não pode sair/);
  assert.throws(() => naFila({ objetivo: { ...objetivo, confirmado: false } }), /ainda não pode sair/);
  assert.throws(() => naFila({ estado: "pronta" }), /já foi encerrada/);
  assert.throws(() => naFila({ thread: "de-outro" }), /já anda em outra conversa/);
  naFila({ risco: "baixo", objetivo: { ...objetivo, confirmado: false } });
  const boa = tarefa({ thread: "planejou" }), ruim = tarefa({ pedido: null });
  t3();
  writeFileSync(join(pasta, "painel.json"), JSON.stringify({ juntas: 9 }));
  const r = painel({ T3CODE_THREAD_ID: "planejou" }, "fila", ruim, boa);
  assert.equal(r.status, 1);
  assert.match(r.stderr, new RegExp(`^${ruim} ainda não pode sair`));
  assert.equal(ler(boa).thread, `conversa-${boa}`, "a recusa de uma não segura as outras");
});

test("as tarefas se dividem entre as assinaturas até encher a máquina, e a próxima entra quando uma termina", async () => {
  t3();
  const ids = [naFila({ titulo: 'Trocar "nome" & %PATH%' }), naFila(), naFila(), naFila(), naFila()];
  assert.equal((await andarFila(config, 4)).length, 4);
  assert.deepEqual(abertas().map((c) => c.id), ids.slice(0, 4));
  assert.equal(new Set(abertas().map((c) => valor(c.args, "--provider"))).size, 4, "a reserva também leva uma");
  const [{ args, texto }] = abertas() as [ReturnType<typeof abertas>[number]];
  assert.deepEqual([valor(args, "--title"), valor(args, "--worktree")], [`Fábrica: Trocar nome PATH (${ids[0]})`, "origin/main"]);
  assert.match(texto, /SKILL\.md[\s\S]*de outra conversa\? Então não é mais sua: encerre/);
  assert.deepEqual([ler(ids[0]!).thread, ler(ids[0]!).fila], [`conversa-${ids[0]}`, undefined]);
  assert.equal(await resumoDaFila(4), "Andando: 4 de 4. Na fila: 1.");
  assert.deepEqual(await andarFila(config, 4), [], "sem vaga, a quinta espera");

  const planejando = [tarefa({ thread: "uma" }), tarefa({ thread: "uma" })];
  assert.equal(await resumoDaFila(4), "Andando: 5 de 4. Na fila: 1.", "a conversa que planeja várias conta uma vez");
  planejando.forEach((id) => mudar(id, (e) => { e.estado = "parada"; }));
  writeFileSync(join(pasta, "painel.json"), JSON.stringify({ juntas: 4 }));
  assert.match(painel({}, "encerrar", ids[1]!, "parada", "--sem-atrito").stdout, new RegExp(`${ids[4]}: aberta com`));
  assert.equal(painel({}, "fila").stdout.trim(), "Andando: 4 de 4. Na fila: 0.");
});

test("quem espera o usuário não segura a vaga, e a IA com pouco limite não começa uma tarefa", async () => {
  const esperando = tarefa({ thread: "x" });
  mudar(esperando, (e) => { e.etapas[1]!.estado = "aguardando"; });
  t3({ sobras: { claudeAgent: 10, codex: 15, antigravity: 3, cursor: 80 } });
  naFila();
  assert.match((await andarFila(config, 1)).join(), /aberta com grok/);
  t3({ sobras: { claudeAgent: 3, codex: 15, antigravity: 3, cursor: 3 } });
  naFila();
  assert.match((await andarFila(config, 2)).join(), /aberta com codex/, "sem ninguém folgado, vale quem está de pé");
});

test("quem só espera a CI deixa a vaga livre, sem juntar gente demais", async () => {
  const ci = { taskId: "pull-request-watch:github.com/dono/loja#7", kind: "monitor", awaited: true }, ajudante = { taskId: "revisar", kind: "subagent", awaited: true };
  t3();
  const ids = Array.from({ length: 6 }, () => naFila()), [primeira] = ids as [string];
  assert.equal((await andarFila(config, 2)).length, 2);
  t3({ pendentes: { [primeira]: [ci, ajudante] } });
  assert.deepEqual(await andarFila(config, 2), [], "uma IA ainda trabalha para ela");
  t3({ pendentes: { [primeira]: [ci] } });
  assert.match((await andarFila(config, 2)).join(), new RegExp(`^${ids[2]}: aberta`));
  assert.equal(await resumoDaFila(2), "Andando: 2 de 2, e 1 só esperando a CI. Na fila: 3.");
  t3({ pendentes: Object.fromEntries(ids.map((id) => [id, [ci]])) });
  await andarFila(config, 2);
  assert.equal(await resumoDaFila(2), "Andando: 0 de 2, e 4 só esperando a CI. Na fila: 2.", "quando a CI terminar, todas acordam juntas");

  for (const pr of [7, 8]) tarefa({ estado: "pronta", fim: pr, thread: `do-${pr}`, ...daCi(pr) });
  github({ 7: { conflito: true }, 8: { conflito: true } });
  t3({ status: "completed", pendentes: Object.fromEntries(ids.map((id) => [id, [ci]])) });
  assert.match((await acompanharPrs(2)).join(), /^tarefa\d+-t: o PR #7 ficou em conflito, e a tarefa voltou a andar$/, "o conflito passa uma além do teto, e não duas");
});

test("a tarefa que o T3 não abre tenta de novo, não segura as outras e acaba chamando o usuário", async () => {
  t3({ recusa: "Travada" });
  const ruim = naFila({ titulo: "Travada" }), boa = naFila();
  assert.match((await andarFila(config, 3)).join(), new RegExp(`^${ruim}: o T3 não abriu`));
  assert.equal(abertas().length, 1, "com o T3 fora do ar, as outras não gastam as tentativas delas");
  assert.match((await andarFila(config, 3)).join(), new RegExp(`^${boa}: aberta`));
  assert.deepEqual([noQuadro(ruim).coluna, noQuadro(ruim).naFila], ["planejar", true]);
  for (let vez = 2; vez <= FALHAS + 1; vez++) {
    passarOTempo(ruim);
    await andarFila(config, 3);
  }
  assert.equal(abertas().filter((c) => c.id === ruim).length, FALHAS);
  assert.equal(noQuadro(ruim).coluna, "voce");
});

test("a conversa que abriu sem responder é encontrada, e não abre outra no lugar", async () => {
  t3({ muda: "Muda" });
  const mudas = [naFila({ titulo: "Muda" }), naFila({ titulo: "Muda" })];
  await andarFila(config, 3);
  await andarFila(config, 3);
  assert.deepEqual(abertas().map((c) => c.id), mudas);
  t3({ semLista: true });
  for (let vez = 2; vez <= FALHAS; vez++) {
    passarOTempo(mudas[0]!);
    assert.match((await andarFila(config, 3)).join(), /o T3 não abriu/);
  }
  assert.equal(abertas().length, 2, "sem saber se ela já existe, não abre outra");
  t3();
  porNaFila(mudas[0]!);
  passarOTempo(mudas[1]!);
  assert.equal((await andarFila(config, 3)).filter((x) => x.includes("já tinha aberto")).length, 2);
  assert.deepEqual(mudas.map((id) => ler(id).thread), mudas.map((id) => `conversa-${id}`), "o mesmo título não confunde as duas");
  for (const [vez, fim] of [{ guardada: true }, { status: "cancelled" }].entries()) {
    const id = naFila({ titulo: "Muda" });
    t3({ muda: "Muda" });
    await andarFila(config, 9);
    t3(fim);
    passarOTempo(id);
    assert.match((await andarFila(config, 9)).join(), /aberta com/, `não volta para a que não anda mais (${vez})`);
  }
});

test("a conversa que ficou sem a cópia do código devolve a tarefa, e dá para pôr na fila de novo", async () => {
  t3({ erro: "Workspace preparation failed during provision worktree: no space left", status: "failed" });
  const id = naFila();
  await andarFila(config, 3);
  assert.match((await vigiar(pasta, config, todas)).join(), /precisa de você/);
  assert.equal(noQuadro(id).coluna, "voce");
  assert.deepEqual(await andarFila(config, 3), [], "não insiste sozinha, nem volta para a conversa quebrada");
  porNaFila(id);
  assert.match((await andarFila(config, 3)).join(), /aberta com/);
});

test("o comando que morre abrindo a conversa não perde a tarefa", async () => {
  const id = tarefa();
  for (const opcoes of [{ recusa: "Tarefa" }, {}]) {
    t3({ ...opcoes, demora: 1000 });
    const antes = abertas().length, comando = spawn(process.execPath, [script, "fila", id], { stdio: "ignore" });
    while (abertas().length === antes) await new Promise((r) => setTimeout(r, 20));
    comando.kill("SIGKILL");
    await new Promise((r) => comando.once("exit", r));
    t3();
    assert.deepEqual(await andarFila(config, 3), [], "espera a hora de tentar de novo");
    passarOTempo(id);
  }
  assert.match((await andarFila(config, 3)).join(), /já tinha aberto/);
  assert.equal(ler(id).thread, `conversa-${id}`);
  const assumida = naFila();
  assert.equal(painel({ T3CODE_THREAD_ID: "assumiu" }, "etapa", assumida, "construir", "andando").status, 0);
  assert.deepEqual([ler(assumida).thread, ler(assumida).fila], ["assumiu", undefined]);
});

test("a tarefa que mudou enquanto a conversa abria não muda de dono", async () => {
  t3({ demora: 1500 });
  const encerrada = naFila(), abrindo = andarFila(config, 3);
  while (!abertas().length) await new Promise((r) => setTimeout(r, 20));
  painel({}, "encerrar", encerrada, "parada", "--sem-atrito");
  assert.match((await abrindo).join(), /encerrada ou assumida/);
  assert.deepEqual([ler(encerrada).estado, ler(encerrada).thread], ["parada", undefined]);

  const semSim = naFila({ risco: "baixo", objetivo: { ...objetivo, confirmado: false } });
  mudar(semSim, (e) => { e.risco = "normal"; e.etapas[0]!.estado = "aguardando"; });
  assert.deepEqual(await andarFila(config, 3), [], "o risco subiu: agora falta o sim");
  assert.equal(noQuadro(semSim).coluna, "voce");
});

test("uma trava esquecida e uma IA que saiu da lista não param a fila", async () => {
  t3();
  const trava = join(pasta, "fila.trava"), id = naFila({ disponiveis: ["extinta"] });
  writeFileSync(trava, String(process.ppid));
  assert.deepEqual(await andarFila(config, 3), [], "o dono está vivo");
  utimesSync(trava, 1, 1);
  assert.match((await andarFila(config, 3)).join(), new RegExp(`^${id}: aberta`));
});

test("vários comandos ao mesmo tempo abrem cada conversa uma vez, sem passar do limite", async () => {
  t3({ demora: 300 });
  const ids = [naFila(), naFila(), naFila(), naFila()];
  await Promise.all(Array.from({ length: 4 }, () => new Promise((ok) => spawn(process.execPath, [script, "fila"], { stdio: "ignore" }).once("exit", ok))));
  assert.deepEqual(abertas().map((c) => c.id), ids.slice(0, 3), "sem `painel.json`, andam três juntas");
});

test("no mesmo processo, o vigia e o botão do quadro não abrem conversas juntos", async () => {
  t3({ demora: 200 });
  const [primeira, segunda] = [naFila(), naFila()];
  await Promise.all([andarFila(config, 1), andarFila(config, 1)]);
  assert.deepEqual(abertas().map((c) => c.id), [primeira]);
  assert.match((await andarFila(config, 2)).join(), new RegExp(`^${segunda}: aberta`), "a volta seguinte anda");
});

test("quem depende de outra só sai da fila quando a outra entra na branch principal", async () => {
  t3();
  const { repo, juntar } = repositorio(), nova = (titulo: string) => tarefa({ titulo, pasta: repo });
  const base = nova("Base"), qr = nova("QR"), salvos = nova("Salvos");
  porNaFila(base);
  const r = painel({}, "fila", qr, salvos, "--depois", base);
  assert.match(r.stdout, new RegExp(`^${base}: aberta com [\\s\\S]*Andando: 1 de 3\\. Na fila: 2, das quais 2 esperando outra entrar`));
  const solta = nova("Solta"), neta = nova("Neta");
  porNaFila(neta, [solta, qr]);
  for (const [id, depois, erro] of [[solta, solta, /uma pela outra/], [base, neta, /uma pela outra/], [solta, "naoexist-t", /não existe/]] as const) assert.throws(() => porNaFila(id, [depois]), erro);
  assert.deepEqual([noQuadro(qr).frase, noQuadro(qr).naFila], ["Na fila. Começa depois de “Base”.", true]);

  const acabou = (id: string, pr: number, estado = "pronta") => mudar(id, (e) => { Object.assign(e, { estado, ...daCi(pr) }); });
  porNaFila(solta);
  github({}, 500);
  acabou(base, 7);
  assert.match(painel({}, "fila").stdout, new RegExp(`^${solta}: aberta .*\n${base}: o GitHub não disse`), "as que esperam não seguram as outras, nem o GitHub que não responde");
  acabou(solta, 8);
  github({ 7: {}, 8: {} });
  assert.match(painel({}, "fila").stdout, /^Andando: 0 de 3\. Na fila: 3, das quais 3/, "pronta não é o mesmo que ter entrado");
  acabou(base, 7, "parada");
  assert.match(noQuadro(qr).frase!, /Depende de “Base”, que não entrou/);
  github({ 7: {}, 8: { fechado: true } });
  acabou(base, 7);
  painel({}, "fila");
  assert.deepEqual([noQuadro(qr).coluna, noQuadro(neta).coluna], ["planejar", "voce"]);
  porNaFila(neta, [base, solta]);
  assert.match(noQuadro(neta).frase!, /Depende de “Solta”/, "a que não vai mais entrar aparece antes da que ainda vai");
  assert.equal(noQuadro(solta).frase, "PR #8 fechado sem entrar");
  porNaFila(neta, [qr]);
  github({ 7: { entrou: true, juntou: juntar("main") } });
  const saida = painel({}, "fila").stdout;
  assert.match(saida, new RegExp(`^${base}: o PR #7 entrou\n${qr}: aberta .*\n${salvos}: aberta .*\nAndando: 2 de 3\\. Na fila: 1, das quais 1`), "abre as duas, mas não a que ainda espera a QR");
  assert.deepEqual([ler(base).aceito!.porFora, noQuadro(base).frase], [true, "PR #7 aceito"]);

  porNaFila(neta);
  assert.match((await andarFila(config, 9)).join(), new RegExp(`^${neta}: aberta`), "sem `--depois`, ela deixa de esperar");
});

test("quem depende de outra não abre sem baixar o que a outra entregou", async () => {
  t3();
  const { repo, git, juntar } = repositorio(), filha = tarefa({ pasta: repo }), base = tarefa({ pasta: repo });
  const outroProjeto = tarefa({ pasta: repositorio().repo, aceito: { pr: 1, commit: "de-la", quando: 1 } }); // Com o mesmo nome, mas de outro dono.
  const entrou = (commit: string) => mudar(base, (e) => { e.aceito = { pr: 7, commit, quando: 1 }; });
  git("fetch", "origin");
  entrou(juntar("develop"));
  porNaFila(filha, [base, outroProjeto]);
  assert.match((await andarFila(config, 3)).join(), /ainda não tem o que a outra entregou/, "o PR entrou em outra branch");
  git("switch", "main");
  entrou(juntar("main"));
  passarOTempo(filha);
  git("remote", "set-url", "origin", join(pasta, "sumiu"));
  assert.match((await andarFila(config, 3)).join(), /ainda não tem o que a outra entregou/, "não deu para baixar");
  assert.equal(abertas().length, 0);
  passarOTempo(filha);
  git("remote", "set-url", "origin", repo);
  assert.match((await andarFila(config, 3)).join(), /aberta com/);

  const nunca = repositorio(); // Ainda não baixou nada, e a principal dele não se chama main.
  nunca.git("branch", "-m", "master");
  naFila({ pasta: nunca.repo });
  await andarFila(config, 9);
  assert.deepEqual(abertas().map((c) => valor(c.args, "--worktree")), ["origin/main", "origin/master"]);
});

test("repositórios de donos diferentes não se confundem, mesmo quando dono e nome juntos dão o mesmo texto", async () => {
  t3();
  const doGitHub = (nome: string) => {
    const { repo, git } = repositorio();
    git("remote", "set-url", "origin", `git@github.com:${nome}.git`);
    git("config", "core.sshCommand", "false"); // Nenhum teste fala com o GitHub.
    return repo;
  };
  const outra = tarefa({ pasta: doGitHub("acme/app-x"), aceito: { pr: 1, commit: "de-la", quando: 1 } });
  porNaFila(tarefa({ pasta: doGitHub("acme-app/x") }), [outra]);
  assert.match((await andarFila(config, 3)).join(), /aberta com/);
});

test("nota o merge do PR que segura a fila, mesmo de tarefa antiga ou que ainda anda", async () => {
  const antiga = tarefa({ estado: "pronta", ...daCi(11) }), andando = tarefa({ thread: "x", ...daCi(12) });
  for (const id of [antiga, andando]) porNaFila(tarefa(), [id]);
  utimesSync(join(pasta, `${antiga}.json`), 1, 1);
  github({ 11: { entrou: true }, 12: { entrou: true } });
  await destravarFila();
  assert.deepEqual([antiga, andando].map((id) => ler(id).aceito?.pr), [11, 12]);
});

test("duas ordens ao mesmo tempo não criam uma espera em círculo, nem mudam quem já está abrindo", async () => {
  t3({ demora: 1500 });
  const a = tarefa(), b = tarefa(), soltar = travar(join(pasta, "fila"));
  const ordens = [emParalelo("fila", a, "--depois", b), emParalelo("fila", b, "--depois", a)];
  await new Promise((r) => setTimeout(r, 1500)); // As duas chegam antes de qualquer uma poder gravar.
  soltar();
  const saidas = await Promise.all(ordens);
  assert.deepEqual(saidas.map((x) => x.status).sort(), [0, 1]);
  assert.match(saidas.map((x) => x.erro).join(""), /esperariam uma pela outra/);

  const c = naFila(), abrindo = andarFila(config, 3);
  while (!abertas().length) await new Promise((r) => setTimeout(r, 20));
  const tarde = await emParalelo("fila", c, "--depois", a);
  assert.match((await abrindo).join(), new RegExp(`^${c}: aberta`));
  assert.match(tarde.erro, /já anda em outra conversa/);
  assert.equal(ler(c).depois, undefined);
});

test("o PR pronto que ficou em conflito volta a andar com quem o fez, uma vez por commit", async () => {
  let agora = Date.now();
  const choque = (commit: string) => github({ 7: { conflito: true, commit }, 8: {}, 9: { conflito: true }, 10: { entrou: true } });
  const volta = (minutos = 6) => acompanharPrs(1, agora += minutos * 60_000);
  const pronta = (pr: number, mudar: Partial<Execucao> = {}) => tarefa({ estado: "pronta", fim: Date.now(), thread: `do-${pr}`, ...daCi(pr), ...mudar });
  const choca = pronta(7), ficam = [pronta(8), pronta(9, { aceito: { pr: 9, commit: "x", quando: 1 } }), pronta(9, { estado: "parada" })], entrou = pronta(10, { estado: "parada" }), ocupadas = [tarefa({ thread: "uma" }), tarefa({ thread: "outra" })];
  const parar = (id: string, estado = "parada") => mudar(id, (e) => { e.estado = estado; });

  github({});
  t3({ status: "completed" });
  assert.equal((await volta()).filter((x) => /o GitHub não disse como está/.test(x)).length, 4);
  choque("velho");
  assert.deepEqual(await volta(1), [], "só pergunta ao GitHub de cinco em cinco minutos");
  assert.deepEqual(await volta(), [`${entrou}: o PR #10 entrou`], "a máquina está cheia, mas o que o usuário juntou é anotado");
  assert.equal(noQuadro(entrou).coluna, "entregue");
  parar(ocupadas[0]!);
  t3({ status: "running" });
  assert.deepEqual(await volta(), [], "a conversa está trabalhando");
  t3({ status: "completed", recusa: "do-7" });
  assert.deepEqual([await volta(), ler(choca).estado], [[], "pronta"], "a mensagem não chegou: nada muda");
  t3({ status: "completed" });
  assert.match((await volta()).join(), new RegExp(`^${choca}: o PR #7 ficou em conflito`), "cabe uma além do limite");
  assert.deepEqual([ler(choca).estado, ler(choca).fim, ler(choca).etapas[1]!.estado], ["andando", undefined, "andando"]);
  assert.match(abertas().at(-1)!.texto, /Junte a principal/);

  parar(choca, "pronta");
  assert.deepEqual(await volta(), [], "encerrou sem resolver: o mesmo commit não volta");
  choque("novo");
  assert.equal((await volta()).length, 1);
  assert.deepEqual(ficam.map((id) => ler(id).estado), ["pronta", "pronta", "parada"]);
});
