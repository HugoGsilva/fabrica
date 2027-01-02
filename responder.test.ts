import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { Agent, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import type { Execucao } from "./skills/fabrica/registro.ts";

const pasta = mkdtempSync(join(tmpdir(), "fabrica-responder-")), conexoes = join(pasta, "conexoes"), mandadas = join(pasta, "mandadas");
Object.assign(process.env, { FABRICA_PASTA: pasta, FABRICA_PORTA: "0", FABRICA_REPO: "", FABRICA_T3: join(pasta, "t3.mjs"), FABRICA_CONEXOES: conexoes });
const { criarServidor } = await import("./skills/fabrica/painel.ts");
const { montarCartao } = await import("./skills/fabrica/quadro.ts");
const { gravar, ler, liberado } = await import("./skills/fabrica/registro.ts");
const { versao } = await import("./skills/fabrica/responder.ts");

const PRIVADO = "maquina.rede.ts.net:8444", PESSOA = "pessoa@exemplo.com", ID = "abcdefgh-1234";
const doUsuario = { host: PRIVADO, origin: `https://${PRIVADO}`, "tailscale-user-login": PESSOA, "x-forwarded-for": "100.64.0.9" };
/** Uma conexão só, para a tabela do sistema poder dizer de quem ela é. */
const agent = new Agent({ keepAlive: true, maxSockets: 1 }), servidor = criarServidor();
let porta = 0, cliente = 0;
before(async () => {
  await new Promise<void>((ok) => servidor.listen(0, "127.0.0.1", ok));
  porta = (servidor.address() as AddressInfo).port;
});
after(() => {
  agent.destroy();
  servidor.close();
  rmSync(pasta, { recursive: true, force: true });
});

const pedir = (method: string, path: string, headers: Record<string, string | undefined> = doUsuario) => new Promise<{ codigo?: number; corpo: string; regras?: string }>((ok, erro) => {
  const pedido = request({ agent, port: porta, host: "127.0.0.1", method, path, headers: Object.fromEntries(Object.entries(headers).filter(([, v]) => v !== undefined)) as Record<string, string> }, (r) => {
    let corpo = "";
    cliente = pedido.socket!.localPort!;
    r.on("data", (parte) => (corpo += parte)).on("end", () => ok({ codigo: r.statusCode, corpo, regras: String(r.headers["content-security-policy"]) }));
  });
  pedido.on("error", erro).end();
});
/** O que o Linux diria desta conexão. `01` é aberta. */
function conexao(dono: number, estado = "01", dados = "4242"): void {
  const hex = (n: number) => n.toString(16).toUpperCase().padStart(4, "0");
  const linha = (de: number, para: number, uid: number) => `   0: 0100007F:${hex(de)} 0100007F:${hex(para)} ${estado} 00000000:00000000 00:00000000 00000000  ${uid}        0 ${dados} 1 0000000000000000 20 4 30 10 -1`;
  writeFileSync(conexoes, `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n${linha(porta, cliente, 1002)}\n${linha(cliente, porta, dono)}\n`);
}
/** Um `t3` que anota as mensagens. */
const t3 = (funciona = true) => writeFileSync(join(pasta, "t3.mjs"), `import { appendFileSync, readFileSync } from "node:fs";
const [, acao, conversa] = process.argv.slice(2);
if (acao !== "send" || !${funciona}) process.exit(1);
appendFileSync(${JSON.stringify(mandadas)}, \`\${conversa}: \${readFileSync(0, "utf8")}\\n\`);
console.log("{}");`);
const recebidas = () => (existsSync(mandadas) ? readFileSync(mandadas, "utf8") : "");

/** Uma tarefa de risco alto que espera o sim. Um sim veio com o pedido, e não basta. */
function esperando(mudar: Partial<Execucao> = {}): void {
  gravar({
    id: ID, titulo: "Login novo", projeto: "loja", thread: "c1", inicio: Date.now(), estado: "andando", risco: "alto", provas: [], achados: [],
    objetivo: { texto: "Entrar com o celular", criterios: [{ texto: "Entra" }], confirmado: true, antecipado: true },
    etapas: ["planejar", "construir", "verificar", "revisar", "entregar"].map((nome, i) => ({ nome, estado: i ? "espera" : "aguardando" })), ...mudar,
  });
}
const resposta = () => montarCartao({ ...ler(ID), mexeu: Date.now() }, undefined, undefined, undefined, Date.now())!.resposta;
const caminho = (tipo = "sim") => `/api/tarefas/${ID}/${tipo}?versao=${resposta()?.versao}`;
beforeEach(async () => {
  rmSync(mandadas, { force: true });
  writeFileSync(join(pasta, "painel.json"), JSON.stringify({ enderecos: [PRIVADO], pessoas: [PESSOA] }));
  t3();
  esperando();
  await pedir("GET", "/");
  conexao(0);
});

test("só a pessoa certa responde, pela rede privada dela e de outro aparelho", async () => {
  const recusado = async (motivo: string, headers: Record<string, string | undefined> = {}) => {
    assert.equal((await pedir("POST", caminho(), { ...doUsuario, ...headers })).codigo, 403, motivo);
    assert.equal(liberado(ler(ID)), false, motivo);
  };
  await recusado("outra pessoa da rede", { "tailscale-user-login": "outra@exemplo.com" });
  await recusado("aparelho sem dono", { "tailscale-user-login": undefined });
  await recusado("esta mesma máquina", { "x-forwarded-for": "127.0.0.1" });
  await recusado("esta mesma máquina, escrita de outro jeito", { "x-forwarded-for": "0:0:0:0:0:0:0:1" });
  await recusado("sem dizer de onde veio", { "x-forwarded-for": undefined });
  await recusado("outro site no mesmo navegador", { origin: "https://outro.exemplo.com" });
  await recusado("sem navegador", { origin: undefined });
  await recusado("outro endereço", { host: "outra.rede.ts.net:8444", origin: "https://outra.rede.ts.net:8444" });
  conexao(1002);
  await recusado("outro programa desta máquina, com o mesmo cabeçalho");
  for (const [estado, dados] of [["05", "0"], ["06", "0"], ["01", "0"], ["08", "4242"]] as const) {
    conexao(0, estado, dados);
    await recusado(`conexão já fechada: ${estado}`);
  }
  rmSync(conexoes);
  await recusado("sistema que não diz de quem é a conexão");
  conexao(0);
  writeFileSync(join(pasta, "painel.json"), JSON.stringify({ enderecos: [PRIVADO] }));
  await recusado("ninguém ligou os botões");
  assert.equal(recebidas(), "");
});

test("o quadro só oferece os botões a quem pode responder", async () => {
  const responde = async (headers = {}) => JSON.parse((await pedir("GET", "/api/quadro", { ...doUsuario, ...headers })).corpo).responde;
  assert.deepEqual([await responde(), await responde({ "tailscale-user-login": "outra@exemplo.com" })], [true, false]);
  assert.equal((await pedir("GET", caminho())).codigo, 404, "abrir um link não responde");
  assert.match((await pedir("GET", "/")).regras!, /frame-ancestors 'none'/, "outro site não esconde o quadro dentro dele para a pessoa apertar sem ver");
  assert.equal((await pedir("POST", "/api/quadro")).codigo, 403);
  assert.deepEqual([(await pedir("GET", "//")).codigo, (await pedir("GET", "/")).codigo], [403, 200], "um endereço malfeito não derruba o servidor");
});

test("o sim vale para o objetivo que a pessoa leu, e a conversa segue", async () => {
  const antiga = caminho();
  esperando({ objetivo: { texto: "Entrar com o celular e apagar as senhas", criterios: [{ texto: "Entra" }], confirmado: false } });
  const velha = await pedir("POST", antiga);
  assert.deepEqual([velha.codigo, liberado(ler(ID)), recebidas()], [409, false, ""]);
  assert.match(velha.corpo, /Leia de novo/);

  const sim = await pedir("POST", caminho());
  assert.deepEqual([sim.codigo, liberado(ler(ID)), ler(ID).etapas[0]!.estado], [200, true, "feita"]);
  assert.match(recebidas(), new RegExp(`^c1: O usuário leu o objetivo da execução ${ID}`));
  const denovo = await pedir("POST", `/api/tarefas/${ID}/sim?versao=x`);
  assert.deepEqual([denovo.codigo, denovo.corpo], [409, "Esta tarefa não espera mais o seu sim."]);

  esperando();
  t3(false);
  assert.match((await pedir("POST", caminho())).corpo, /^Sim registrado, mas o T3 não entregou/);
  assert.ok(liberado(ler(ID)), "vale também no risco alto, em que o sim do pedido não bastava");
  assert.match((await pedir("POST", "/api/tarefas/naoexist-1/sim")).corpo, /./);
});

test("a versão muda com o que a pessoa leu, e só com isso", () => {
  const e = ler(ID);
  for (const mudou of [{ risco: "baixo" as const }, { fim: 1 }, { objetivo: { ...e.objetivo!, criterios: [] } }]) assert.notEqual(versao({ ...e, ...mudou }), versao(e), Object.keys(mudou)[0]);
  assert.notEqual(versao(e, 7), versao(e, 8));
  assert.equal(versao({ ...e, nota: "outra" }), versao(e));
});

test("aceitar o PR passa pelas mesmas conferências da fábrica", async () => {
  const e = ler(ID);
  esperando({ estado: "pronta", fim: Date.now(), objetivo: { ...e.objetivo!, antecipado: undefined }, aceito: undefined, provas: [{ comando: "gh pr checks 7 --repo dono/loja", codigo: 0, saida: "", ms: 1, quando: 1 }] });
  const conversa = { status: "completed", provider: "codex", pendentes: 0, esperaCi: false, soEsperaCi: false, arquivada: false, mexeu: Date.now(), prs: [{ numero: 7, repo: "dono/loja", url: "https://github.com/dono/loja/pull/7", estado: "open" }] };
  const pr = montarCartao({ ...ler(ID), mexeu: Date.now() }, conversa, undefined, undefined, Date.now())!;
  assert.deepEqual([pr.frase, pr.resposta], ["O PR #7 espera o seu ok.", { tipo: "aceitar", versao: versao(ler(ID), 7) }]);
  const r = await pedir("POST", `/api/tarefas/${ID}/aceitar?versao=${pr.resposta!.versao}`);
  assert.deepEqual([r.codigo, r.corpo], [409, "Sem a pasta da mudança não dá para conferir o que vai entrar."]);
});
