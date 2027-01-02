import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { Chamada, Registro } from "./skills/fabrica/registro.ts";
import type { Conversa, Pr } from "./skills/fabrica/t3.ts";

const pasta = mkdtempSync(join(tmpdir(), "fabrica-quadro-"));
process.env["FABRICA_PASTA"] = pasta;
process.env["FABRICA_PORTA"] = "0";
process.env["FABRICA_T3"] = join(pasta, "t3.mjs");
const { lerConfig } = await import("./skills/fabrica/equipe.ts");
const { criarServidor } = await import("./skills/fabrica/painel.ts");
const { atualizar, montarCartao, montarQuadro, saber } = await import("./skills/fabrica/quadro.ts");
after(() => rmSync(pasta, { recursive: true, force: true }));

const MINUTO = 60_000, DIA = 24 * 60 * MINUTO, agora = 1_000 * DIA;
const criterios = [{ texto: "Abre", prova: "visto na tela" }, { texto: "Fecha" }];
/** Uma tarefa com as primeiras etapas feitas e a seguinte andando. */
const tarefa = (feitas = 1, mudar: Partial<Registro> = {}): Registro => ({
  id: "abcdefgh-1234", titulo: "Tarefa", projeto: "loja", pasta, thread: "c1", estado: "andando", inicio: agora - 30 * MINUTO, mexeu: agora - MINUTO,
  etapas: ["planejar", "construir", "verificar", "revisar", "entregar"].map((nome, i) => ({ nome, estado: i < feitas ? "feita" : i === feitas ? "andando" : "espera" })),
  provas: [], achados: [], objetivo: { texto: "Abrir e fechar", criterios, confirmado: true }, ...mudar,
});
const esperando = (mudar: Partial<Registro> = {}) => {
  const e = tarefa(0, { objetivo: { texto: "Abrir e fechar", criterios, confirmado: false }, risco: "normal", ...mudar });
  e.etapas[0]!.estado = "aguardando";
  return e;
};
const pronta = (dias: number, mudar: Partial<Registro> = {}) => tarefa(5, { estado: "pronta", fim: agora - dias * DIA, mexeu: agora - dias * DIA, ...mudar });
const conversa = (mudar: Partial<Conversa> = {}): Conversa => ({ status: "running", provider: "codex", link: "https://t3/c1", pendentes: 0, esperaCi: false, soEsperaCi: false, arquivada: false, mexeu: agora - MINUTO, prs: [], ...mudar });
const parada = (mudar: Partial<Conversa> = {}) => conversa({ status: "completed", ...mudar });
const pr = (estado: string, numero = 7): Pr => ({ numero, repo: "dono/loja", url: `https://github.com/dono/loja/pull/${numero}`, estado });
const cartao = (e: Registro, c?: Conversa, alerta?: string) => montarCartao(e, c, alerta, "codex", agora);
const onde = (e: Registro, c?: Conversa, alerta?: string) => cartao(e, c, alerta)?.coluna;

test("cada etapa tem a sua coluna, e o cartão diz quem trabalha nela", () => {
  assert.deepEqual([0, 1, 2, 3, 4].map((feitas) => onde(tarefa(feitas), conversa())), ["planejar", "construir", "provar", "provar", "provar"]);
  assert.deepEqual(cartao(tarefa(1), conversa())!.trabalho, [{ ia: "codex", acao: "construindo" }], "sem IA na etapa, é quem conduz a conversa");
  const chamada = (ia: string, mudar: Partial<Chamada>): Chamada => ({ papel: "revisar", etapa: "revisar", ia, modelo: "m", esforco: "high", quando: agora - 20 * MINUTO, ...mudar });
  const revisando = tarefa(2, { chamadas: [chamada("gemini", { respondida: true }), chamada("grok", {})] });
  assert.deepEqual(cartao(revisando, conversa())!.trabalho.map((t) => `${t.ia} ${t.acao}`), ["codex verificando", "grok revisando"]);
  const refinando = (quando: number) => tarefa(0, { chamadas: [chamada("grok", { papel: "refinar", etapa: "planejar", quando })] });
  assert.equal(cartao(refinando(agora - MINUTO), conversa())!.trabalho.length, 2);
  assert.equal(cartao(refinando(agora - 9 * MINUTO), conversa())!.trabalho.length, 1, "o registro já andou depois dela");
  const [dormindo, ajudada] = [true, false].map((soEsperaCi) => conversa({ status: "waiting", esperaCi: true, soEsperaCi }));
  assert.deepEqual([dormindo, parada({ esperaCi: true }), parada()].map((c) => cartao(tarefa(2), c)!).map((c) => [c.coluna, c.frase, c.trabalho.length]), [["provar", "Esperando a CI.", 0], ["provar", "Esperando a CI.", 0], ["provar", "Ninguém trabalhando agora.", 0]]);
  assert.equal(cartao(tarefa(2), ajudada)!.trabalho.length, 1, "uma IA ainda trabalha para ela");
});

test("só chama o usuário quando algo depende dele", () => {
  const sim = cartao(esperando(), parada())!;
  assert.deepEqual([sim.coluna, sim.frase, sim.objetivo], ["voce", "Falta o seu sim no objetivo.", "Abrir e fechar"]);
  assert.equal(onde(esperando(), conversa()), "planejar", "ele respondeu, e a conversa já anda");
  const resposta = cartao(esperando({ objetivo: { texto: "", criterios: [], confirmado: false } }), undefined)!;
  assert.deepEqual([resposta.coluna, resposta.frase, resposta.objetivo], ["voce", "Falta a sua resposta.", undefined]);
  assert.equal(onde(tarefa(), conversa({ pendentes: 1 })), "voce");
  assert.equal(cartao(tarefa(), conversa(), "Nenhuma IA disponível")!.frase, "Nenhuma IA disponível");
  assert.equal(onde(tarefa(), parada({ status: "interrupted" })), "voce");
  assert.equal(onde(tarefa(), parada()), "construir", "parada por um instante entre dois passos");
  assert.deepEqual([MINUTO, 10 * MINUTO].map((ha) => onde(tarefa(), conversa({ status: "failed", mexeu: agora - ha }))), ["construir", "voce"], "o vigia tem um tempo para socorrer");
  assert.deepEqual(cartao(tarefa(1, { mexeu: agora - 4 * 60 * MINUTO }))!.trabalho, [], "sem o T3, um registro parado há horas não é trabalho");
  assert.equal(onde(tarefa(), parada({ arquivada: true })), undefined, "ele guardou a conversa");
  assert.equal(onde(tarefa(), conversa({ arquivada: true })), "construir");
});

test("a tarefa pronta espera o usuário até o PR entrar, e depois sai sozinha", () => {
  const provas = [{ comando: "gh pr checks 7 --repo Dono/loja", codigo: 0, saida: "", ms: 1, quando: agora }], com = (estado: string) => parada({ prs: [pr("open", 3), pr(estado)] });
  assert.match(cartao(pronta(0, { provas }), com("open"))!.frase!, /PR #7 espera/);
  assert.equal(cartao(pronta(0, { provas }), com("open"))!.pr!.url, "https://github.com/dono/loja/pull/7");
  assert.equal(onde(pronta(20, { provas }), com("open")), "voce", "PR esquecido continua aparecendo");
  assert.deepEqual(["merged", "closed"].map((x) => onde(pronta(2, { provas }), com(x))), ["entregue", "entregue"]);
  assert.equal(onde(pronta(8, { provas }), com("merged")), undefined);
  const aceita = { aceito: { pr: 7, commit: "abc", quando: agora } };
  assert.deepEqual([onde(pronta(0, aceita)), onde(pronta(0, { provas, ...aceita }), com("open"))], ["entregue", "entregue"], "o T3 ainda não viu o merge");
  assert.equal(cartao(pronta(0), parada({ prs: [pr("open", 3)] }))!.pr!.numero, 3, "sem prova da CI, vale o único PR da conversa");
  assert.match(cartao(pronta(0, { provas }))!.frase!, /PR #7 está pronto\. Confira/, "sem o T3, não dá para saber se entrou");
  assert.deepEqual([onde(pronta(0)), onde(pronta(2)), onde(pronta(0), parada({ arquivada: true }))], ["voce", "entregue", "entregue"]);
});

test("a tarefa que parou sem terminar fica à vista até o usuário guardar a conversa", () => {
  const e = (dias: number) => pronta(dias, { estado: "parada", nota: "Faltou acesso." });
  assert.equal(cartao(e(3), parada())!.frase, "Parou sem terminar. Faltou acesso.");
  assert.deepEqual([onde(e(8), parada()), onde(e(3), parada({ arquivada: true })), onde(e(3)), onde(e(0))], [undefined, undefined, undefined, "voce"]);
});

test("o quadro de um projeto não conta nada dos outros, e a equipe mostra o limite de cada IA", () => {
  const registros = [tarefa(), pronta(1, { id: "b", thread: "c2", inicio: agora - DIA - 40 * MINUTO, esperas: 2 }), pronta(1, { id: "c", thread: "c3", projeto: "site" })];
  const sabe = { conversas: { c1: conversa() }, sobras: { codex: { sobra: 2, volta: agora + DIA } } };
  const tudo = montarQuadro(registros, lerConfig(pasta), {}, sabe, "", agora), loja = montarQuadro(registros, lerConfig(pasta), {}, sabe, "loja", agora);
  assert.deepEqual([tudo.cartoes.length, tudo.semana.entregues, loja.cartoes.length], [3, 2, 2]);
  assert.deepEqual(loja.semana, { entregues: 1, mediana: 40 * MINUTO, esperas: 2 });
  assert.deepEqual(loja.projetos, ["loja", "site"], "o seletor continua com todos");
  const codex = loja.equipe.find((m) => m.ia === "codex")!;
  assert.deepEqual([codex.sobra, codex.fora, codex.fazendo.map((f) => f.acao)], [2, true, ["construindo"]]);
  assert.deepEqual(montarQuadro(registros, undefined, {}, sabe, "", agora).equipe, [], "papeis.json ilegível não derruba o quadro");
});

test("o servidor mostra o quadro com o que o T3 sabe, só para a máquina e para os endereços do usuário", async (t) => {
  const link = "https://app.t3.codes/threads/maquina/c1", hoje = Date.now(), gravada = { ...tarefa(), inicio: hoje, mexeu: undefined };
  writeFileSync(join(pasta, "abcdefgh-1234.json"), JSON.stringify(gravada));
  writeFileSync(join(pasta, "t3.mjs"), `console.log(JSON.stringify(process.argv[2] === "usage" ? { accounts: [null] } : ${JSON.stringify([{ threadId: "c1", status: "completed", waitingForInput: true, providerInstanceId: "codex", link }])}));`);
  const servidor = criarServidor().listen(0, "127.0.0.1");
  t.after(() => servidor.close());
  await new Promise((r) => servidor.once("listening", r));
  const { port } = servidor.address() as AddressInfo;
  const pedir = (path: string, host = `127.0.0.1:${port}`) => new Promise<{ codigo?: number; corpo: string }>((ok, erro) => {
    request({ port, host: "127.0.0.1", path, headers: { host } }, (r) => {
      let corpo = "";
      r.on("data", (parte) => (corpo += parte)).on("end", () => ok({ codigo: r.statusCode, corpo }));
    }).on("error", erro).end();
  });
  const quadro = async () => JSON.parse((await pedir("/api/quadro")).corpo).cartoes[0];
  assert.equal((await quadro()).coluna, "construir", "responde na hora, sem esperar o T3");
  for (let i = 0; i < 100 && (await quadro()).coluna !== "voce"; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal((await quadro()).conversa, link);
  assert.match((await pedir("/")).corpo, /Precisa de você/);
  assert.match((await pedir("/tarefa")).corpo, /name="fabrica-painel"/);

  const privado = "maquina.rede.ts.net:8444";
  assert.equal((await pedir("/", privado)).codigo, 403);
  for (const ruim of ["{", "null", '{"enderecos":"x"}', '{"enderecos":[null,""]}']) {
    writeFileSync(join(pasta, "painel.json"), ruim);
    assert.deepEqual([(await pedir("/", privado)).codigo, (await pedir("/")).codigo], [403, 200], ruim);
  }
  writeFileSync(join(pasta, "painel.json"), JSON.stringify({ enderecos: [privado] }));
  assert.deepEqual([(await pedir("/", privado)).codigo, (await pedir("/", "outra.rede.ts.net:8444")).codigo], [200, 403]);
});

test("vale o que o T3 disse por último, e uma consulta que falha não apaga o que já se sabia", async () => {
  const t3 = (lista: object[], uma: object = {}, accounts: object[] = []) => writeFileSync(join(pasta, "t3.mjs"), `console.log(JSON.stringify(process.argv[2] === "usage" ? ${JSON.stringify({ accounts })} : process.argv[3] === "list" ? ${JSON.stringify(lista)} : ${JSON.stringify(uma)}));`);
  let hora = Date.now();
  const depois = async (e = tarefa(1, { thread: "c9" })) => {
    await atualizar([e], (hora += 60 * MINUTO));
    return saber().conversas["c9"]?.status;
  };
  t3([{ threadId: "outra", status: "idle" }], { thread: { status: "waiting" } }, [{ driver: "codex", limits: { windows: [{ label: "Weekly", remainingPercent: 42 }] } }]);
  assert.equal(await depois(pronta(0, { thread: "c9" })), "waiting", "a conversa foi arquivada, e o PR da tarefa ainda pode estar aberto");
  t3([{ threadId: "outra", status: "idle" }], { thread: { status: "running" } });
  assert.equal(await depois(), "running", "a conversa é de outro projeto do T3");
  assert.equal(saber().sobras["codex"]?.sobra, 42);
  t3([{ threadId: "c9", status: "completed" }]);
  assert.equal(await depois(), "completed");
  t3([]);
  assert.equal(await depois(), "completed");
  t3([{ threadId: "c9", status: "idle" }]);
  assert.equal(await depois(pronta(0, { thread: "c9", aceito: { pr: 7, commit: "abc", quando: hora } })), "completed", "tarefa com o PR aceito não gasta consulta");
});
