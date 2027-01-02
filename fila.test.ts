import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import type { Execucao } from "./skills/fabrica/registro.ts";

const pasta = mkdtempSync(join(tmpdir(), "fabrica-fila-")), falso = join(pasta, "t3.mjs"), anotado = join(pasta, "chamadas");
Object.assign(process.env, { FABRICA_PASTA: pasta, FABRICA_PORTA: "0", FABRICA_REPO: "", FABRICA_T3: falso });
delete process.env["T3CODE_THREAD_ID"];
const { lerConfig } = await import("./skills/fabrica/equipe.ts");
const { andarFila, FALHAS, porNaFila, resumoDaFila } = await import("./skills/fabrica/fila.ts");
const { montarCartao } = await import("./skills/fabrica/quadro.ts");
const { gravar, ler, mudar } = await import("./skills/fabrica/registro.ts");
after(() => rmSync(pasta, { recursive: true, force: true }));
beforeEach(() => readdirSync(pasta).forEach((f) => rmSync(join(pasta, f), { recursive: true, force: true })));
const config = lerConfig(pasta);

const script = join(import.meta.dirname, "skills", "fabrica", "painel.ts");
const painel = (env: Record<string, string>, ...args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env: { ...process.env, ...env } });

/** Um `t3` de mentira: abre uma conversa por execução, anota o que recebeu e se nega a abrir a que tiver `recusa` no título. */
function t3({ sobras = {}, recusa = "ninguém", demora = 0 }: { sobras?: Record<string, number>; recusa?: string; demora?: number } = {}): void {
  const contas = Object.entries(sobras).map(([driver, remainingPercent]) => ({ driver, limits: { windows: [{ label: "Weekly", remainingPercent }] } }));
  writeFileSync(falso, `import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "usage") console.log(JSON.stringify({ accounts: ${JSON.stringify(contas)} }));
else {
  const texto = readFileSync(0, "utf8"), id = /execução (\\S+)/.exec(texto)[1];
  appendFileSync(${JSON.stringify(anotado)}, JSON.stringify({ id, args, texto }) + "\\n");
  await new Promise((r) => setTimeout(r, ${demora}));
  if (args.join().includes(${JSON.stringify(recusa)})) process.exit(1);
  console.log(JSON.stringify({ threadId: "conversa-" + id }));
}`);
}
const abertas = (): { id: string; args: string[]; texto: string }[] => (existsSync(anotado) ? readFileSync(anotado, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
const valor = (args: string[], opcao: string) => args[args.indexOf(opcao) + 1];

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
  assert.deepEqual([valor(args, "--title"), valor(args, "--worktree")], ["Fábrica: Trocar nome PATH", "origin/main"]);
  assert.match(texto, /SKILL\.md/);
  assert.deepEqual([ler(ids[0]!).thread, ler(ids[0]!).fila], [`conversa-${ids[0]}`, undefined]);
  assert.equal(resumoDaFila(4), "Andando: 4 de 4. Na fila: 1.");
  assert.deepEqual(await andarFila(config, 4), [], "sem vaga, a quinta espera");

  const planejando = [tarefa({ thread: "uma" }), tarefa({ thread: "uma" })];
  assert.equal(resumoDaFila(4), "Andando: 5 de 4. Na fila: 1.", "a conversa que planeja várias conta uma vez");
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

test("a tarefa que o T3 não abre tenta de novo, não segura as outras e acaba chamando o usuário", async () => {
  t3({ recusa: "Travada" });
  const ruim = naFila({ titulo: "Travada" }), boa = naFila();
  assert.match((await andarFila(config, 3)).join(), new RegExp(`^${ruim}: o T3 não abriu`));
  assert.equal(abertas().length, 1, "com o T3 fora do ar, as outras não gastam as tentativas delas");
  assert.match((await andarFila(config, 3)).join(), new RegExp(`^${boa}: aberta`));
  const cartao = () => montarCartao({ ...ler(ruim), mexeu: Date.now() }, undefined, undefined, undefined, Date.now())!;
  assert.deepEqual([cartao().coluna, cartao().naFila], ["planejar", true]);
  for (let vez = 2; vez <= FALHAS + 1; vez++) {
    passarOTempo(ruim);
    await andarFila(config, 3);
  }
  assert.equal(abertas().filter((c) => c.id === ruim).length, FALHAS);
  assert.equal(cartao().coluna, "voce");
});

test("o comando que morre abrindo a conversa não perde a tarefa nem a abre duas vezes", async () => {
  t3({ demora: 2000 });
  const ids = [tarefa(), tarefa()];
  for (const id of ids) {
    const comando = spawn(process.execPath, [script, "fila", id], { stdio: "ignore" });
    while (!abertas().some((c) => c.id === id)) await new Promise((r) => setTimeout(r, 20));
    comando.kill("SIGKILL");
    await new Promise((r) => comando.once("exit", r));
  }
  t3();
  assert.deepEqual(await andarFila(config, 3), [], "a conversa pode ter aberto: dá tempo de ela assumir");
  assert.equal(painel({ T3CODE_THREAD_ID: "assumiu" }, "etapa", ids[0]!, "construir", "andando").status, 0);
  ids.forEach((id) => mudar(id, (e) => { if (e.fila) e.fila.quando = 0; }));
  assert.deepEqual((await andarFila(config, 3)).map((linha) => linha.split(":")[0]), [ids[1]]);
  assert.deepEqual(ids.map((id) => ler(id).thread), ["assumiu", `conversa-${ids[1]}`]);
});

test("vários comandos ao mesmo tempo abrem cada conversa uma vez, sem passar do limite", async () => {
  t3({ demora: 300 });
  const ids = [naFila(), naFila(), naFila(), naFila()];
  await Promise.all(Array.from({ length: 4 }, () => new Promise((ok) => spawn(process.execPath, [script, "fila"], { stdio: "ignore" }).once("exit", ok))));
  assert.deepEqual(abertas().map((c) => c.id), ids.slice(0, 3), "sem `painel.json`, andam três juntas");
});
