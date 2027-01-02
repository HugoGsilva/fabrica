import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import { lerConfig } from "./skills/fabrica/equipe.ts";
import { nomeDoProjeto } from "./skills/fabrica/projeto.ts";
import type { Conversa } from "./skills/fabrica/t3.ts";
import { travar } from "./skills/fabrica/registro.ts";
import { pegarVez } from "./skills/fabrica/vez.ts";
import { decidir, lerVigia, vigiar, type Socorro, type Tarefa } from "./skills/fabrica/vigia.ts";

const raiz = mkdtempSync(join(tmpdir(), "fabrica-vigia-"));
after(() => rmSync(raiz, { recursive: true, force: true }));
const MINUTO = 60_000, agora = 1_000 * 60 * MINUTO;
const LIMITE = "You've hit your usage limit. Try again later.";

const tarefa = (etapa = "andando", mudar: Partial<Tarefa> = {}): Tarefa => ({ id: "abcdefgh-1234", estado: "andando", thread: "conversa-1", mexeu: 0, etapas: [{ estado: etapa }], ...mudar });
const conv = (mudar: Partial<Conversa> = {}): Conversa => ({ status: "completed", provider: "codex", pendentes: 0, esperaCi: false, soEsperaCi: false, arquivada: false, mexeu: agora - 5 * MINUTO, prs: [], ...mudar });
const decide = (c: Conversa, socorros: Socorro[] = [], e = tarefa()) => decidir(e, c, socorros, agora)?.tipo;
const socorro = (tipo: Socorro["tipo"], minutos: number, de = "codex"): Socorro => ({ tipo, de, quando: agora - minutos * MINUTO, motivo: "x" });

test("IA que caiu: troca se for limite, tenta uma vez se for tropeço e avisa depois de três quedas", () => {
  assert.equal(decide(conv({ status: "failed", erro: LIMITE })), "trocar");
  assert.equal(decide(conv({ status: "failed", erro: "You do not have a valid license of this product." })), "trocar");
  assert.equal(decide(conv({ status: "failed", erro: "stream disconnected" })), "continuar");
  assert.equal(decide(conv({ status: "failed", erro: "stream disconnected" }), [socorro("continuar", 5)]), "trocar");
  assert.equal(decide(conv({ status: "failed", erro: LIMITE }), [socorro("trocar", 30, "a"), socorro("trocar", 20, "b"), socorro("trocar", 10, "c")]), "avisar");
  assert.equal(decide(conv({ status: "failed", erro: LIMITE }), [socorro("trocar", 900), socorro("trocar", 800), socorro("trocar", 700)]), "trocar", "quedas antigas não contam");
  assert.equal(decide(conv({ status: "failed", erro: LIMITE }), [socorro("trocar", 1)]), undefined, "acabou de agir: espera a conversa reagir");
  assert.equal(decide(conv({ status: "failed", erro: LIMITE, pendentes: 1 })), "avisar", "a mensagem valeria como a resposta do usuário");
});

test("quem espera o usuário, outra IA ou a CI não está parado", () => {
  const velha = { mexeu: agora - 45 * MINUTO };
  assert.equal(decide(conv(velha)), "lembrar");
  assert.equal(decide(conv({ mexeu: agora - 20 * MINUTO })), undefined);
  assert.equal(decide(conv(velha), [], tarefa("aguardando")), undefined);
  assert.equal(decide(conv({ ...velha, pendentes: 1 })), undefined);
  for (const status of ["waiting", "running", "interrupted", "cancelled"]) assert.equal(decide(conv({ ...velha, status })), undefined, status);
  assert.equal(decide(conv({ ...velha, arquivada: true })), undefined);
  assert.equal(decide(conv({ ...velha, esperaCi: true })), undefined);
  assert.equal(decide(conv({ mexeu: agora - 120 * MINUTO, esperaCi: true })), "lembrar", "CI que nunca acaba também é parada");
  assert.equal(decide(conv({ ...velha, status: "failed", erro: LIMITE }), [], tarefa("andando", { estado: "pronta" })), undefined);
  assert.equal(decide(conv(velha), [socorro("lembrar", 90), socorro("lembrar", 50)]), "avisar");
  assert.equal(decide(conv(velha), [socorro("lembrar", 90), socorro("lembrar", 50)], tarefa("andando", { mexeu: agora - 40 * MINUTO })), "lembrar", "andou depois dos lembretes");
});

/** Um `t3` de mentira: responde o que for pedido e anota o que recebeu. Ele se nega a passar a conversa para quem está em `recusa`. */
function t3(respostas: { conversa: object; sobras?: Record<string, number>; recusa?: string; demora?: number }): { script: string; chamadas: () => { args: string[]; entrada: string }[] } {
  const pasta = mkdtempSync(join(raiz, "t3-")), script = join(pasta, "t3.mjs"), registro = join(pasta, "chamadas");
  const contas = Object.entries(respostas.sobras ?? {}).map(([driver, sobra]) => ({ driver, limits: { windows: [{ label: "Weekly", remainingPercent: sobra }, { label: "Fable", remainingPercent: 0 }] } }));
  writeFileSync(script, `import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2), entrada = args.includes("-") ? readFileSync(0, "utf8") : "";
appendFileSync(${JSON.stringify(registro)}, JSON.stringify({ args, entrada }) + "\\n");
if (args.includes(${JSON.stringify(respostas.recusa ?? "")})) process.exit(1);
await new Promise((r) => setTimeout(r, ${respostas.demora ?? 0}));
console.log(JSON.stringify(args[0] === "usage" ? { accounts: ${JSON.stringify(contas)} } : args[1] === "show" ? ${JSON.stringify(respostas.conversa)} : { ok: true }));`);
  return { script, chamadas: () => (existsSync(registro) ? readFileSync(registro, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []) };
}
const caida = { thread: { status: "failed", providerInstanceId: "codex", updatedAt: new Date(agora).toISOString() }, error: LIMITE };

test("a conversa caída passa para outra IA, que tenha limite, e recebe a ordem de assumir", async () => {
  const pasta = mkdtempSync(join(raiz, "p-")), falso = t3({ conversa: caida, sobras: { claudeAgent: 2, antigravity: 60, cursor: 90 } });
  process.env["FABRICA_T3"] = falso.script;
  const feitos = await vigiar(pasta, lerConfig(pasta), () => [tarefa()], agora);
  assert.match(feitos.join(), /trocar de codex para antigravity/, "o Claude está sem limite, e o Grok é reserva");
  const [configurar, enviar] = falso.chamadas().slice(-2);
  assert.deepEqual(configurar!.args.slice(0, 7), ["thread", "configure", "conversa-1", "--provider", "antigravity", "--model", "gemini-helium"]);
  assert.deepEqual(enviar!.args.slice(0, 4), ["thread", "send", "conversa-1", "-"]);
  assert.match(enviar!.entrada, /Você assume daqui[\s\S]*SKILL\.md[\s\S]*abcdefgh-1234/);
  assert.ok(!enviar!.entrada.includes("não é a resposta dele"));
  assert.equal(lerVigia(pasta)["abcdefgh-1234"]!.socorros[0]!.de, "codex");
  assert.deepEqual(await vigiar(pasta, lerConfig(pasta), () => [tarefa()], agora), [], "o serviço que reinicia não repete a ordem");
});

test("quem recusa a troca sai da fila, e as que a tarefa já conhece vão primeiro", async () => {
  const pasta = mkdtempSync(join(raiz, "p-")), falso = t3({ conversa: caida, recusa: "claudeAgent" });
  process.env["FABRICA_T3"] = falso.script;
  assert.match((await vigiar(pasta, lerConfig(pasta), () => [tarefa()], agora)).join(), /de codex para antigravity/);
  assert.equal(falso.chamadas().filter((c) => c.args.includes("claudeAgent")).length, 1);
  assert.deepEqual(lerVigia(pasta)["abcdefgh-1234"]!.socorros.map((s) => s.para), ["antigravity"], "a recusa não conta como queda");
  const outra = mkdtempSync(join(raiz, "p-"));
  assert.match((await vigiar(outra, lerConfig(outra), () => [tarefa("andando", { disponiveis: ["codex", "cursor"] })], agora)).join(), /de codex para cursor/);
  const terceira = mkdtempSync(join(raiz, "p-")), quedas = { claudeAgent: agora - 10 * MINUTO, antigravity: agora - 90 * MINUTO };
  process.env["FABRICA_T3"] = t3({ conversa: caida }).script;
  assert.match((await vigiar(terceira, lerConfig(terceira), () => [tarefa(), tarefa("andando", { id: "zzzzzzzz-1234", thread: undefined, quedas })], agora)).join(), /de codex para antigravity/, "caiu há pouco em outra tarefa");
});

test("a ordem do vigia não vale como o sim do usuário e não leva o texto do erro", async () => {
  const pasta = mkdtempSync(join(raiz, "p-")), falso = t3({ conversa: { ...caida, error: "401 unauthorized, cookie: sessao=valor-que-nao-pode-sair" } });
  process.env["FABRICA_T3"] = falso.script;
  const feitos = await vigiar(pasta, lerConfig(pasta), () => [tarefa("aguardando")], agora);
  const { entrada } = falso.chamadas().at(-1)!;
  assert.match(entrada, /o login expirou ou foi recusado[\s\S]*esta mensagem não é a resposta dele/);
  for (const texto of [entrada, feitos.join(), readFileSync(join(pasta, "vigia.json"), "utf8")]) assert.ok(!texto.includes("valor-que-nao-pode-sair"), texto);
});

test("a tarefa que mudou enquanto o T3 respondia não recebe ordem", async () => {
  const pasta = mkdtempSync(join(raiz, "p-")), falso = t3({ conversa: caida });
  process.env["FABRICA_T3"] = falso.script;
  const fotos = [[tarefa()], [tarefa("andando", { estado: "parada", mexeu: 1 })]];
  assert.deepEqual(await vigiar(pasta, lerConfig(pasta), () => fotos.shift()!, agora), []);
  assert.ok(!falso.chamadas().some((c) => c.args[1] === "send"));
});

test("sem ninguém para assumir, avisa o usuário e continua tentando", async () => {
  const pasta = mkdtempSync(join(raiz, "p-")), falso = t3({ conversa: caida, sobras: { claudeAgent: 0, antigravity: 1, cursor: 3 } });
  process.env["FABRICA_T3"] = falso.script;
  assert.match((await vigiar(pasta, lerConfig(pasta), () => [tarefa()], agora)).join(), /precisa de você/);
  assert.match(lerVigia(pasta)["abcdefgh-1234"]!.alerta!, /Nenhuma IA disponível/);
  assert.ok(!falso.chamadas().some((c) => c.args[1] === "send"));
  process.env["FABRICA_T3"] = t3({ conversa: { thread: { ...caida.thread, status: "running" } } }).script;
  await vigiar(pasta, lerConfig(pasta), () => [tarefa()], agora);
  assert.equal(lerVigia(pasta)["abcdefgh-1234"]!.alerta, undefined, "voltou a andar");
});

const script = join(import.meta.dirname, "skills", "fabrica", "painel.ts");
const ambiente = (env: Record<string, string>) => ({ ...process.env, FABRICA_PORTA: "0", FABRICA_REPO: "", FABRICA_T3: "", ...env });
const painel = (env: Record<string, string>, ...args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env: ambiente(env) });
/** O mesmo comando, sem esperar: devolve a promessa do código de saída. */
const emParalelo = (env: Record<string, string>, ...args: string[]) => new Promise((ok) => spawn(process.execPath, [script, ...args], { env: ambiente(env), stdio: "ignore" }).once("exit", ok));

test("chamar pula a IA quase sem limite ou que acabou de cair, mas não trava se só restar ela", () => {
  const pasta = mkdtempSync(join(raiz, "p-")), disponiveis = ["--disponiveis", "codex,claudeAgent"];
  const env = { FABRICA_PASTA: pasta, FABRICA_T3: t3({ conversa: {}, sobras: { codex: 1, claudeAgent: 80 } }).script };
  const id = /ID: (\S+)/.exec(painel({ ...env, T3CODE_THREAD_ID: "conversa-9" }, "iniciar", "--titulo", "x").stdout)![1]!;
  assert.equal(JSON.parse(readFileSync(join(pasta, `${id}.json`), "utf8")).thread, "conversa-9");
  assert.match(painel(env, "chamar", id, "refinar", ...disponiveis).stdout, /Evitei codex[\s\S]*refinar: claude/);
  assert.match(painel(env, "chamar", id, "refinar", "--ia", "codex").stdout, /^refinar: codex/, "pedida pelo nome");
  assert.match(painel({ ...env, FABRICA_T3: t3({ conversa: {}, sobras: { codex: 1, claudeAgent: 0 } }).script }, "chamar", id, "refinar").stdout, /refinar: codex/);
  writeFileSync(join(pasta, "vigia.json"), JSON.stringify({ outra: { socorros: [{ quando: Date.now(), tipo: "trocar", de: "codex", motivo: "limite" }] } }));
  assert.match(painel({ FABRICA_PASTA: pasta }, "chamar", id, "refinar").stdout, /refinar: claude/);
});

test("a IA que caiu em uma tarefa é evitada nas outras, mas ainda revisa se a alternativa é repetir quem já leu", () => {
  const pasta = mkdtempSync(join(raiz, "p-")), env = { FABRICA_PASTA: pasta }, disponiveis = ["--disponiveis", "codex,claudeAgent"];
  const criar = () => /ID: (\S+)/.exec(painel(env, "iniciar", "--titulo", "x").stdout)![1]!;
  const uma = criar(), outra = criar();
  assert.match(painel(env, "chamar", uma, "refinar", ...disponiveis, "--sem", "codex").stdout, /refinar: claude/);
  assert.match(painel(env, "chamar", outra, "refinar", ...disponiveis).stdout, /Evitei codex[\s\S]*refinar: claude/);
  painel(env, "pedido", outra, "--original", "a", "--texto", "b");
  assert.match(painel(env, "chamar", outra, "revisar").stdout, /revisar: claude/);
  assert.match(painel(env, "chamar", outra, "revisar").stdout, /^revisar: codex/);
  painel(env, "chamar", uma, "refinar", "--ia", "codex");
  assert.match(painel(env, "chamar", outra, "refinar").stdout, /^refinar: codex/, "voltou");
});

test("comandos ao mesmo tempo na mesma tarefa não apagam o trabalho um do outro", async () => {
  const pasta = mkdtempSync(join(raiz, "p-")), env = { FABRICA_PASTA: pasta }, falso = t3({ conversa: {}, demora: 1500 });
  const id = /ID: (\S+)/.exec(painel(env, "iniciar", "--titulo", "x").stdout)![1]!, ler = () => JSON.parse(readFileSync(join(pasta, `${id}.json`), "utf8"));
  const trava = join(pasta, `${id}.json.trava`), morto = spawnSync(process.execPath, ["-e", ""]).pid;
  writeFileSync(trava, String(morto)); // Todos acham, ao mesmo tempo, a trava de um comando que morreu.
  const codigos = await Promise.all(Array.from({ length: 8 }, (_, i) => emParalelo(env, "achado", id, "--tipo", "slop", "--texto", `achado ${i}`)));
  assert.deepEqual(codigos, Array(8).fill(0));
  assert.deepEqual(ler().achados.map((a: { id: number }) => a.id), [1, 2, 3, 4, 5, 6, 7, 8]);
  const lento = emParalelo({ ...env, FABRICA_T3: falso.script }, "chamar", id, "refinar", "--disponiveis", "codex");
  while (!falso.chamadas().length) await new Promise((r) => setTimeout(r, 20));
  assert.equal(painel(env, "encerrar", id, "parada", "--sem-atrito").status, 0);
  await lento;
  assert.equal(ler().estado, "parada", "a consulta lenta não pode reabrir a tarefa");

  writeFileSync(trava, String(process.pid));
  utimesSync(trava, agora / 1000, agora / 1000); // 1970.
  const espera = emParalelo(env, "escapou", id, "--texto", "x");
  await new Promise((r) => setTimeout(r, 1500));
  assert.deepEqual([readFileSync(trava, "utf8"), ler().escaparam], [String(process.pid), undefined], "o dono está vivo, por mais velha que a trava seja");
  rmSync(trava);
  assert.equal(await espera, 0);
  assert.deepEqual(readdirSync(pasta).filter((f) => f.includes("trava")), []);
});

test("quem já soltou a trava não apaga, ao sair, a de quem entrou depois", async () => {
  const arquivo = join(mkdtempSync(join(raiz, "p-")), "x"), modulo = pathToFileURL(join(import.meta.dirname, "skills", "fabrica", "registro.ts")).href;
  const outro = spawn(process.execPath, ["--input-type=module", "-e", `import { travar } from "${modulo}"; travar(process.argv[1])(); process.stdin.once("data", () => process.exit()); console.log("soltei");`, arquivo]);
  await new Promise((r) => outro.stdout.once("data", r));
  const soltar = travar(arquivo);
  outro.stdin.write("saia");
  await new Promise((r) => outro.once("exit", r));
  assert.equal(readFileSync(`${arquivo}.trava`, "utf8"), String(process.pid));
  soltar();
  assert.ok(!existsSync(`${arquivo}.trava`));
});

test("um registro ilegível e uma resposta estranha do T3 não param os outros", async () => {
  const pasta = mkdtempSync(join(raiz, "p-")), env = { FABRICA_PASTA: pasta, FABRICA_T3: t3({ conversa: {} }).script };
  const id = /ID: (\S+)/.exec(painel(env, "iniciar", "--titulo", "Inteira").stdout)![1]!;
  writeFileSync(join(pasta, "aaaaaaaa-1111.json"), "{");
  assert.match(painel(env, "medir").stdout, /Inteira/);
  for (const accounts of [{}, [null]]) {
    writeFileSync(env.FABRICA_T3, `console.log('${JSON.stringify({ accounts })}')`);
    assert.equal(painel(env, "chamar", id, "refinar", "--disponiveis", "codex").status, 0);
  }
  process.env["FABRICA_T3"] = t3({ conversa: { ...caida, thread: { ...caida.thread, pullRequests: {} } } }).script;
  assert.match((await vigiar(pasta, lerConfig(pasta), () => [tarefa()], agora)).join(), /trocar/);
});

test("um trabalho pesado por vez, e a vez só volta quando ele termina", async () => {
  const sonda = createServer().listen(0, "127.0.0.1");
  await new Promise((r) => sonda.once("listening", r));
  const { port } = sonda.address() as AddressInfo;
  await new Promise((r) => sonda.close(r));
  const trava = await pegarVez("a", 0, port);
  await assert.rejects(pegarVez("b", 0, port), /Não rodei: b/);
  trava.close();
  const env = ambiente({ FABRICA_VEZ: String(port) }), fim = join(raiz, "fim");
  assert.equal(spawnSync(process.execPath, [script, "vez", "--", "exit 42"], { env }).status, 42);
  const dono = spawn(process.execPath, [script, "vez", "--", "node", "-e", "console.log('peguei'); setTimeout(() => require('fs').writeFileSync(process.argv[1], ''), 2000)", fim], { env, stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((r) => dono.stdout.once("data", r));
  await assert.rejects(pegarVez("c", 0, port), /Não rodei/);
  dono.kill("SIGKILL");
  await new Promise((r) => dono.once("exit", r));
  (await pegarVez("d", 10_000, port)).close();
  if (process.platform !== "win32") assert.ok(existsSync(fim), "a vez voltou com o trabalho ainda rodando");
});

test("um servidor deixado em segundo plano não prende a vez", { skip: process.platform === "win32" }, () => {
  const env = ambiente({ FABRICA_VEZ: "4899" });
  assert.equal(spawnSync(process.execPath, [script, "vez", "--", "sleep 5 >/dev/null 2>&1 &"], { env }).status, 0);
  const comecou = Date.now();
  assert.equal(spawnSync(process.execPath, [script, "vez", "--", "true"], { env }).status, 0);
  assert.ok(Date.now() - comecou < 3000);
});

test("o nome do projeto vem do repositório, e não da pasta sorteada da worktree", () => {
  const casa = mkdtempSync(join(raiz, "r-")), repo = join(casa, "loja-web"), copia = join(casa, "t3-5ff76f6f");
  const git = (...args: string[]) => assert.equal(spawnSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...args]).status, 0, args.join(" "));
  mkdirSync(repo);
  git("init", "-b", "main");
  git("commit", "--allow-empty", "-m", "base");
  git("worktree", "add", "--detach", copia);
  assert.equal(nomeDoProjeto(copia), "loja-web");
  git("remote", "add", "origin", "https://github.com/dono/outro-nome.git");
  assert.equal(nomeDoProjeto(copia), "outro-nome");
  assert.equal(nomeDoProjeto(join(casa, "nao-existe")), "nao-existe");
});
