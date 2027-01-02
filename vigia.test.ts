import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { lerConfig } from "./skills/fabrica/equipe.ts";
import { nomeDoProjeto } from "./skills/fabrica/projeto.ts";
import type { Conversa } from "./skills/fabrica/t3.ts";
import { pegarVez } from "./skills/fabrica/vez.ts";
import { decidir, lerVigia, vigiar, type Socorro } from "./skills/fabrica/vigia.ts";

const raiz = mkdtempSync(join(tmpdir(), "fabrica-vigia-"));
after(() => rmSync(raiz, { recursive: true, force: true }));
const MINUTO = 60_000, agora = 1_000 * 60 * MINUTO;
const LIMITE = "You've hit your usage limit. Try again later.";

const tarefa = (etapa = "andando") => ({ id: "abcdefgh-1234", estado: "andando", thread: "conversa-1", etapas: [{ estado: etapa }] });
const conv = (mudar: Partial<Conversa> = {}): Conversa => ({ status: "completed", provider: "codex", pendentes: 0, esperaCi: false, arquivada: false, mexeu: agora - 5 * MINUTO, ...mudar });
const decide = (c: Conversa, socorros: Socorro[] = [], e = tarefa(), mexeu = 0) => decidir(e, c, socorros, mexeu, agora)?.tipo;
const socorro = (tipo: Socorro["tipo"], minutos: number, de = "codex"): Socorro => ({ tipo, de, quando: agora - minutos * MINUTO, motivo: "x" });

test("IA que caiu: troca se for limite, tenta uma vez se for tropeço e avisa depois de três quedas", () => {
  assert.equal(decide(conv({ status: "failed", erro: LIMITE })), "trocar");
  assert.equal(decide(conv({ status: "failed", erro: "You do not have a valid license of this product." })), "trocar");
  assert.equal(decide(conv({ status: "failed", erro: "stream disconnected" })), "continuar");
  assert.equal(decide(conv({ status: "failed", erro: "stream disconnected" }), [socorro("continuar", 5)]), "trocar");
  assert.equal(decide(conv({ status: "failed", erro: LIMITE }), [socorro("trocar", 30, "a"), socorro("trocar", 20, "b"), socorro("trocar", 10, "c")]), "avisar");
  assert.equal(decide(conv({ status: "failed", erro: LIMITE }), [socorro("trocar", 900), socorro("trocar", 800), socorro("trocar", 700)]), "trocar", "quedas antigas não contam");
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
  assert.equal(decide(conv({ ...velha, status: "failed", erro: LIMITE }), [], { ...tarefa(), estado: "pronta" }), undefined);
  assert.equal(decide(conv(velha), [socorro("lembrar", 90), socorro("lembrar", 50)]), "avisar");
  assert.equal(decide(conv(velha), [socorro("lembrar", 90), socorro("lembrar", 50)], tarefa(), agora - 40 * MINUTO), "lembrar", "andou depois dos lembretes");
});

/** Um `t3` de mentira: responde o que está em `respostas.json` e anota o que recebeu. */
function t3(respostas: { conversa: object; sobras?: Record<string, number> }): { script: string; chamadas: () => { args: string[]; entrada: string }[] } {
  const pasta = mkdtempSync(join(raiz, "t3-")), script = join(pasta, "t3.mjs"), registro = join(pasta, "chamadas");
  const contas = Object.entries(respostas.sobras ?? {}).map(([driver, sobra]) => ({ driver, limits: { windows: [{ label: "Weekly", remainingPercent: sobra }, { label: "Fable", remainingPercent: 0 }] } }));
  writeFileSync(script, `import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2), entrada = args.includes("-") ? readFileSync(0, "utf8") : "";
appendFileSync(${JSON.stringify(registro)}, JSON.stringify({ args, entrada }) + "\\n");
console.log(JSON.stringify(args[0] === "usage" ? { accounts: ${JSON.stringify(contas)} } : args[1] === "show" ? ${JSON.stringify(respostas.conversa)} : { ok: true }));`);
  return { script, chamadas: () => (existsSync(registro) ? readFileSync(registro, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []) };
}
const caida = { thread: { status: "failed", providerInstanceId: "codex", updatedAt: new Date(agora).toISOString() }, error: LIMITE };

test("a conversa caída passa para outra IA, que tenha limite, e recebe a ordem de assumir", async () => {
  const pasta = mkdtempSync(join(raiz, "p-")), falso = t3({ conversa: caida, sobras: { claudeAgent: 2, antigravity: 60, cursor: 90 } });
  process.env["FABRICA_T3"] = falso.script;
  const feitos = await vigiar(pasta, lerConfig(pasta), [{ ...tarefa(), mexeu: 0 }], agora);
  assert.match(feitos.join(), /trocar de codex para antigravity/, "o Claude está sem limite, e o Grok é reserva");
  const [configurar, enviar] = falso.chamadas().slice(-2);
  assert.deepEqual(configurar!.args.slice(0, 7), ["thread", "configure", "conversa-1", "--provider", "antigravity", "--model", "gemini-helium"]);
  assert.deepEqual(enviar!.args.slice(0, 4), ["thread", "send", "conversa-1", "-"]);
  assert.match(enviar!.entrada, /Você assume daqui[\s\S]*SKILL\.md[\s\S]*abcdefgh-1234/);
  assert.equal(lerVigia(pasta)["abcdefgh-1234"]!.socorros[0]!.de, "codex");
});

test("sem ninguém para assumir, avisa o usuário e continua tentando", async () => {
  const pasta = mkdtempSync(join(raiz, "p-")), falso = t3({ conversa: caida, sobras: { claudeAgent: 0, antigravity: 1, cursor: 3 } });
  process.env["FABRICA_T3"] = falso.script;
  await vigiar(pasta, lerConfig(pasta), [{ ...tarefa(), mexeu: 0 }], agora);
  assert.match(lerVigia(pasta)["abcdefgh-1234"]!.alerta!, /Nenhuma IA disponível/);
  assert.ok(!falso.chamadas().some((c) => c.args[1] === "send"));
  process.env["FABRICA_T3"] = t3({ conversa: { thread: { ...caida.thread, status: "running" } } }).script;
  await vigiar(pasta, lerConfig(pasta), [{ ...tarefa(), mexeu: 0 }], agora);
  assert.equal(lerVigia(pasta)["abcdefgh-1234"]!.alerta, undefined, "voltou a andar");
});

const painel = (env: Record<string, string>, ...args: string[]) => spawnSync(process.execPath, [join(import.meta.dirname, "skills", "fabrica", "painel.ts"), ...args], {
  encoding: "utf8", env: { ...process.env, FABRICA_PORTA: "0", FABRICA_REPO: "", FABRICA_T3: "", ...env },
});

test("chamar pula a IA quase sem limite ou que acabou de cair, mas não trava se só restar ela", () => {
  const pasta = mkdtempSync(join(raiz, "p-")), disponiveis = ["--disponiveis", "codex,claudeAgent"];
  const env = { FABRICA_PASTA: pasta, FABRICA_T3: t3({ conversa: {}, sobras: { codex: 1, claudeAgent: 80 } }).script };
  const id = /ID: (\S+)/.exec(painel({ ...env, T3CODE_THREAD_ID: "conversa-9" }, "iniciar", "--titulo", "x").stdout)![1]!;
  assert.equal(JSON.parse(readFileSync(join(pasta, `${id}.json`), "utf8")).thread, "conversa-9");
  assert.match(painel(env, "chamar", id, "refinar", ...disponiveis).stdout, /quase no fim: codex[\s\S]*refinar: claude/);
  assert.match(painel(env, "chamar", id, "refinar", "--ia", "codex").stdout, /^refinar: codex/, "pedida pelo nome");
  assert.match(painel({ ...env, FABRICA_T3: t3({ conversa: {}, sobras: { codex: 1, claudeAgent: 0 } }).script }, "chamar", id, "refinar").stdout, /refinar: codex/);
  writeFileSync(join(pasta, "vigia.json"), JSON.stringify({ outra: { socorros: [{ quando: Date.now(), tipo: "trocar", de: "codex", motivo: "limite" }] } }));
  assert.match(painel({ FABRICA_PASTA: pasta }, "chamar", id, "refinar").stdout, /refinar: claude/);
});

test("um trabalho pesado por vez, e a vez volta se o dono morrer", async () => {
  const sonda = createServer().listen(0, "127.0.0.1");
  await new Promise((r) => sonda.once("listening", r));
  const { port } = sonda.address() as AddressInfo;
  await new Promise((r) => sonda.close(r));
  const soltar = await pegarVez("a", 0, port);
  await assert.rejects(pegarVez("b", 0, port), /Não rodei: b/);
  soltar();
  const env = { ...process.env, FABRICA_VEZ: String(port) }, script = join(import.meta.dirname, "skills", "fabrica", "painel.ts");
  const dono = spawn(process.execPath, [script, "vez", "--", "node", "-e", "console.log('peguei'); setTimeout(() => {}, 2000)"], { env, stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((r) => dono.stdout.once("data", r));
  await assert.rejects(pegarVez("c", 0, port), /Não rodei/);
  dono.kill("SIGKILL");
  await new Promise((r) => dono.once("exit", r));
  (await pegarVez("d", 5_000, port))();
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
