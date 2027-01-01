import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const pasta = mkdtempSync(join(tmpdir(), "fabrica-"));
process.env["FABRICA_PASTA"] = pasta;
process.env["FABRICA_PORTA"] = "0"; // Painel desligado: os testes não deixam processo aberto.
process.env["FABRICA_REPO"] = ""; // Nenhum teste publica nada.
const { anonimizar, criarServidor, ocultar } = await import("./skills/fabrica/painel.ts");
after(() => rmSync(pasta, { recursive: true, force: true }));

const painel = (...args: string[]) => spawnSync(process.execPath, [join(import.meta.dirname, "skills", "fabrica", "painel.ts"), ...args], { encoding: "utf8" });
const criar = () => /ID: (\S+)/.exec(painel("iniciar", "--titulo", "Teste").stdout)![1]!;
function iniciar(): string {
  const id = criar();
  painel("objetivo", id, "--texto", "Exportar", "--criterio", "CSV abre");
  painel("objetivo", id, "--confirmado");
  painel("criterio", id, "1", "--prova", "npm test");
  return id;
}
const ler = (id: string) => JSON.parse(readFileSync(join(pasta, `${id}.json`), "utf8"));

test("só encerra como pronta com provas passando, etapas feitas e sem bloqueante", () => {
  const id = iniciar();
  assert.match(painel("encerrar", id, "pronta").stderr, /nenhuma prova/);
  for (const etapa of ["planejar", "construir", "verificar", "revisar"]) painel("etapa", id, etapa, "feita", "--ia", "codex");
  assert.equal(painel("rodar", id, "--", "node", "-e", "process.exit(3)").status, 3);
  assert.match(painel("encerrar", id, "pronta").stderr, /prova falhando/);

  const outro = iniciar();
  for (const etapa of ["planejar", "construir", "verificar", "revisar"]) painel("etapa", outro, etapa, "feita");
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
  painel("objetivo", id, "--texto", "Exportar", "--criterio", "CSV abre", "--criterio", "Lista vazia funciona", "--contestado", "Codex: segue");
  assert.equal(ler(id).objetivo.contestado, "Codex: segue");
  assert.equal(ler(id).etapas[0].estado, "aguardando");
  assert.match(painel("etapa", id, "construir", "andando").stderr, /não confirmou/);
  painel("objetivo", id, "--confirmado");
  assert.equal(painel("etapa", id, "construir", "andando").status, 0);
  painel("criterio", id, "1", "--prova", "teste exportar.test.ts");
  const recusa = painel("encerrar", id, "pronta", "--sem-atrito").stderr;
  assert.match(recusa, /critério 2 sem prova/);
  assert.doesNotMatch(recusa, /critério 1/);
  painel("objetivo", id, "--texto", "Outro", "--criterio", "x");
  assert.match(painel("etapa", id, "verificar", "andando").stderr, /não confirmou/, "mudar o objetivo pede novo sim");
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

test("recusa etapa, estado e ID inválidos", () => {
  const id = iniciar();
  assert.match(painel("etapa", id, "voar", "feita").stderr, /Etapa inválido/);
  assert.match(painel("etapa", id, "construir", "ok").stderr, /Estado inválido/);
  assert.match(painel("etapa", "../segredo", "construir", "feita").stderr, /ID inválido/);
});

test("esconde credenciais conhecidas", () => {
  assert.equal(ocultar("API_KEY=abcdef123456"), "API_KEY=***");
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
